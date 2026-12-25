import http from "node:http";
import os from "node:os";
import * as fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const host = "127.0.0.1";

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, host, () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function request(origin, pathname, { method = "GET", timeoutMs = 3_000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(origin, { path: pathname, method }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.once("error", reject);
      res.once("aborted", () => reject(new Error(`Response aborted for ${pathname}`)));
      res.once("close", () => {
        if (!res.complete) {
          reject(new Error(`Response closed before completion for ${pathname}`));
        }
      });
      res.once("end", () => resolve({
        body: Buffer.concat(chunks),
        headers: res.headers,
        statusCode: res.statusCode || 0,
      }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timed out requesting ${pathname}`)));
    req.once("error", reject);
    req.end();
  });
}

function requestBeforeBodyCompletion(origin, pathname, { timeoutMs = 1_500 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${origin}${pathname}`, {
      method: "POST",
      headers: {
        "Content-Length": String(100 * 1024 * 1024),
        "Content-Type": "application/octet-stream",
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.once("end", () => {
        clearTimeout(timer);
        req.destroy();
        resolve({
          body: Buffer.concat(chunks),
          headers: res.headers,
          statusCode: res.statusCode || 0,
        });
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error("Read-only API waited for an incomplete request body"));
    }, timeoutMs);
    req.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.write(Buffer.alloc(1_024));
  });
}

async function waitForLifecycleProbe(origin) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const response = await request(origin, "/api/__lifecycle-probe?read=1");
    const payload = JSON.parse(response.body.toString("utf8"));
    if (payload.ready) return payload;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Local server lifecycle probe did not settle");
}

async function waitForServer(origin, child, getOutput) {
  const deadline = Date.now() + 10_000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Local server exited before it became ready (${child.exitCode})\n${getOutput()}`);
    }
    try {
      const response = await request(origin, "/", { timeoutMs: 750 });
      if (response.statusCode === 200) return response;
      lastError = new Error(`GET / returned ${response.statusCode}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
  throw new Error(`Local server did not become ready: ${lastError?.message || "unknown error"}\n${getOutput()}`);
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  const stopped = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  const timer = setTimeout(() => child.kill("SIGKILL"), 3_000);
  await stopped;
  clearTimeout(timer);
}

async function withLocalServer(cwd, args, check, env = {}) {
  const port = await reservePort();
  const origin = `http://${host}:${port}`;
  const child = spawn(process.execPath, args, {
    cwd,
    windowsHide: true,
    env: {
      ...process.env,
      HOST: host,
      PORT: String(port),
      LOCAL_SERVER_LIFECYCLE_PROBE: "1",
      VISUAL_REGRESSION_STATIC_TEMPLATES: "1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });

  try {
    const indexResponse = await waitForServer(origin, child, () => output.trim());
    await check(origin, indexResponse, () => output);
  } finally {
    await stopServer(child);
  }
}

async function checkLinkedWorkspace(assert) {
  const temp = await fs.realpath(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(temp, "share-static-paths-"));
  const site = path.join(fixture, "site");
  const alias = path.join(fixture, "alias");
  const outside = path.join(fixture, "outside");
  const linkedAsset = path.join(site, "js", "linked");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  try {
    for (const relative of ["scripts/local-server.mjs", "scripts/build-static.mjs", "scripts/lib/dotenv.mjs",
      "scripts/lib/asset-fingerprint.mjs", "scripts/lib/is-main.mjs", "scripts/fixtures/visual-api-fixtures.mjs"]) {
      const dest = path.join(site, relative);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(path.join(rootDir, relative), dest);
    }
    await fs.mkdir(path.join(site, "js"));
    await fs.mkdir(path.join(site, "api"));
    await fs.writeFile(path.join(site, ".env.local"), "SMOKE_SITE_VALUE=local\nSMOKE_SHELL_VALUE=file\n");
    await fs.writeFile(path.join(site, ".env"), "SMOKE_SITE_VALUE=base\nSMOKE_BASE_VALUE=fallback\n");
    await fs.writeFile(path.join(site, "api/robots.js"),
      "module.exports = (_, res) => res.end([process.env.SMOKE_SITE_VALUE, process.env.SMOKE_SHELL_VALUE, process.env.SMOKE_BASE_VALUE].join('/'));");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(site, "index.html"), "public fixture");
    await fs.writeFile(path.join(outside, "fixture.js"), "outside fixture");
    await fs.symlink(site, alias, linkType);
    await fs.symlink(outside, linkedAsset, linkType);
    await withLocalServer(alias, ["--preserve-symlinks-main", path.join(alias, "scripts/local-server.mjs")],
      async (origin, index) => {
        assert.equal(index.body.toString(), "public fixture");
        assert.equal((await request(origin, "/api/robots")).body.toString(), "local/shell/fallback");
        assert.equal((await request(origin, "/js/linked/fixture.js")).statusCode, 403);
      }, { VISUAL_REGRESSION_STATIC_TEMPLATES: "0", SMOKE_SHELL_VALUE: "shell" });
  } finally {
    const resolved = await fs.realpath(fixture);
    assert.equal(path.dirname(resolved), temp);
    assert.ok(path.basename(resolved).startsWith("share-static-paths-"));
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function runLocalServerIntegrationChecks({ assert }) {
  await checkLinkedWorkspace(assert);
  const cwd = process.platform === "win32" ? rootDir.replace(/^[A-Z]:/, drive => drive.toLowerCase()) : rootDir;
  await withLocalServer(cwd, ["--preserve-symlinks-main", path.join(cwd, "scripts/local-server.mjs")], async (origin, indexResponse, getOutput) => {
    assert.equal(indexResponse.statusCode, 200);
    assert.match(indexResponse.body.toString("utf8"), /<!doctype html>/i, "local server should serve the real home document");

    for (const [name, mime] of [["favicon.png", "image/png"], ["og-image.jpg", "image/jpeg"]]) {
      const asset = await request(origin, "/" + name + "?v=smoke");
      assert.equal(asset.statusCode, 200);
      assert.equal(asset.headers["content-type"], mime);
      assert.ok(asset.body.length > 0);
    }

    const publicFeed = await request(origin, "/rss.xml");
    assert.equal(publicFeed.statusCode, 200);
    assert.match(publicFeed.headers["content-type"], /application\/rss\+xml/);
    assert.equal((await request(origin, "/api/rss")).body.toString(), publicFeed.body.toString());
    assert.equal((await request(origin, "/rss.xml", { method: "HEAD" })).body.length, 0);
    const listing = JSON.parse((await request(origin, "/api/posts-data")).body.toString());
    const sitemap = (await request(origin, "/sitemap.xml")).body.toString();
    for (const id of ["6", "7", "8", "9"].map(digit => digit.repeat(32))) {
      assert.ok(!publicFeed.body.toString().includes(id));
      assert.ok(!listing.results.some(post => post.id === id));
      assert.ok(!sitemap.includes(id));
    }
    assert.equal(publicFeed.body.toString().split("<item>").length - 1, 1);
    const malformedResponse = await request(origin, "//[");
    assert.equal(malformedResponse.statusCode, 400, "malformed request targets must return 400");
    assert.equal((await request(origin, "/")).statusCode, 200, "malformed URLs must not kill the server");

    const cssHeadResponse = await request(origin, "/css/style.css", { method: "HEAD" });
    assert.equal(cssHeadResponse.statusCode, 200, "local server should serve static HEAD requests");
    assert.equal(cssHeadResponse.body.length, 0, "static HEAD responses should not include a body");
    assert.match(String(cssHeadResponse.headers["content-type"]), /^text\/css\b/, "local server should send the CSS media type");

    const visualTemplateResponse = await request(origin, "/__visual/post.html");
    assert.equal(visualTemplateResponse.statusCode, 200, "visual fixtures should be available only when explicitly enabled");

    const robotsResponse = await request(origin, "/robots.txt");
    assert.equal(robotsResponse.statusCode, 200, "local server should map robots.txt to the real API handler");
    assert.match(robotsResponse.body.toString("utf8"), /^User-agent:/, "local robots response should contain crawler policy");

    const lifecycleStartResponse = await request(origin, "/api/__lifecycle-probe");
    assert.equal(lifecycleStartResponse.statusCode, 200, "local lifecycle probe should complete a normal API response");
    const lifecycleResult = await waitForLifecycleProbe(origin);
    assert.equal(lifecycleResult.writableEnded, true, "response shim should expose the underlying writableEnded state");
    assert.equal(lifecycleResult.finished, true, "response shim should expose the underlying finished state");
    assert.equal(lifecycleResult.completionAborted, false, "normal response close must not abort its request lifecycle");
    assert.equal(lifecycleResult.completionAbortKind, "", "normal response completion must not be classified as a client disconnect");
    assert.equal(lifecycleResult.disposableAborted, false, "disposing a request lifecycle must not abort it");
    assert.equal(
      lifecycleResult.closeListenersAfterDispose,
      lifecycleResult.closeListenersBeforeDispose - 1,
      "response shim removeListener should detach the lifecycle close listener",
    );
    assert.equal(
      lifecycleResult.closeListenersAfterCompletionDispose,
      0,
      "completed request lifecycle should leave no response close listeners behind",
    );

    const nonCanonicalPostsResponse = await request(
      origin,
      "/api/posts-data?search=quality&category=engineering",
    );
    assert.equal(
      nonCanonicalPostsResponse.statusCode,
      400,
      "local API routing should preserve the raw URL so canonical query ordering matches deployment",
    );

    const oversizedPostResponse = await requestBeforeBodyCompletion(origin, "/api/posts-data");
    assert.equal(
      oversizedPostResponse.statusCode,
      405,
      "read-only API method guards should respond before an oversized request body completes",
    );

    for (const deniedPath of [
      "/server/notion-client.js",
      "/tmp/probe.txt",
      "/output/probe.txt",
      "/dist/index.html",
    ]) {
      const deniedResponse = await request(origin, deniedPath);
      assert.equal(deniedResponse.statusCode, 403, `local server should deny private root path ${deniedPath}`);
    }

    await assert.rejects(
      request(origin, "/api/__lifecycle-probe?streamError=1"),
      "post-header API errors should destroy the in-flight stream cleanly",
    );
    assert.equal(
      getOutput().includes("ERR_HTTP_HEADERS_SENT"),
      false,
      "post-header API errors must not trigger secondary ERR_HTTP_HEADERS_SENT failures",
    );
    assert.equal(
      (await request(origin, "/")).statusCode,
      200,
      "post-header API errors must keep the local server healthy",
    );

    const canonicalPostId = "123456781234123412341234567890ab";
    const noisyPostResponse = await request(origin, `/posts/${canonicalPostId}?tracking=1`);
    assert.equal(noisyPostResponse.statusCode, 308, "local post routing should remove non-canonical query noise");
    assert.equal(
      noisyPostResponse.headers.location,
      `/posts/${canonicalPostId}`,
      "local post redirects should preserve the path id and drop extra query keys",
    );

    const nestedPostResponse = await request(origin, "/posts/123456781234123412341234567890ab/extra");
    assert.equal(nestedPostResponse.statusCode, 404, "local server should reject non-canonical nested post routes");

    const uppercaseTemplateRes = await request(origin, "/POST.HTML");
    assert.notEqual(uppercaseTemplateRes.statusCode, 200, "local server must not leak private post.html via case variation");
    const directoryRes = await request(origin, "/js");
    assert.equal(directoryRes.statusCode, 404, "local server should return 404 rather than 500 for directory paths");
    const nullByteRes = await request(origin, "/%00");
    assert.equal(nullByteRes.statusCode, 400, "local server should reject NUL bytes in request paths");
    const doubleSlashRes = await request(origin, "//evil.example/index.html");
    assert.equal(doubleSlashRes.statusCode, 400, "local server should reject protocol-relative request targets");
    const postStaticRes = await request(origin, "/index.html", { method: "POST" });
    assert.equal(postStaticRes.statusCode, 405, "local server should reject POST on static HTML files");
  });
}
