const {
  buildArticleStructuredData: buildSharedArticleStructuredData,
  renderBlocks,
} = require("../js/notion-content");
const { DEFAULT_SHARE_IMAGE_PATH } = require("../js/notion-content-shared");
const { getSiteOrigin } = require("./notion-client");
const { getSiteName } = require("./notion-config");
const { readPublicPostId } = require("./public-content");

function renderPostContent(postOrBlocks, { baseOrigin } = {}) {
  const content = Array.isArray(postOrBlocks)
    ? postOrBlocks
    : Array.isArray(postOrBlocks?.content)
      ? postOrBlocks.content
      : [];

  // Keep relative URLs on the current deployment, even when SEO uses a custom domain.
  return renderBlocks(content, { baseOrigin, siteOrigin: baseOrigin || getSiteOrigin() });
}

function buildPostPath(pageId) {
  const normalizedPageId = readPublicPostId(pageId);
  return normalizedPageId ? `/posts/${normalizedPageId}` : "/post.html";
}

function buildPostUrl(pageId) {
  return `${getSiteOrigin()}${buildPostPath(pageId)}`;
}

function buildArticleStructuredData(post) {
  const siteOrigin = getSiteOrigin();

  return buildSharedArticleStructuredData(post, {
    canonicalUrl: buildPostUrl(post.id),
    defaultShareImageUrl: `${siteOrigin}${DEFAULT_SHARE_IMAGE_PATH}`,
    siteName: getSiteName(),
    baseOrigin: siteOrigin,
  });
}

module.exports = {
  buildArticleStructuredData,
  buildPostPath,
  buildPostUrl,
  buildSharedArticleStructuredData,
  renderPostContent,
};
