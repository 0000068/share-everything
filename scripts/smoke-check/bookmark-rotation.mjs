import {
  assert,
  createStorageMock,
  createQuotaLimitedStorageMock,
  loadBrowserScript,
} from "./harness.mjs";

const BOOKMARK_KEY = "bookmarked_posts";
const CURRENT_METADATA_GENERATION = 9;
const METADATA_FRESHNESS_MS = 1000 * 60 * 30;
const NOTION_POST_ID_PATTERN = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

class BookmarkCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

function createBookmarkHarness(entries, {
  getPostSummary = () => null,
  getPost = async () => null,
  localStorage = createStorageMock({ [BOOKMARK_KEY]: JSON.stringify(entries) }),
} = {}) {
  const windowListeners = new Map();
  const dispatchedEvents = [];
  const harness = loadBrowserScript("js/bookmark.js", {
    localStorage,
    window: {
      CSS: {
        escape: (value) => String(value),
      },
      CustomEvent: BookmarkCustomEvent,
      addEventListener: (type, handler) => {
        const list = windowListeners.get(type) || [];
        list.push(handler);
        windowListeners.set(type, list);
      },
      dispatchEvent: (event) => {
        dispatchedEvents.push(event);
        return true;
      },
      NotionAPI: {
        getPostSummary,
        getPost,
      },
      SiteUtils: {
        resolveDisplayImageUrl: (value) => (
          typeof value === "string" && value.startsWith("https://") ? value : null
        ),
        sanitizeImageUrl: () => null,
        sanitizeCoverBackground: (value) => value,
        normalizeImageProxySignature: (value) => (
          typeof value === "string" ? value.trim() : ""
        ),
        normalizePostId: (value) => {
          if (typeof value !== "string") return null;
          const normalized = value.trim();
          return NOTION_POST_ID_PATTERN.test(normalized)
            ? normalized.replace(/-/g, "").toLowerCase()
            : null;
        },
      },
    },
  });

  return {
    dispatchedEvents,
    dispatchStorageEvent: (event) => {
      (windowListeners.get("storage") || []).forEach((handler) => handler(event));
    },
    localStorage,
    manager: harness.window.BookmarkManager,
    readPersisted: () => JSON.parse(JSON.stringify(createBookmarkHarness([], { localStorage }).manager.getAll())),
    writePersisted: (nextEntries) => {
      for (const entry of nextEntries) localStorage.setItem("bookmarked_post:" + entry.id, JSON.stringify(entry));
    },
  };
}

function checkConcurrentRemoval() {
  const post = { id: "shared", title: "Real article" };
  const storage = createStorageMock();
  const options = { localStorage: storage, getPostSummary: () => post };
  const a = createBookmarkHarness([], options);
  const b = createBookmarkHarness([], options);
  assert.equal(a.manager.toggle(post), true);
  assert.equal(b.manager.isBookmarked(post.id), true);
  assert.equal(a.manager.toggleById(post.id), false);
  // The second tab still displays a pressed button. Its click also means remove.
  assert.equal(b.manager.toggleById(post.id), false);
  assert.deepEqual(b.readPersisted(), []);
  assert.equal(b.dispatchedEvents.at(-1)?.detail.bookmarks.length, 0);
  assert.equal(b.manager.toggle({ id: post.id }), false);
  assert.equal(storage.getItem("bookmarked_post:" + post.id), null);
}

function checkDebouncedStorageClick() {
  const post = { id: "race", title: "Shared article" };
  const localStorage = createStorageMock();
  const peer = createBookmarkHarness([], { localStorage });
  const tab = createBookmarkHarness([], { localStorage });
  const event = { key: `bookmarked_post:${post.id}` };
  assert.equal(tab.manager.isBookmarked(post.id), false);
  peer.manager.toggle(post);
  tab.dispatchStorageEvent(event);
  assert.equal(tab.manager.toggleById(post.id, false), true, "a stale add must not undo the peer's add");
  assert.ok(localStorage.getItem(event.key));
  peer.manager.toggle(post);
  tab.dispatchStorageEvent(event);
  assert.equal(tab.manager.toggle(post, true), false, "a stale removal must not recreate the bookmark");
  assert.equal(localStorage.getItem(event.key), null);
}

