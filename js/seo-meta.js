(() => {
  const siteUtils = window.SiteUtils || {};
  const canonical = document.querySelector?.('link[rel="canonical"]')?.href;
  const configuredOrigin = new URL(canonical || window.location.href, window.location.origin).origin;
  const DEFAULT_OG_IMAGE_URL = new URL(
    (window.NotionContentShared?.DEFAULT_SHARE_IMAGE_PATH || "/og-image.jpg?v=20261225-v823-e9d6b61966a3"),
    configuredOrigin,
  ).href;
  const DEFAULT_OG_IMAGE_ALT =
    typeof siteUtils.getSiteName === "function" ? siteUtils.getSiteName() : "Site";

  function ensureMetaTag(selector, attributes) {
    let meta = document.head?.querySelector(selector);
    if (!meta) {
      meta = document.createElement("meta");
      Object.entries(attributes).forEach(([key, value]) => {
        meta.setAttribute(key, value);
      });
      document.head?.appendChild(meta);
    }
    return meta;
  }

  function ensureLinkTag(selector, attributes) {
    let link = document.head?.querySelector(selector);
    if (!link) {
      link = document.createElement("link");
      Object.entries(attributes).forEach(([key, value]) => {
        link.setAttribute(key, value);
      });
      document.head?.appendChild(link);
    }
    return link;
  }

  function sanitizeMetaImageUrl(candidate) {
    if (typeof siteUtils.resolveShareImageUrl === "function") {
      return siteUtils.resolveShareImageUrl(candidate, DEFAULT_OG_IMAGE_URL) || DEFAULT_OG_IMAGE_URL;
    }

    return DEFAULT_OG_IMAGE_URL;
  }

  function updateSeoMeta({
    title,
    description,
    url = window.location.href,
    canonicalUrl = url,
    ogTitle = title,
    ogDescription = description,
    ogImage = DEFAULT_OG_IMAGE_URL,
    ogImageAlt = DEFAULT_OG_IMAGE_ALT,
    ogType,
    robots,
  } = {}) {
    const resolvedUrl = new URL(url, window.location.href);
    resolvedUrl.hash = "";
    const resolvedCanonicalUrl = new URL(canonicalUrl, window.location.href);
    resolvedCanonicalUrl.hash = "";
    for (const target of [resolvedUrl, resolvedCanonicalUrl]) {
      if (target.origin === window.location.origin) {
        const publicOrigin = new URL(configuredOrigin);
        target.protocol = publicOrigin.protocol;
        target.hostname = publicOrigin.hostname;
        target.port = publicOrigin.port;
      }
    }
    const resolvedOgImage = sanitizeMetaImageUrl(ogImage);

    if (typeof title === "string" && title) {
      document.title = title;
    }

    if (typeof description === "string") {
      ensureMetaTag('meta[name="description"]', {
        name: "description",
      }).content = description;
    }

    if (typeof ogTitle === "string" && ogTitle) {
      ensureMetaTag('meta[property="og:title"]', {
        property: "og:title",
      }).content = ogTitle;
    }

    if (typeof ogDescription === "string") {
      ensureMetaTag('meta[property="og:description"]', {
        property: "og:description",
      }).content = ogDescription;
    }

    if (typeof ogType === "string" && ogType) {
      ensureMetaTag('meta[property="og:type"]', {
        property: "og:type",
      }).content = ogType;
    }

    ensureMetaTag('meta[property="og:url"]', {
      property: "og:url",
    }).content = resolvedUrl.href;
    ensureMetaTag('meta[property="og:image"]', {
      property: "og:image",
    }).content = resolvedOgImage;
    ensureMetaTag('meta[property="og:image:alt"]', {
      property: "og:image:alt",
    }).content = typeof ogImageAlt === "string" && ogImageAlt ? ogImageAlt : DEFAULT_OG_IMAGE_ALT;

    ensureLinkTag('link[rel="canonical"]', {
      rel: "canonical",
    }).href = resolvedCanonicalUrl.href;

    if (typeof robots === "string" && robots) {
      ensureMetaTag('meta[name="robots"]', {
        name: "robots",
      }).content = robots;
    } else if (robots === null) {
      document.head?.querySelector('meta[name="robots"]')?.remove();
    }
  }

  window.SeoMeta = Object.freeze({
    ensureLinkTag,
    ensureMetaTag,
    updateSeoMeta,
  });
  window.updateSeoMeta = updateSeoMeta;

  function getUrlWithoutTrackingQuery(value) {
    const resolvedUrl = new URL(value, window.location.href);
    resolvedUrl.hash = "";
    resolvedUrl.search = "";
    return resolvedUrl.href;
  }

  const initialDescription = document.querySelector('meta[name="description"]')?.content;
  const initialCanonicalHref = document.querySelector('link[rel="canonical"]')?.href;
  const initialOgUrl =
    document.querySelector('meta[property="og:url"]')?.content ||
    initialCanonicalHref ||
    getUrlWithoutTrackingQuery(window.location.href);
  const initialCanonicalUrl = initialCanonicalHref || initialOgUrl;

  updateSeoMeta({
    title: document.title,
    description: initialDescription,
    ogTitle: document.querySelector('meta[property="og:title"]')?.content || document.title,
    ogDescription:
      document.querySelector('meta[property="og:description"]')?.content || initialDescription,
    ogImage: document.querySelector('meta[property="og:image"]')?.content || DEFAULT_OG_IMAGE_URL,
    ogImageAlt:
      document.querySelector('meta[property="og:image:alt"]')?.content || DEFAULT_OG_IMAGE_ALT,
    ogType: document.querySelector('meta[property="og:type"]')?.content || "website",
    robots: document.querySelector('meta[name="robots"]')?.content ?? null,
    url: initialOgUrl,
    canonicalUrl: initialCanonicalUrl,
  });
})();
