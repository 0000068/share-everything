const crypto = require("node:crypto");

const IMAGE_PROXY_SIGNATURE_PARAMETER = "sig";
const IMAGE_PROXY_SIGNATURE_VERSION = "v1";
const IMAGE_PROXY_SIGNATURE_SCOPES = Object.freeze({
  image: "image-source",
  cover: "cover-source",
  block: "image-block",
});
const IMAGE_SOURCE_MAX_LENGTH = 4_096;
const IMAGE_PROXY_MIN_SIGNING_SECRET_BYTES = 32;
const IMAGE_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function normalizeSigningSecret(value) {
  const secret = String(value || "").trim();
  return Buffer.byteLength(secret, "utf8") >= IMAGE_PROXY_MIN_SIGNING_SECRET_BYTES
    ? secret
    : "";
}

function readSigningSecret() {
  const dedicatedSecret = String(process.env.IMAGE_PROXY_SIGNING_SECRET || "").trim();
  // An explicitly configured weak secret is a deployment error. Fail closed
  // instead of silently falling back to a different key and masking the typo.
  if (dedicatedSecret) return normalizeSigningSecret(dedicatedSecret);
  return normalizeSigningSecret(process.env.NOTION_TOKEN);
}

function readPreviousSigningSecret() {
  return normalizeSigningSecret(process.env.IMAGE_PROXY_SIGNING_SECRET_PREVIOUS);
}

function deriveSigningKey(secret) {
  if (!secret) return null;
  return crypto
    .createHash("sha256")
    .update("share-everything:image-proxy:key:v1\0", "utf8")
    .update(secret, "utf8")
    .digest();
}

const IMAGE_PROXY_SIGNING_KEY = deriveSigningKey(readSigningSecret());
const IMAGE_PROXY_PREVIOUS_SIGNING_KEY = deriveSigningKey(readPreviousSigningSecret());

function canonicalizeImageSource(candidate, baseUrl) {
  if (typeof candidate !== "string" || !candidate.trim()) return "";

  try {
    const parsed = baseUrl ? new URL(candidate.trim(), baseUrl) : new URL(candidate.trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port !== "") return "";
    parsed.hash = "";
    return parsed.href.length <= IMAGE_SOURCE_MAX_LENGTH ? parsed.href : "";
  } catch {
    return "";
  }
}

function getSignatureScopePrefix(scope = "image") {
  return Object.hasOwn(IMAGE_PROXY_SIGNATURE_SCOPES, scope)
    ? IMAGE_PROXY_SIGNATURE_SCOPES[scope]
    : IMAGE_PROXY_SIGNATURE_SCOPES.image;
}

function createImageSourceSignatureWithKey(candidate, signingKey, scope = "image") {
  const canonicalSource = canonicalizeImageSource(candidate);
  if (!canonicalSource || !signingKey) return "";

  return crypto
    .createHmac("sha256", signingKey)
    .update(`${getSignatureScopePrefix(scope)}:${IMAGE_PROXY_SIGNATURE_VERSION}\0${canonicalSource}`, "utf8")
    .digest("base64url");
}

function createImageSourceSignature(candidate, { scope = "image" } = {}) {
  return createImageSourceSignatureWithKey(candidate, IMAGE_PROXY_SIGNING_KEY, scope);
}

function verifyImageSourceSignature(candidate, signature, { scopes = ["image"] } = {}) {
  const normalizedSignature = typeof signature === "string" ? signature : "";
  if (!IMAGE_SIGNATURE_PATTERN.test(normalizedSignature)) return false;
  const allowedScopes = Array.isArray(scopes) && scopes.length > 0 ? scopes : ["image"];

  return [IMAGE_PROXY_SIGNING_KEY, IMAGE_PROXY_PREVIOUS_SIGNING_KEY]
    .filter(Boolean)
    .some((signingKey) => allowedScopes.some((scope) => {
      const expectedSignature = createImageSourceSignatureWithKey(candidate, signingKey, scope);
      return expectedSignature.length === normalizedSignature.length && crypto.timingSafeEqual(
        Buffer.from(expectedSignature, "ascii"),
        Buffer.from(normalizedSignature, "ascii"),
      );
    }));
}

function isImageProxySigningConfigured() {
  return Boolean(IMAGE_PROXY_SIGNING_KEY);
}

function authorizeImageSourceQuery(query, allowedKeys, { scopes = ["image"] } = {}) {
  if (!isImageProxySigningConfigured()) {
    return {
      ok: false,
      status: 503,
      error: "Image proxy is not configured",
    };
  }

  const allowed = allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys || []);
  const entries = Object.entries(query || {});
  if (
    !entries.every(([key]) => allowed.has(key))
    || entries.some(([, value]) => typeof value !== "string")
  ) {
    return {
      ok: false,
      status: 400,
      error: "Invalid image request",
    };
  }

  const sourceValue = typeof query?.src === "string" ? query.src : "";
  const signature = typeof query?.[IMAGE_PROXY_SIGNATURE_PARAMETER] === "string"
    ? query[IMAGE_PROXY_SIGNATURE_PARAMETER]
    : "";
  const source = canonicalizeImageSource(sourceValue);
  if (!source || source !== sourceValue) {
    return {
      ok: false,
      status: 400,
      error: "Invalid image source",
    };
  }
  if (!verifyImageSourceSignature(source, signature, { scopes })) {
    return {
      ok: false,
      status: 403,
      error: "Image source is not authorized",
    };
  }

  return {
    ok: true,
    source,
  };
}

function withCoverImageSignature(post) {
  if (!post || typeof post !== "object") return post;
  const signature = createImageSourceSignature(post.coverImage, { scope: "cover" });
  if (!signature) return post;

  return {
    ...post,
    coverImageSignature: signature,
  };
}

function withBlockImageSignatures(blocks) {
  if (!Array.isArray(blocks)) return [];

  return blocks.map((block) => {
    if (!block || typeof block !== "object") return block;
    const children = Array.isArray(block.children)
      ? withBlockImageSignatures(block.children)
      : null;
    const signature = block.type === "image"
      ? createImageSourceSignature(block.url, { scope: "block" })
      : "";

    if (!children && !signature) return block;
    return {
      ...block,
      ...(children ? { children } : {}),
      ...(signature ? { imageProxySignature: signature } : {}),
    };
  });
}

module.exports = {
  IMAGE_PROXY_SIGNATURE_PARAMETER,
  IMAGE_PROXY_SIGNATURE_VERSION,
  IMAGE_PROXY_MIN_SIGNING_SECRET_BYTES,
  IMAGE_SOURCE_MAX_LENGTH,
  authorizeImageSourceQuery,
  canonicalizeImageSource,
  createImageSourceSignature,
  isImageProxySigningConfigured,
  verifyImageSourceSignature,
  withBlockImageSignatures,
  withCoverImageSignature,
};
