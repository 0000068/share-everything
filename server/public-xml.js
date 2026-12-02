const PUBLIC_XML_CACHE_CONTROL = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";

function escapeXml(value) {
  return String(value)
    // XML 1.0 accepts tab, LF, CR and the following Unicode scalar ranges.
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

module.exports = { escapeXml, PUBLIC_XML_CACHE_CONTROL };