async function checkHydrationCancellation() {
  const controller = new AbortController();
  const calls = [];
  let release;
  const tab = createBookmarkHarness(["a", "b"].map(id => ({ id, title: id })), {
    getPost(id, { signal }) {
      calls.push({ id, signal });
      if (calls.length === 1) return new Promise(resolve => { release = resolve; });
      return { id, title: "New" };
    },
  });
  const first = tab.manager.hydrateMissingMetadata({ signal: controller.signal });
  controller.abort();
  assert.equal(calls[0].signal, controller.signal);
  const resumed = tab.manager.hydrateMissingMetadata();
  release({ id: calls[0].id, title: "Obsolete" });
  assert.equal(await first, false);
  assert.equal(await resumed, true);
  assert.equal(calls.length, 3, "a cancelled batch must not fetch the next bookmark");
  assert.ok(tab.readPersisted().every(entry => entry.title === "New"));
}

function checkMigrationQuota() {
  const records = ["a", "b", "c"].map(id => ({ id, title: id.repeat(20), timestamp: 10 }));
  const legacy = JSON.stringify(records);
  const key = id => "migrated_bookmarked_post:" + id;
  const completed = createStorageMock({ [BOOKMARK_KEY]: legacy });
  createBookmarkHarness([], { localStorage: completed }).manager.getAll();
  const oneCopy = completed.getItem(key("a"));
  const limit = BOOKMARK_KEY.length + legacy.length + key("a").length + oneCopy.length;
  const storage = createQuotaLimitedStorageMock({ initialEntries: { [BOOKMARK_KEY]: legacy }, maxChars: limit });
  const manager = createBookmarkHarness([], { localStorage: storage }).manager;
  assert.equal(manager.getAll().length, 3);
  assert.equal(storage.getItem(BOOKMARK_KEY), legacy);
  assert.equal(storage.getItem(key("a")), null, "an interrupted migration must release the space already used");
  storage.setItem("other", "x".repeat(limit - BOOKMARK_KEY.length - legacy.length - "other".length));
  assert.equal(manager.toggleById("b"), false, "removal must work even if a tombstone cannot be allocated");
  assert.deepEqual(Array.from(manager.getAll(), entry => entry.id).sort(), ["a", "c"]);
  assert.equal(storage.getItem("bookmarked_post:b"), null);
  storage.removeItem("other");
  assert.equal(manager.toggle({ id: "d", title: "D" }), true);
  assert.deepEqual(Array.from(createBookmarkHarness([], { localStorage: storage }).manager.getAll(), entry => entry.id).sort(), ["a", "c", "d"]);

  const preserved = createStorageMock({ [BOOKMARK_KEY]: '{"unknown":1}' });
  assert.equal(createBookmarkHarness([], { localStorage: preserved }).manager.getAll().length, 0);
  assert.equal(preserved.getItem(BOOKMARK_KEY), '{"unknown":1}', "only a recognized legacy array may be migrated");
  const oldTombstone = createStorageMock({ [key("a")]: oneCopy, "bookmarked_post:a": "null", "bookmarked_post_metadata:a": oneCopy });
  assert.equal(createBookmarkHarness([], { localStorage: oldTombstone }).manager.getAll().length, 0);
  assert.equal(oldTombstone.length, 0, "completed migrations should reclaim old tombstones and their companions");
  for (const full of [false, true]) {
    const item = records[0];
    const persisted = { [key(item.id)]: oneCopy };
    const quota = createQuotaLimitedStorageMock({ initialEntries: persisted, maxChars: full ? key(item.id).length + oneCopy.length : 10_000 });
    const tab = createBookmarkHarness([], { localStorage: quota });
    assert.equal(tab.manager.toggleById(item.id), false);
    assert.equal(quota.length, 0, "removing a migrated item should release every per-ID key");
  }
}

