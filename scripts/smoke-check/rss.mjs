import assert from "node:assert/strict";
import { isMain } from "../lib/is-main.mjs";
import { createApiResponseRecorder, loadCommonJsModule } from "./harness.mjs";

export async function checkRss() {
  const origin = "https://feed.example.invalid";
  const posts = Array.from({ length: 31 }, (_, i) => ({
    id: i.toString(16).padStart(32, "0"), title: "Post " + i,
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString(), excerpt: "",
  }));
  const newest = posts.at(-1);
  newest.title = "A & B <text> 😀" + String.fromCharCode(1);
  newest.excerpt = "Plain <b>text</b> & untrusted markup";
  let calls = 0;
  let error = null;
  const handler = loadCommonJsModule("api/rss.js", [], {
    process: { env: { NODE_ENV: "production" } },
    console: { error() {}, warn() {} },
    __moduleMocks: { "../server/notion-server": {
      buildPostUrl: id => origin + "/posts/" + id,
      getSiteOrigin: () => origin, getSiteName: () => "Fork & Co",
      queryPublicPages(query, { signal }) {
        assert.deepEqual(Object.keys(query), []);
        assert.equal(signal.aborted, false);
        calls++;
        if (error) throw error;
        return posts;
      },
    } },
  });
  async function request(method = "GET", url = "/rss.xml", query = {}) {
    const response = createApiResponseRecorder();
    await handler({ method, url, query, headers: { host: "untrusted.invalid" } }, response);
    return response;
  }
  const feed = await request();
  assert.equal(feed.statusCode, 200);
  assert.match(feed.getHeader("content-type"), /^application\/rss\+xml/);
  assert.equal(feed.getHeader("cache-control"), "public, max-age=0, s-maxage=300, stale-while-revalidate=600");
  const xml = feed.textBody;
  assert.ok(xml.includes("<title>Fork &amp; Co</title>"));
  assert.ok(xml.includes(origin + '/rss.xml" rel="self"'));
  assert.ok(!xml.includes("untrusted.invalid"));
  assert.equal(xml.split("<item>").length - 1, 30);
  assert.ok(xml.includes("<title>A &amp; B &lt;text&gt; 😀</title>"));
  assert.ok(xml.includes("&amp;lt;b&amp;gt;text&amp;lt;/b&amp;gt;"));
  assert.ok(xml.includes('<guid isPermaLink="true">' + origin + "/posts/" + newest.id + "</guid>"));
  assert.ok(xml.indexOf(newest.id) < xml.indexOf(posts[1].id));
  assert.ok(!xml.includes("/posts/" + posts[0].id));
  assert.ok(xml.includes("<pubDate>" + new Date(newest.date).toUTCString() + "</pubDate>"));
  const direct = await request("GET", "/api/rss");
  assert.equal(direct.textBody, xml);
  const head = await request("HEAD");
  assert.equal(head.statusCode, 200);
  assert.equal(head.textBody, "");
  const before = calls;
  for (const [method, url, query, status] of [["POST", "/rss.xml", {}, 405], ["GET", "/rss.xml?unused=1", { unused: "1" }, 400]]) {
    const rejected = await request(method, url, query);
    assert.equal(rejected.statusCode, status);
    assert.equal(rejected.getHeader("cache-control"), "no-store");
  }
  assert.equal(calls, before);
  posts.splice(0, posts.length, { id: newest.id, title: "No date", date: "invalid" });
  assert.ok(!(await request()).textBody.includes("<pubDate>"));
  posts.length = 0;
  assert.ok(!(await request()).textBody.includes("<item>"));
  error = Object.assign(new Error("private upstream detail"), { status: 429, retryAfter: "7" });
  const unavailable = await request();
  assert.equal(unavailable.statusCode, 429);
  assert.equal(unavailable.getHeader("retry-after"), "7");
  assert.equal(unavailable.getHeader("cache-control"), "no-store");
  assert.ok(!JSON.stringify(unavailable.jsonBody).includes("private upstream detail"));

  let limitedCalls = 0;
  const limitedRss = loadCommonJsModule("api/rss.js", [], {
    process: { env: { NODE_ENV: "production", RSS_RATE_LIMIT_PER_MINUTE: "1" } },
    console: { error() {}, warn() {} },
    __moduleMocks: {
      "../server/notion-server": {
        buildPostUrl: id => origin + "/posts/" + id,
        getSiteOrigin: () => origin,
        getSiteName: () => "Fork & Co",
        queryPublicPages() {
          limitedCalls += 1;
          return [];
        },
      },
    },
  });
  for (const [ip, status] of [[31, 200], [31, 429], [32, 200]]) {
    const res = createApiResponseRecorder();
    await limitedRss({
      method: "GET",
      url: "/rss.xml",
      query: {},
      headers: {},
      socket: { remoteAddress: `203.0.113.${ip}` },
    }, res);
    assert.equal(res.statusCode, status);
    if (status === 429) {
      assert.equal(res.getHeader("cache-control"), "no-store");
      assert.ok(Number(res.getHeader("retry-after")) > 0);
    }
  }
  assert.equal(limitedCalls, 2, "rate-limited RSS requests must not reach Notion");
}

if (isMain(import.meta)) {
  await checkRss();
  console.log("RSS smoke passed.");
}
