(() => {
  const BOOKMARK_KEY = "bookmarked_posts";
  const ITEM = "bookmarked_post:";
  const LEGACY_ITEM = "migrated_bookmarked_post:";
  const META = "bookmarked_post_metadata:";
  const BOOKMARK_METADATA_HYDRATION_GENERATION = 9;
  // Keep freshness aligned with NotionAPI summary TTL so refreshes cannot reuse the same stale session summary.
  const BOOKMARK_METADATA_FRESHNESS_MS = 1000 * 60 * 30;
  const BOOKMARK_METADATA_FUTURE_CLOCK_SKEW_MS = 1000 * 60 * 5;
  const siteUtils = window.SiteUtils || {};
  const resolveDisplayImageUrl = siteUtils.resolveDisplayImageUrl;
  const sanitizeImageUrl = siteUtils.sanitizeImageUrl;
  const sanitizeCoverBackground = siteUtils.sanitizeCoverBackground;
  const normalizeImageProxySignature = siteUtils.normalizeImageProxySignature;
  const normalizePostId = siteUtils.normalizePostId;
  let bookmarksCache = null;
  let failedMigration = null;
  let metadataHydrationTask = null;
  let storageSyncTimer = null;
  const recentlyRemoved = new Map();

  function escapeSelectorValue(value) {
    return window.CSS.escape(String(value));
  }

  function normalizeText(value, fallback = "") {
    return typeof value === "string" ? value : fallback;
  }

  function normalizeTags(value) {
    if (!Array.isArray(value)) return [];

    return value
      .map((tag) => normalizeText(tag).trim())
      .filter(Boolean);
  }

  function normalizePersistentCoverImage(value) {
    if (typeof resolveDisplayImageUrl === "function") {
      return resolveDisplayImageUrl(value);
    }

    if (typeof sanitizeImageUrl === "function") {
      return sanitizeImageUrl(value);
    }

    return null;
  }

  function normalizeBookmarkId(value) {
    const legacyId = normalizeText(value).trim();
    if (!legacyId) return "";

    const canonicalId = typeof normalizePostId === "function"
      ? normalizePostId(legacyId)
      : null;
    return canonicalId || legacyId;
  }

  function validRefreshTime(value, now = Date.now()) {
    const time = Number(value);
    return Number.isFinite(time) && time > 0 && time <= now + BOOKMARK_METADATA_FUTURE_CLOCK_SKEW_MS ? time : 0;
  }

  function normalizeBookmark(entry) {
    if (!entry || typeof entry !== "object") return null;

    const id = normalizeBookmarkId(entry.id);
    if (!id) return null;

    const title = normalizeText(entry.title);
    const excerpt = normalizeText(entry.excerpt);
    const tags = normalizeTags(entry.tags);
    const metadataVersion = Number.isFinite(Number(entry.metadataVersion))
      ? Number(entry.metadataVersion)
      : 1;
    const metadataRefreshedAt = title.trim() ? validRefreshTime(entry.metadataRefreshedAt) : 0;

    return {
      id,
      title,
      category: normalizeText(entry.category),
      categoryLabel: normalizeText(entry.categoryLabel),
      categoryColor: entry.categoryColor && typeof entry.categoryColor === "object" ? {
        bg: normalizeText(entry.categoryColor.bg),
        color: normalizeText(entry.categoryColor.color),
        border: normalizeText(entry.categoryColor.border),
      } : null,
      excerpt,
      date: normalizeText(entry.date),
      updatedAt: normalizeText(entry.updatedAt),
      readTime: normalizeText(entry.readTime),
      coverImage: normalizePersistentCoverImage(entry.coverImage),
      coverImageSignature:
        typeof normalizeImageProxySignature === "function"
          ? normalizeImageProxySignature(entry.coverImageSignature)
          : "",
      coverEmoji: normalizeText(entry.coverEmoji, "📝"),
      coverGradient:
        typeof sanitizeCoverBackground === "function"
          ? sanitizeCoverBackground(entry.coverGradient)
          : null,
      tags,
      metadataVersion,
      metadataRefreshedAt,
      timestamp: Number.isFinite(Number(entry.timestamp)) ? Number(entry.timestamp) : Date.now(),
    };
  }

  function normalizeBookmarkCollection(value) {
    if (!Array.isArray(value)) return [];

    const seenIds = new Set();
    const normalized = [];
    for (const entry of value) {
      const bookmark = normalizeBookmark(entry);
      if (!bookmark || seenIds.has(bookmark.id)) continue;
      seenIds.add(bookmark.id);
      normalized.push(bookmark);
    }
    return normalized;
  }

  function parseStored(raw) {
    if (raw === null) return undefined;
    try { return JSON.parse(raw); } catch { return undefined; }
  }

  function readStored(key) {
    return parseStored(localStorage.getItem(key));
  }

  function migrateLegacy(raw, entries) {
    const copies = [];
    try {
      for (const entry of entries) {
        const key = LEGACY_ITEM + entry.id;
        if (localStorage.getItem(BOOKMARK_KEY) !== raw) return;
        if (localStorage.getItem(ITEM + entry.id) === null && localStorage.getItem(key) === null) {
          localStorage.setItem(key, JSON.stringify(entry));
          copies.push(key);
        }
      }
      if (localStorage.getItem(BOOKMARK_KEY) === raw) localStorage.removeItem(BOOKMARK_KEY);
      failedMigration = null;
    } catch {
      failedMigration = raw;
      // The old array owns these records until a complete copy is committed.
      for (const key of copies) {
        if (localStorage.getItem(BOOKMARK_KEY) !== raw) break;
        localStorage.removeItem(key);
      }
    }
  }

  function removeStoredBookmark(id) {
    localStorage.removeItem(LEGACY_ITEM + id);
    localStorage.removeItem(META + id);
    const legacy = readStored(BOOKMARK_KEY);
    if (Array.isArray(legacy) && legacy.some(item => normalizeBookmarkId(item?.id) === id)) {
      try {
        localStorage.setItem(ITEM + id, "null");
        return;
      } catch (error) {
        if (error?.name !== "QuotaExceededError") throw error;
        // Shrinking the original value also works when there is no room for a tombstone.
        const latest = readStored(BOOKMARK_KEY);
        if (Array.isArray(latest)) {
          const remaining = latest.filter(item => normalizeBookmarkId(item?.id) !== id);
          if (remaining.length) localStorage.setItem(BOOKMARK_KEY, JSON.stringify(remaining));
          else localStorage.removeItem(BOOKMARK_KEY);
        }
      }
    }
    localStorage.removeItem(ITEM + id);
  }

  function readBookmarks() {
    if (bookmarksCache) return bookmarksCache;
    const entries = new Map();
    try {
      const raw = localStorage.getItem(BOOKMARK_KEY);
      const legacy = parseStored(raw);
      if (Array.isArray(legacy) && raw !== failedMigration) migrateLegacy(raw, normalizeBookmarkCollection(legacy));
      const pending = readStored(BOOKMARK_KEY);
      for (const entry of normalizeBookmarkCollection(pending)) entries.set(entry.id, entry);
      const ids = new Set(entries.keys());
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) || "";
        if (key.startsWith(ITEM)) ids.add(key.slice(ITEM.length));
        if (key.startsWith(LEGACY_ITEM)) ids.add(key.slice(LEGACY_ITEM.length));
      }
      for (const id of ids) {
        const current = readStored(ITEM + id);
        if (current === null && !Array.isArray(pending)) {
          removeStoredBookmark(id);
          continue;
        }
        const value = current === undefined ? readStored(LEGACY_ITEM + id) ?? entries.get(id) : current;
        const entry = normalizeBookmark(value);
        if (!entry || entry.id !== id) { entries.delete(id); continue; }
        const meta = normalizeBookmark(readStored(META + id));
        const useMeta = meta?.id === id && meta.timestamp === entry.timestamp && meta.metadataRefreshedAt >= entry.metadataRefreshedAt;
        entries.set(id, useMeta ? meta : entry);
      }
    } catch (error) { console.debug("Bookmark storage unavailable:", error); }
    bookmarksCache = [...entries.values()].sort((a, b) => b.timestamp - a.timestamp);
    return bookmarksCache;
  }

  function getAll() {
    return [...readBookmarks()];
  }

  function getCurrentPostSummary(id, { allowPartial = false } = {}) {
    try {
      const summary = window.NotionAPI?.getPostSummary?.(id);
      return summary && (allowPartial || !summary.isPartial) ? summary : null;
    } catch (error) {
      return null;
    }
  }

  function normalizeVolatileCoverMetadata(source) {
    return {
      coverImage: normalizePersistentCoverImage(source?.coverImage),
      coverImageSignature:
        typeof normalizeImageProxySignature === "function"
          ? normalizeImageProxySignature(source?.coverImageSignature)
          : "",
    };
  }

  function mergeVolatileCoverMetadata(bookmark, source) {
    return {
      ...bookmark,
      ...normalizeVolatileCoverMetadata(source),
    };
  }

  function hasVolatileCoverMetadataChanged(bookmark, source) {
    const current = normalizeVolatileCoverMetadata(bookmark);
    const latest = normalizeVolatileCoverMetadata(source);
    return (
      current.coverImage !== latest.coverImage ||
      current.coverImageSignature !== latest.coverImageSignature
    );
  }

  function hasExpiredMetadata(bookmark, now = Date.now()) {
    if (Number(bookmark?.metadataVersion || 0) < BOOKMARK_METADATA_HYDRATION_GENERATION) {
      return true;
    }

    const refreshedAt = Number(bookmark?.metadataRefreshedAt || 0);
    if (!Number.isFinite(refreshedAt) || refreshedAt <= 0) return true;
    if (refreshedAt > now + BOOKMARK_METADATA_FUTURE_CLOCK_SKEW_MS) return true;
    return now - refreshedAt >= BOOKMARK_METADATA_FRESHNESS_MS;
  }

  function getDisplayEntries(entries = readBookmarks()) {
    return entries.map((bookmark) => {
      const currentSummary = getFresherPostSummarySnapshot(bookmark)?.summary;
      if (currentSummary) {
        return mergeVolatileCoverMetadata(bookmark, currentSummary);
      }

      if (hasExpiredMetadata(bookmark)) {
        return {
          ...bookmark,
          coverImage: null,
          coverImageSignature: "",
        };
      }

      return { ...bookmark };
    });
  }

  function persistMembership(id, entry) {
    try {
      if (entry) {
        localStorage.setItem(ITEM + id, JSON.stringify(entry));
      } else {
        removeStoredBookmark(id);
      }
      failedMigration = null;
      bookmarksCache = null;
    } catch (error) {
      console.debug("Failed to persist bookmark:", error);
      return false;
    }
    // Membership is authoritative even if cleanup is interrupted.
    if (entry) {
      try { localStorage.removeItem(LEGACY_ITEM + id); localStorage.removeItem(META + id); } catch { /* best effort */ }
    }
    return true;
  }

  function dispatchBookmarksUpdated() {
    if (typeof window.dispatchEvent !== "function") return;
    if (typeof window.CustomEvent !== "function") return;

    const detail = { bookmarks: getAll() };
    const event = new window.CustomEvent("bookmarks:updated", { detail });
    window.dispatchEvent(event);
  }

  function isBookmarked(id) {
    const normalizedId = normalizeBookmarkId(id);
    return Boolean(
      normalizedId && readBookmarks().some((bookmark) => bookmark.id === normalizedId)
    );
  }

  function getFresherPostSummarySnapshot(bookmark) {
    const currentSummary = getCurrentPostSummary(bookmark?.id);
    if (!currentSummary) return null;
    const snapshot = window.NotionAPI?.getPostSummarySnapshot?.(bookmark?.id);
    const snapshotTs = Number(snapshot?.timestamp || 0);
    if (snapshotTs > 0 && (!validRefreshTime(snapshotTs) || validRefreshTime(bookmark?.metadataRefreshedAt) > snapshotTs)) {
      return null;
    }
    return {
      summary: currentSummary,
      timestamp: snapshotTs > 0 ? snapshotTs : Date.now(),
    };
  }

  function needsMetadataHydration(bookmark) {
    if (hasExpiredMetadata(bookmark)) return true;
    const freshSummary = getFresherPostSummarySnapshot(bookmark);
    return Boolean(
      freshSummary && hasVolatileCoverMetadataChanged(bookmark, freshSummary.summary)
    );
  }

  const permanentlyFailedHydrationIds = new Set();

  function shouldHydrate(entry, ids) {
    return (!ids || ids.has(entry.id)) && !permanentlyFailedHydrationIds.has(entry.id) && needsMetadataHydration(entry);
  }

  function hasStaleMetadata(ids) {
    return readBookmarks().some(entry => shouldHydrate(entry, ids));
  }

  const hasLegacyMetadata = hasStaleMetadata;

  function parseSerializedTags(value) {
    if (typeof value !== "string" || !value.trim()) return [];

    try {
      return normalizeTags(JSON.parse(value));
    } catch (error) {
      return [];
    }
  }

  function createBookmarkEntry(
    source,
    { timestamp = Date.now(), metadataRefreshedAt = source?.metadataRefreshedAt ?? Date.now() } = {},
  ) {
    return normalizeBookmark({
      ...source,
      coverEmoji: source?.coverEmoji || "📝",
      metadataVersion: source?.metadataVersion ?? BOOKMARK_METADATA_HYDRATION_GENERATION,
      metadataRefreshedAt: source?.isPartial ? 0 : metadataRefreshedAt,
      timestamp,
    });
  }

  function buildCardBookmarkSource(card, postId) {
    if (!card || typeof card.querySelector !== "function") {
      return null;
    }

    const coverPlaceholder = card.querySelector(".blog-card-cover-placeholder");
    const title = card.querySelector(".blog-card-title")?.textContent || "";
    const excerpt = card.querySelector(".blog-card-excerpt")?.textContent || "";
    const category = card.querySelector(".blog-card-category")?.textContent || "";
    const tags = parseSerializedTags(card.dataset?.postTags);
    const metaSpans = card.querySelectorAll(".blog-card-meta > span");
    const firstMeta = metaSpans[0]?.textContent?.trim() || "";
    const secondMeta = metaSpans[1]?.textContent?.trim() || "";
    const firstIsDate = metaSpans.length >= 2 || /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(firstMeta);
    const date = firstIsDate ? firstMeta : "";
    const readTime = firstIsDate ? secondMeta : firstMeta;
    const img = card.querySelector(".blog-card-cover-img img");
    const emoji = card.querySelector(".blog-card-cover-placeholder:not(.blog-card-cover-img) span");

    return {
      id: postId,
      isPartial: true,
      title,
      excerpt,
      category,
      date,
      readTime,
      coverImage: img?.src || null,
      coverImageSignature: card.dataset?.coverSignature || "",
      coverEmoji: coverPlaceholder?.dataset?.coverEmoji || emoji?.textContent || "📝",
      coverGradient: coverPlaceholder?.dataset?.coverGradient || null,
      tags,
    };
  }

  function currentBookmark(id) {
    bookmarksCache = null;
    return readBookmarks().find(bookmark => bookmark.id === id);
  }

  function toggleMembership(postId, sourceForAdd, displayed = bookmarksCache?.some(entry => entry.id === postId)) {
    // Storage events invalidate the cache before the debounced UI refresh.
    const removed = currentBookmark(postId);
    if (displayed !== undefined && displayed !== Boolean(removed)) {
      dispatchBookmarksUpdated();
      return Boolean(removed);
    }
    const source = removed ? null : sourceForAdd(postId);
    if (!removed && !source) return null;
    if (!removed && !normalizeText(source?.title).trim()) {
      dispatchBookmarksUpdated();
      return false;
    }
    const entry = removed ? null : createBookmarkEntry({ ...source, id: postId });
    if (!persistMembership(postId, entry)) return null;
    if (entry) permanentlyFailedHydrationIds.delete(postId);
    for (const [id, entry] of recentlyRemoved) {
      if (Date.now() - entry.removedAt > 5_000) recentlyRemoved.delete(id);
    }
    if (removed) {
      recentlyRemoved.delete(postId);
      recentlyRemoved.set(postId, { post: removed, removedAt: Date.now() });
      if (recentlyRemoved.size > 16) recentlyRemoved.delete(recentlyRemoved.keys().next().value);
    } else {
      recentlyRemoved.delete(postId);
    }
    dispatchBookmarksUpdated();
    return Boolean(entry);
  }

  function toggle(post, displayed) {
    const id = normalizeBookmarkId(post?.id);
    return id ? toggleMembership(id, () => post, displayed) : null;
  }

  function findBookmarkSource(normalizedPostId) {
    const removed = recentlyRemoved.get(normalizedPostId);
    const retained = removed && Date.now() - removed.removedAt <= 5_000 ? removed.post : null;
    return getCurrentPostSummary(normalizedPostId) || retained
      || buildCardBookmarkSource(document.querySelector(
        `[data-post-id="${escapeSelectorValue(normalizedPostId)}"]`,
      ), normalizedPostId)
      || getCurrentPostSummary(normalizedPostId, { allowPartial: true });
  }

  function toggleById(postId, displayed) {
    const id = normalizeBookmarkId(postId);
    return id ? toggleMembership(id, findBookmarkSource, displayed) : null;
  }

  async function hydrateMissingMetadata({ signal, ids, prewarm = true } = {}) {
    if (signal?.aborted) return false;
    if (metadataHydrationTask && !metadataHydrationTask.signal?.aborted) {
      return metadataHydrationTask.promise;
    }
    const api = window.NotionAPI;
    if (!api) return false;
    const bookmarks = getAll();
    const pending = bookmarks.filter(entry => shouldHydrate(entry, ids));
    if (!pending.length) return false;

    const task = { signal };
    task.promise = (async () => {
      const ready = new Map();
      let changed = false;

      function collect(bookmark, source, refreshedAt) {
        const entry = createBookmarkEntry({
          ...bookmark, ...source, metadataVersion: BOOKMARK_METADATA_HYDRATION_GENERATION,
        }, { timestamp: bookmark.timestamp, metadataRefreshedAt: refreshedAt });
        if (entry) ready.set(bookmark.id, entry);
      }

      function useSummary(bookmark) {
        const snapshot = getFresherPostSummarySnapshot(bookmark);
        if (!snapshot) return false;
        collect(bookmark, snapshot.summary, snapshot.timestamp);
        return true;
      }

      function flush() {
        if (signal?.aborted || !ready.size) return;
        // Re-read membership and timestamps at each commit: another tab can
        // remove, re-add or refresh an entry while a request is in flight.
        bookmarksCache = null;
        for (const entry of readBookmarks()) {
          const hydrated = ready.get(entry.id);
          if (!hydrated || validRefreshTime(entry.metadataRefreshedAt) > hydrated.metadataRefreshedAt) continue;
          try {
            localStorage.setItem(META + entry.id, JSON.stringify({ ...hydrated, timestamp: entry.timestamp }));
            changed = true;
          } catch (error) {
            console.debug("Failed to refresh bookmark metadata:", error);
          }
        }
        bookmarksCache = null;
        ready.clear();
      }

      let missing = pending.filter(entry => !useSummary(entry));
      flush();
      // One ordinary, unfiltered first page can replace several full article
      // requests. Never send the private search or the list of bookmark IDs.
      if (prewarm && missing.length > 1 && api.queryPosts && !api.hasCachedPosts?.()) {
        try {
          await api.queryPosts({}, { signal });
        } catch {
          // A failed listing is not a 404 for any bookmark. Let bounded
          // retries use individual reads rather than fan out right now.
          return changed;
        }
        if (signal?.aborted) return false;
        missing = missing.filter(entry => !useSummary(entry));
        flush();
      }
      for (const bookmark of missing) {
        if (signal?.aborted) return false;
        if (!api.getPost) break;
        try {
          const source = await api.getPost(bookmark.id, { signal });
          if (signal?.aborted) return false;
          if (source) collect(bookmark, source, Date.now());
        } catch (error) {
          if (signal?.aborted) return false;
          if (error?.status === 404 || error?.status === 400) permanentlyFailedHydrationIds.add(bookmark.id);
          if (error?.status === 429) break;
        }
        if (ready.size >= 3) flush();
      }
      flush();
      return changed || JSON.stringify(bookmarks) !== JSON.stringify(readBookmarks());
    })().finally(() => {
      if (metadataHydrationTask === task) metadataHydrationTask = null;
    });
    metadataHydrationTask = task;
    return task.promise;
  }

  function scheduleStorageBookmarksUpdated() {
    clearTimeout(storageSyncTimer);
    storageSyncTimer = setTimeout(() => {
      storageSyncTimer = null;
      dispatchBookmarksUpdated();
    }, 100);
  }

  window.addEventListener("storage", (event) => {
    const key = event.key;
    if (key !== null && key !== BOOKMARK_KEY && ![ITEM, LEGACY_ITEM, META].some((prefix) => key?.startsWith(prefix))) return;
    if (key === null) permanentlyFailedHydrationIds.clear();
    else if (key.startsWith(ITEM)) permanentlyFailedHydrationIds.delete(key.slice(ITEM.length));
    const previous = bookmarksCache;
    bookmarksCache = null;
    if (previous && JSON.stringify(previous) === JSON.stringify(readBookmarks())) return;
    scheduleStorageBookmarksUpdated();
  });

  window.BookmarkManager = {
    getAll,
    getDisplayEntries,
    isBookmarked,
    hasStaleMetadata,
    hasLegacyMetadata,
    hydrateMissingMetadata,
    toggle,
    toggleById,
  };
})();