async function checkFutureBookmarkClock() {
  const now = Date.now();
  const cover = "https://assets.example.com/recovered.jpg";
  const entry = { id: "clock", title: "Clock", timestamp: now - 1000, metadataVersion: 9, metadataRefreshedAt: now + 3600_000 };
  let fetches = 0;
  const tab = createBookmarkHarness([entry], { getPost: async () => {
    fetches++;
    return { ...entry, coverImage: cover };
  } });
  assert.equal(tab.manager.hasStaleMetadata(), true);
  assert.equal(await tab.manager.hydrateMissingMetadata(), true);
  assert.ok(tab.readPersisted()[0].metadataRefreshedAt <= Date.now());
  assert.equal(tab.manager.getDisplayEntries()[0].coverImage, cover);
  assert.equal(tab.manager.hasStaleMetadata(), false);
  assert.equal(await tab.manager.hydrateMissingMetadata(), false);
  assert.equal(fetches, 1);
  const blank = { ...entry, title: "", metadataRefreshedAt: now };
  const previousVersion = createBookmarkHarness([], {
    localStorage: createStorageMock({ ["bookmarked_post:" + entry.id]: JSON.stringify(blank) }),
    getPost: async () => ({ id: entry.id, title: "Recovered title" }),
  });
  assert.equal(previousVersion.manager.hasStaleMetadata(), true);
  assert.equal(await previousVersion.manager.hydrateMissingMetadata(), true);
  assert.equal(previousVersion.readPersisted()[0].title, "Recovered title");
  const fresh = { ...entry, metadataRefreshedAt: now, coverImage: cover };
  const storage = createStorageMock({ ["bookmarked_post:" + entry.id]: JSON.stringify(fresh),
    ["bookmarked_post_metadata:" + entry.id]: JSON.stringify(entry) });
  assert.equal(createBookmarkHarness([], { localStorage: storage }).manager.getDisplayEntries()[0].coverImage, cover);
}

