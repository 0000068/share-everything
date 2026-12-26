(function (root, factory) {
  const exported = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = exported;
  } else if (root) {
    root.NotionContentShared = exported;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const ALL_CATEGORY = "\u5168\u90e8";
  const BOOKMARK_CATEGORY = "\u6536\u85cf";
  const DEFAULT_SITE_NAME = "Share Everything";
  // Single source of truth for the OpenGraph share image path. Bump the v= query
  // string to cache-bust; consumers (HTML files via inject-site-meta.mjs, SSR
  // helpers, and runtime JS) read this constant instead of hardcoding the path.
  const DEFAULT_SHARE_IMAGE_PATH = "/og-image.jpg?v=20261226-v828-fe223110caec";
  const FEATURED_CATEGORY_DEFINITIONS = Object.freeze([
    Object.freeze({
      name: "\u7cbe\u9009",
      emoji: "\u{1f31f}",
      color: "cyan",
      cardColor: Object.freeze({
        bg: "rgba(93, 186, 223, 0.12)",
        color: "#c3f1ff",
        border: "rgba(149, 224, 255, 0.27)",
      }),
      gradient: "linear-gradient(135deg, #3b0a45, #6d1a7e)",
    }),
  ]);
  const REMOTE_BLOG_CATEGORIES = Object.freeze([
    Object.freeze({ view: "all", name: ALL_CATEGORY, emoji: "\u{1f4cb}", color: "cyan" }),
    ...FEATURED_CATEGORY_DEFINITIONS.map(({ name, emoji, color }) => Object.freeze({ name, emoji, color })),
  ]);
  const BOOKMARK_ONLY_CATEGORIES = Object.freeze([
    Object.freeze({ view: "bookmarks", name: BOOKMARK_CATEGORY, emoji: "\u{1f4da}" }),
  ]);
  const SUPPORTED_BLOG_CATEGORIES = Object.freeze([
    ...REMOTE_BLOG_CATEGORIES.map((category) => category.name),
    BOOKMARK_CATEGORY,
  ]);
  const CATEGORY_COLORS = Object.freeze(
    FEATURED_CATEGORY_DEFINITIONS.reduce((colors, definition) => {
      colors[definition.name] = definition.cardColor;
      return colors;
    }, Object.create(null)),
  );
  const CATEGORY_GRADIENTS = Object.freeze(
    FEATURED_CATEGORY_DEFINITIONS.reduce((gradients, definition) => {
      gradients[definition.name] = definition.gradient;
      return gradients;
    }, Object.create(null)),
  );
  const DEFAULT_CATEGORY_COLOR = Object.freeze({
    bg: "rgba(0, 229, 255, 0.1)",
    color: "#00e5ff",
    border: "rgba(0, 229, 255, 0.2)",
  });
  const DEFAULT_COVER_GRADIENT = "linear-gradient(135deg, #1a1a2e, #16213e)";
  const CALENDAR_ICON_SVG =
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    + '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>'
    + '<line x1="16" y1="2" x2="16" y2="6"></line>'
    + '<line x1="8" y1="2" x2="8" y2="6"></line>'
    + '<line x1="3" y1="10" x2="21" y2="10"></line>'
    + "</svg>";
  const CLOCK_ICON_SVG =
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    + '<circle cx="12" cy="12" r="10"></circle>'
    + '<polyline points="12 6 12 12 16 14"></polyline>'
    + "</svg>";
  const CATEGORY_ICON_SVGS = Object.freeze({
    all: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>',
    featured: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.4L20 10.5l-5.8 2.1L12 18l-2.2-5.4L4 10.5l5.8-2.1L12 3z"></path></svg>',
    tool: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>',
    thought: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"></path><path d="M10 22h4"></path><path d="M12 2a7 7 0 0 0-4 12.7c.7.5 1 1.1 1 1.8h6c0-.7.3-1.3 1-1.8A7 7 0 0 0 12 2z"></path></svg>',
    guide: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4h7a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"></path><path d="M22 4h-7a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h8z"></path></svg>',
    tech: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>',
    ai: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"></rect><rect x="9" y="9" width="6" height="6" rx="1"></rect><path d="M9 2v2m6-2v2M9 20v2m6-2v2M2 9h2m-2 6h2m16-6h2m-2 6h2"></path></svg>',
    security: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>',
    life: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"></polygon></svg>',
    bookmark: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>',
    tag: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>',
  });
  const CATEGORY_FALLBACK_TONES = Object.freeze(["cyan", "emerald", "amber", "violet", "rose", "blue", "teal"]);
  const CATEGORY_COLOR_TO_TONE = Object.freeze({
    cyan: "cyan",
    blue: "blue",
    indigo: "blue",
    green: "emerald",
    emerald: "emerald",
    lime: "emerald",
    teal: "teal",
    purple: "violet",
    violet: "violet",
    orange: "amber",
    amber: "amber",
    yellow: "amber",
    brown: "amber",
    pink: "rose",
    rose: "rose",
    red: "rose",
  });
  const CATEGORY_PRESET_MATCHERS = Object.freeze([
    { match: /^(?:精选|featured|picks?)$/i, tone: "cyan", icon: CATEGORY_ICON_SVGS.featured },
    { match: /(?:工具|tool|效率|插件|软件)/i, tone: "emerald", icon: CATEGORY_ICON_SVGS.tool },
    { match: /(?:随想|随笔|想法|日常|thought|note)/i, tone: "amber", icon: CATEGORY_ICON_SVGS.thought },
    { match: /(?:教程|指南|学习|文档|guide|tutorial)/i, tone: "violet", icon: CATEGORY_ICON_SVGS.guide },
    { match: /(?:安全|隐私|security)/i, tone: "amber", icon: CATEGORY_ICON_SVGS.security },
    { match: /(?:质量|测试|quality)/i, tone: "emerald", icon: CATEGORY_ICON_SVGS.guide },
    { match: /(?:^ai$|人工智能|大模型|llm|agent)/i, tone: "blue", icon: CATEGORY_ICON_SVGS.ai },
    { match: /(?:技术|开发|代码|工程|编程|tech|engineering|dev)/i, tone: "rose", icon: CATEGORY_ICON_SVGS.tech },
    { match: /(?:生活|摄影|旅行|设计|life|design)/i, tone: "teal", icon: CATEGORY_ICON_SVGS.life },
  ]);

  function getCategoryPresentation(name, { view = "", color = "", label = "" } = {}) {
    const rawName = String(name || "").trim();
    const rawLabel = String(label || "").trim();
    if (view === "all" || (!view && (!rawName || rawName === ALL_CATEGORY))) {
      return { tone: "all", icon: CATEGORY_ICON_SVGS.all };
    }
    if (view === "bookmarks" || (!view && rawName === BOOKMARK_CATEGORY)) {
      return { tone: "amber", icon: CATEGORY_ICON_SVGS.bookmark };
    }

    const probe = `${rawName} ${rawLabel}`.trim();
    for (const preset of CATEGORY_PRESET_MATCHERS) {
      if (preset.match.test(rawName) || (rawLabel && preset.match.test(rawLabel)) || preset.match.test(probe)) {
        return { tone: preset.tone, icon: preset.icon };
      }
    }

    const colorKey = String(color || "").trim().toLowerCase();
    const mappedTone = Object.prototype.hasOwnProperty.call(CATEGORY_COLOR_TO_TONE, colorKey)
      ? CATEGORY_COLOR_TO_TONE[colorKey]
      : "";
    if (mappedTone) {
      return { tone: mappedTone, icon: CATEGORY_ICON_SVGS.tag };
    }

    let hash = 0;
    for (let i = 0; i < rawName.length; i += 1) {
      hash = ((hash << 5) - hash + rawName.charCodeAt(i)) | 0;
    }
    const tone = CATEGORY_FALLBACK_TONES[Math.abs(hash) % CATEGORY_FALLBACK_TONES.length] || "cyan";
    return { tone, icon: CATEGORY_ICON_SVGS.tag };
  }

  function getRemoteBlogCategories({ featuredName, featuredTitle, featuredEmoji } = {}) {
    if (!featuredName) return REMOTE_BLOG_CATEGORIES.slice();
    return [REMOTE_BLOG_CATEGORIES[0], {
      view: "category", name: featuredName, label: featuredTitle || featuredName,
      emoji: featuredEmoji || REMOTE_BLOG_CATEGORIES[1].emoji,
      color: REMOTE_BLOG_CATEGORIES[1].color,
    }];
  }

  function getBookmarkOnlyCategories() {
    return BOOKMARK_ONLY_CATEGORIES.slice();
  }

  function getSupportedBlogCategories() {
    return SUPPORTED_BLOG_CATEGORIES.slice();
  }

  function gradientForCategory(category) {
    return CATEGORY_GRADIENTS[category] || DEFAULT_COVER_GRADIENT;
  }

  function getCategoryColor(category) {
    return CATEGORY_COLORS[category] || DEFAULT_CATEGORY_COLOR;
  }

  const titleDefaults = Object.freeze({
    home: "{siteName}", blog: "{title} — {siteName}", post: "{title} — {siteName}", article: "{title} — {siteName}",
  });

  function formatSiteTitle(template, { title = "", siteName = "" }) {
    return template.replace(/\{(title|siteName)\}/g, (_, token) => token === "title" ? title : siteName);
  }

  function getSitePresentation(config = {}) {
    const name = typeof config.siteName === "string" && config.siteName.trim() ? config.siteName.trim() : DEFAULT_SITE_NAME;
    const color = (value, fallback) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    const titles = Object.fromEntries(Object.entries(titleDefaults).map(([key, fallback]) =>
      [key, typeof config.titles?.[key] === "string" && config.titles[key].trim() ? config.titles[key] : fallback]));
    return {
      name, titles, subtitle: String(config.subtitle ?? "探索、记录、分享"),
      shortName: String(config.shortName || Array.from(name).slice(0, 12).join("")),
      themeColor: color(config.theme_color, "#111528"), backgroundColor: color(config.background_color, "#0a0e1a"),
      pageSize: Number.isInteger(config.pageSize) && config.pageSize >= 1 && config.pageSize <= 100 ? config.pageSize : 9,
    };
  }

  return Object.freeze({
    getSitePresentation,
    formatSiteTitle,
    ALL_CATEGORY,
    BOOKMARK_CATEGORY,
    BOOKMARK_ONLY_CATEGORIES,
    CALENDAR_ICON_SVG,
    CATEGORY_COLORS,
    CATEGORY_GRADIENTS,
    CLOCK_ICON_SVG,
    DEFAULT_CATEGORY_COLOR,
    DEFAULT_COVER_GRADIENT,
    DEFAULT_SHARE_IMAGE_PATH,
    DEFAULT_SITE_NAME,
    FEATURED_CATEGORY_DEFINITIONS,
    REMOTE_BLOG_CATEGORIES,
    SUPPORTED_BLOG_CATEGORIES,
    getBookmarkOnlyCategories,
    getCategoryColor,
    getCategoryPresentation,
    getRemoteBlogCategories,
    getSupportedBlogCategories,
    gradientForCategory,
  });
});
