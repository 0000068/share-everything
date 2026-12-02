const compactId = /^[\da-f]{32}$/i;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const notionHost = /(?:^|\.)(?:notion\.so|notion\.com|notion\.site)$/i;

function parseDatabaseId(input) {
  let value = typeof input === "string" ? input.trim() : "";
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!notionHost.test(url.hostname) || url.username || url.password || url.port) return "";
      const segment = url.pathname.replace(/\/+$/, "").split("/").pop() || "";
      value = segment.match(/(?:^|-)([\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i)?.[1] || "";
    } catch {
      return "";
    }
  }
  return compactId.test(value) || uuid.test(value) ? value.replaceAll("-", "").toLowerCase() : "";
}

module.exports = { parseDatabaseId };