async function runBookmarkRotationChecks() {
  checkConcurrentRemoval();
  checkDebouncedStorageClick();
  await checkHydrationCancellation();
  checkMigrationQuota();
  await checkFutureBookmarkClock();
  const shared = createStorageMock();
  const first = createBookmarkHarness([], { localStorage: shared });
  const second = createBookmarkHarness([], { localStorage: shared });
  first.manager.getAll();
  second.manager.getAll();
  first.manager.toggle({ id: "a", title: "A" });
  second.manager.toggle({ id: "b", title: "B" });
  assert.deepEqual(first.readPersisted().map(entry => entry.id).sort(), ["a", "b"]);
  const old = { id: "legacy", title: "Legacy", timestamp: 1 };
  const limited = createStorageMock({ [BOOKMARK_KEY]: JSON.stringify([old]) });
  const write = limited.setItem;
  limited.setItem = () => { throw new Error("Quota exceeded"); };
  assert.equal(createBookmarkHarness([], { localStorage: limited }).manager.getAll()[0].title, old.title);
  assert.ok(limited.getItem(BOOKMARK_KEY));
  limited.setItem = write;
  const recovered = createBookmarkHarness([], { localStorage: limited });
  assert.equal(recovered.readPersisted().length, 1);
  assert.equal(limited.getItem(BOOKMARK_KEY), null);
  assert.equal(recovered.readPersisted().length, 1);
  let calls = 0;
  const transient = createBookmarkHarness([old], { getPost: async () => {
    if (++calls === 1) throw Object.assign(new Error("Block unavailable"), { status: 502 });
    return old;
  } });
  await transient.manager.hydrateMissingMetadata();
  assert.equal(transient.manager.hasStaleMetadata(), true);
  assert.equal(await transient.manager.hydrateMissingMetadata(), true);
  assert.equal(calls, 2);

  const now = Date.now();
  const oldSignature = "o".repeat(43);
  const currentSignature = "n".repeat(43);
  const coverImage = "https://assets.example.com/rotated-cover.png";
  const persistentEntry = {
    id: "rotation-bookmark",
    title: "Keep this bookmark",
    tags: ["Persistent user state"],
    coverImage,
    coverImageSignature: oldSignature,
    coverEmoji: "📙",
    coverGradient: "linear-gradient(135deg, #111111, #222222)",
    metadataVersion: CURRENT_METADATA_GENERATION,
    metadataRefreshedAt: now,
    timestamp: now - 10_000,
  };
  const currentSummary = {
    id: persistentEntry.id,
    coverImage,
    coverImageSignature: currentSignature,
  };
  const refreshHarness = createBookmarkHarness([persistentEntry], {
    getPostSummary: () => currentSummary,
  });

  assert.equal(
    refreshHarness.manager.getDisplayEntries()[0]?.coverImageSignature,
    currentSignature,
    "current-generation bookmarks should immediately use a fresh summary signature after key rotation",
  );
  assert.equal(
    refreshHarness.manager.hasStaleMetadata(),
    true,
    "a summary signature mismatch should trigger hydration even at the current metadata generation",
  );
  assert.equal(
    await refreshHarness.manager.hydrateMissingMetadata(),
    true,
    "signature-only metadata changes should be persisted",
  );
  const refreshedEntry = refreshHarness.readPersisted()[0];
  assert.equal(refreshedEntry.coverImageSignature, currentSignature);
  assert.equal(
    refreshedEntry.title,
    persistentEntry.title,
    "signature hydration should preserve content absent from the volatile summary",
  );
  assert.deepEqual(refreshedEntry.tags, persistentEntry.tags);
  assert.equal(
    refreshedEntry.timestamp,
    persistentEntry.timestamp,
    "signature hydration should preserve the bookmark's user-order timestamp",
  );
  assert.ok(
    refreshedEntry.metadataRefreshedAt >= persistentEntry.metadataRefreshedAt,
    "successful hydration should advance the independent metadata freshness marker",
  );

  const clearHarness = createBookmarkHarness([persistentEntry], {
    getPostSummary: () => ({
      id: persistentEntry.id,
      coverImage: null,
      coverImageSignature: "",
    }),
  });
  const clearedDisplayEntry = clearHarness.manager.getDisplayEntries()[0];
  assert.equal(
    clearedDisplayEntry.coverImage,
    null,
    "an authoritative summary should clear a removed cover rather than retain an old signed URL",
  );
  assert.equal(clearedDisplayEntry.coverImageSignature, "");
  assert.equal(
    await clearHarness.manager.hydrateMissingMetadata(),
    true,
    "current-generation bookmarks should persist authoritative signature removal",
  );
  const clearedPersistedEntry = clearHarness.readPersisted()[0];
  assert.equal(clearedPersistedEntry.coverImage, null);
  assert.equal(clearedPersistedEntry.coverImageSignature, "");
  assert.equal(clearedPersistedEntry.title, persistentEntry.title);

  let offlineFetchCount = 0;
  const staleEntry = {
    ...persistentEntry,
    id: "offline-rotation-bookmark",
    title: "Offline bookmark stays",
    tags: ["Offline"],
    coverEmoji: "📗",
    metadataRefreshedAt: now - METADATA_FRESHNESS_MS - 1,
  };
  const offlineHarness = createBookmarkHarness([staleEntry], {
    async getPost() {
      offlineFetchCount += 1;
      throw new Error("offline");
    },
  });
  const offlineDisplayEntry = offlineHarness.manager.getDisplayEntries()[0];
  assert.equal(offlineDisplayEntry.coverImage, null);
  assert.equal(offlineDisplayEntry.coverImageSignature, "");
  assert.equal(offlineDisplayEntry.coverEmoji, staleEntry.coverEmoji);
  assert.equal(
    await offlineHarness.manager.hydrateMissingMetadata(),
    false,
    "offline refresh failure should remain retryable instead of marking stale metadata fresh",
  );
  assert.equal(offlineFetchCount, 1);
  const persistedOfflineEntry = offlineHarness.readPersisted()[0];
  assert.equal(
    persistedOfflineEntry.coverImageSignature,
    oldSignature,
    "offline fallback should not destructively rewrite persisted bookmark data",
  );
  assert.equal(persistedOfflineEntry.title, staleEntry.title);
  assert.deepEqual(persistedOfflineEntry.tags, staleEntry.tags);

  let resolveConcurrentPost;
  const concurrentEntry = {
    ...staleEntry,
    id: "concurrent-rotation-bookmark",
    timestamp: now - 60_000,
  };
  const concurrentHarness = createBookmarkHarness([concurrentEntry], {
    getPost: () => new Promise((resolve) => {
      resolveConcurrentPost = resolve;
    }),
  });
  const concurrentHydration = concurrentHarness.manager.hydrateMissingMetadata();
  assert.equal(concurrentHarness.manager.toggle(concurrentEntry), false);
  assert.equal(concurrentHarness.manager.toggle({
    ...concurrentEntry,
    title: "Re-added while refreshing",
  }), true);
  const readdedTimestamp = concurrentHarness.manager.getAll()[0].timestamp;
  resolveConcurrentPost({
    ...concurrentEntry,
    title: "Current server metadata",
    coverImageSignature: currentSignature,
  });
  assert.equal(await concurrentHydration, true);
  const concurrentlyHydratedEntry = concurrentHarness.readPersisted()[0];
  assert.equal(
    concurrentlyHydratedEntry.timestamp,
    readdedTimestamp,
    "hydration should preserve the ordering timestamp of a same-id bookmark re-added during its request",
  );
  assert.equal(concurrentlyHydratedEntry.title, "Current server metadata");
  assert.equal(concurrentlyHydratedEntry.coverImageSignature, currentSignature);

  let resolveOlderCrossTabPost;
  const crossTabEntry = {
    ...staleEntry,
    id: "cross-tab-rotation-bookmark",
    timestamp: now - 90_000,
  };
  const crossTabHarness = createBookmarkHarness([crossTabEntry], {
    getPost: () => new Promise((resolve) => {
      resolveOlderCrossTabPost = resolve;
    }),
  });
  const crossTabHydration = crossTabHarness.manager.hydrateMissingMetadata();
  const newerCrossTabEntry = {
    ...crossTabEntry,
    title: "Newer metadata from another tab",
    coverImageSignature: currentSignature,
    metadataRefreshedAt: now + 60_000,
  };
  crossTabHarness.writePersisted([newerCrossTabEntry]);
  resolveOlderCrossTabPost({
    ...crossTabEntry,
    title: "Older in-flight response",
    coverImageSignature: "s".repeat(43),
  });
  assert.equal(await crossTabHydration, true);
  const crossTabMergedEntry = crossTabHarness.readPersisted()[0];
  assert.equal(
    crossTabMergedEntry.title,
    newerCrossTabEntry.title,
    "an older in-flight response should not overwrite newer same-id metadata from another tab",
  );
  assert.equal(crossTabMergedEntry.coverImageSignature, currentSignature);
  assert.equal(crossTabMergedEntry.metadataRefreshedAt, newerCrossTabEntry.metadataRefreshedAt);
  assert.equal(
    crossTabMergedEntry.timestamp,
    crossTabEntry.timestamp,
    "cross-tab metadata conflict resolution should preserve the bookmark ordering timestamp",
  );

  const uppercaseHyphenatedId = "550E8400-E29B-41D4-A716-446655440000";
  const compactId = "550e8400e29b41d4a716446655440000";
  const canonicalHarness = createBookmarkHarness([{
    ...persistentEntry,
    id: uppercaseHyphenatedId,
  }]);
  assert.equal(
    canonicalHarness.manager.getAll()[0]?.id,
    compactId,
    "legacy uppercase/hyphenated Notion ids should normalize on bookmark read",
  );
  assert.equal(
    canonicalHarness.manager.isBookmarked(compactId),
    true,
    "compact routes should find a persisted legacy UUID bookmark",
  );
  assert.equal(
    canonicalHarness.manager.toggle({ id: compactId }),
    false,
    "toggle should remove the legacy UUID bookmark instead of adding a duplicate compact id",
  );
  assert.deepEqual(canonicalHarness.readPersisted(), []);
  assert.equal(
    canonicalHarness.manager.toggle({
      ...persistentEntry,
      id: uppercaseHyphenatedId,
    }),
    true,
  );
  assert.equal(canonicalHarness.readPersisted()[0]?.id, compactId);
  assert.equal(
    canonicalHarness.manager.toggleById(compactId),
    false,
    "toggleById should use the same canonical comparison key as persisted bookmark normalization",
  );
  assert.deepEqual(canonicalHarness.readPersisted(), []);

  const duplicateCanonicalHarness = createBookmarkHarness([
    {
      ...persistentEntry,
      id: uppercaseHyphenatedId,
    },
    {
      ...persistentEntry,
      id: compactId,
    },
  ]);
  assert.equal(
    duplicateCanonicalHarness.manager.getAll().length,
    1,
    "legacy UUID aliases should collapse to one in-memory bookmark during migration",
  );

  let permanent404Fetches = 0;
  const deletedBookmark = {
    ...staleEntry,
    id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };
  const permanent404Harness = createBookmarkHarness([deletedBookmark], {
    async getPost() {
      permanent404Fetches += 1;
      throw Object.assign(new Error("Not found"), { status: 404 });
    },
  });
  await permanent404Harness.manager.hydrateMissingMetadata();
  assert.equal(permanent404Fetches, 1);
  assert.equal(
    permanent404Harness.manager.hasStaleMetadata(),
    false,
    "permanently 404 bookmarks should not trigger endless hydration retry loops",
  );
  await permanent404Harness.manager.hydrateMissingMetadata();
  assert.equal(permanent404Fetches, 1, "permanently 404 bookmarks should not be refetched in the same session");

  const clearEventHarness = createBookmarkHarness([persistentEntry]);
  assert.equal(clearEventHarness.manager.getAll().length, 1);
  clearEventHarness.localStorage.clear();
  clearEventHarness.dispatchStorageEvent({ key: null });
  assert.equal(clearEventHarness.manager.getAll().length, 0, "storage event with key === null should clear cached bookmarks");
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.ok(
    clearEventHarness.dispatchedEvents.some((event) => event.type === "bookmarks:updated"),
    "storage clear event should notify listeners of bookmark changes",
  );

  const olderSummaryEntry = {
    ...persistentEntry,
    id: "older-summary-loop-check",
    coverImageSignature: currentSignature,
    metadataRefreshedAt: now,
  };
  let olderSummaryGetPostCalls = 0;
  const olderSummaryStorage = createStorageMock({
    [BOOKMARK_KEY]: JSON.stringify([olderSummaryEntry]),
  });
  const olderSummaryHarness = loadBrowserScript("js/bookmark.js", {
    localStorage: olderSummaryStorage,
    window: {
      CSS: { escape: (value) => String(value) },
      CustomEvent: BookmarkCustomEvent,
      addEventListener: () => {},
      dispatchEvent: () => true,
      NotionAPI: {
        getPostSummary: () => ({
          id: olderSummaryEntry.id,
          coverImage,
          coverImageSignature: oldSignature,
        }),
        getPostSummarySnapshot: () => ({
          summary: { id: olderSummaryEntry.id, coverImage, coverImageSignature: oldSignature },
          timestamp: now - 5_000,
        }),
        getPost: async () => {
          olderSummaryGetPostCalls += 1;
          return null;
        },
      },
      SiteUtils: {
        resolveDisplayImageUrl: (value) => (typeof value === "string" && value.startsWith("https://") ? value : null),
        sanitizeImageUrl: () => null,
        sanitizeCoverBackground: (value) => value,
        normalizeImageProxySignature: (value) => (typeof value === "string" ? value.trim() : ""),
        normalizePostId: () => null,
      },
    },
  });
  assert.equal(
    olderSummaryHarness.window.BookmarkManager.hasStaleMetadata(),
    false,
    "a cached NotionAPI summary older than bookmark.metadataRefreshedAt must not mark a fresher bookmark stale",
  );
  assert.equal(
    await olderSummaryHarness.window.BookmarkManager.hydrateMissingMetadata(),
    false,
    "older cached summaries must not trigger no-op hydration writes or re-render loops",
  );
  assert.equal(olderSummaryGetPostCalls, 0);
  assert.equal(olderSummaryHarness.window.BookmarkManager.getDisplayEntries()[0].coverImageSignature, currentSignature,
    "an older summary must not replace a rotated cover signature on screen");
}

export { runBookmarkRotationChecks };
