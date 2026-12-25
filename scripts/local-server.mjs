import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { isPublicAsset, publicRootFiles, publicDirectories } from "./lib/asset-fingerprint.mjs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnvFile } from "./lib/dotenv.mjs";
import { getVisualApiFixture, installVisualNotionFixture, VISUAL_IMAGE } from "./fixtures/visual-api-fixtures.mjs";

const require = createRequire(import.meta.url);
const rootDir = await realpath(fileURLToPath(new URL("../", import.meta.url)));

const visualFixtures = process.env.VISUAL_REGRESSION_STATIC_TEMPLATES === "1";
if (!visualFixtures) {
  await loadDotEnvFile(path.join(rootDir, ".env.local"));
  await loadDotEnvFile(path.join(rootDir, ".env"));
}

// Enable development-mode behavior (e.g. template hot-reload) before loading
// API handlers that inspect NODE_ENV at require time.
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "development";
}

if (visualFixtures) installVisualNotionFixture();

const parsedPort = Number.parseInt(process.env.PORT ?? "4173", 10);
const port = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 4173;
const host = process.env.HOST || "127.0.0.1";
const originHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
const baseOrigin = `http://${originHost}:${port}`;
const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "application/javascript; charset=utf-8"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "application/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".woff2", "font/woff2"],
  [".xml", "application/xml; charset=utf-8"],
]);
const apiHandlerSpecifiers = new Map([
  ["/api/cover", "../api/cover.js"],
  ["/api/image", "../api/image.js"],
  ["/api/notion", "../api/notion.js"],
  ["/api/post", "../api/post.js"],
  ["/api/post-data", "../api/post-data.js"],
  ["/api/posts-data", "../api/posts-data.js"],
  ["/api/robots", "../api/robots.js"],
  ["/api/rss", "../api/rss.js"],
  ["/api/sitemap", "../api/sitemap.js"],
]);
const apiHandlers = new Map();
if (process.env.LOCAL_SERVER_LIFECYCLE_PROBE === "1") {
  apiHandlerSpecifiers.set(
    "/api/__lifecycle-probe",
    "./fixtures/local-server-lifecycle-probe.cjs",
  );
}
const privateRootDirectories = new Set(["api", "dist", "node_modules", "output", "scripts", "server", "tmp"]);

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function getErrorStatusCode(error) {
  const statusCode = Number(error?.statusCode || error?.status);
  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600
    ? statusCode
    : 500;
}

function isMissingStaticFileError(error) {
  return error?.code === "ENOENT" || error?.code === "ENOTDIR" || error?.code === "EISDIR";
}

function readQuery(url) {
  const query = Object.create(null);
  url.searchParams.forEach((value, key) => {
    if (Object.prototype.hasOwnProperty.call(query, key)) {
      query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
      return;
    }

    query[key] = value;
  });
  return query;
}

function getApiHandler(pathname) {
  const specifier = apiHandlerSpecifiers.get(pathname);
  if (!specifier) return null;
  if (apiHandlers.has(pathname)) {
    return apiHandlers.get(pathname);
  }

  const handler = require(specifier);
  if (typeof handler !== "function") {
    throw createHttpError(500, `Invalid API handler for ${pathname}`);
  }

  apiHandlers.set(pathname, handler);
  return handler;
}

function createApiResponse(res) {
  let statusCode = 200;
  const headers = new Map();
  let didWriteHead = false;

  function setHeader(name, value) {
    const normalizedName = String(name).toLowerCase();
    headers.set(normalizedName, {
      name: String(name),
      value,
    });
  }

  function removeHeader(name) {
    headers.delete(String(name).toLowerCase());
  }

  function writeHead() {
    if (didWriteHead) return;
    headers.forEach((header) => res.setHeader(header.name, header.value));
    res.statusCode = statusCode;
    didWriteHead = true;
  }

  return {
    get headersSent() {
      return res.headersSent || didWriteHead;
    },
    get writableEnded() {
      return Boolean(res.writableEnded);
    },
    get finished() {
      return Boolean(res.finished);
    },
    setHeader,
    removeHeader,
    getHeader(name) {
      return headers.get(String(name).toLowerCase())?.value;
    },
    status(code) {
      statusCode = Number(code) || 200;
      return this;
    },
    json(payload) {
      if (!headers.has("content-type")) {
        setHeader("Content-Type", "application/json; charset=utf-8");
      }
      writeHead();
      res.end(JSON.stringify(payload));
      return payload;
    },
    send(payload) {
      writeHead();
      res.end(payload);
      return payload;
    },
    write(payload) {
      writeHead();
      return res.write(payload);
    },
    once(eventName, listener) {
      res.once(eventName, listener);
      return this;
    },
    removeListener(eventName, listener) {
      res.removeListener(eventName, listener);
      return this;
    },
    listenerCount(eventName) {
      return res.listenerCount(eventName);
    },
    destroy() {
      res.destroy();
    },
    end(payload = "") {
      writeHead();
      res.end(payload);
      return payload;
    },
  };
}

async function invokeApiHandler(handler, req, res, query = {}) {
  // Every public API in this project is read-only (the legacy generic proxy is
  // disabled). Never aggregate an unsupported request body before its method
  // guard can return 405; drain it in streaming mode so memory stays bounded.
  if (req.method !== "GET" && req.method !== "HEAD") {
    req.resume();
  }
  const handlerRequest = {
    method: req.method,
    headers: req.headers,
    socket: req.socket,
    query,
    body: undefined,
    url: req.url,
    once: req.once.bind(req),
    removeListener: req.removeListener.bind(req),
    get aborted() {
      return req.aborted;
    },
  };
  await handler(handlerRequest, createApiResponse(res));
}

function isAllowedStaticPath(relativePath, { allowPostTemplate = false } = {}) {
  const segments = String(relativePath || "")
    .split(path.sep)
    .filter(Boolean);
  if (segments.length === 0 || segments.some((segment) => segment.startsWith("."))) {
    return false;
  }
  const rootSegment = segments[0].toLowerCase();
  if (segments.length === 1) {
    if (allowPostTemplate && rootSegment === "post.html") return true;
    return publicRootFiles.includes(segments[0]);
  }
  return isPublicAsset(relativePath);
}

async function serveStatic(req, url, res, { allowPostTemplate = false } = {}) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    req.resume();
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method not allowed");
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw createHttpError(400, "Bad request");
  }
  if (pathname.includes("\0")) {
    throw createHttpError(400, "Bad request");
  }

  if (pathname === "/") pathname = "/index.html";
  const filePath = path.resolve(rootDir, `.${pathname}`);
  const relativePath = path.relative(rootDir, filePath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw createHttpError(403, "Forbidden");
  }
  if (!isAllowedStaticPath(relativePath, { allowPostTemplate })) {
    const segments = String(relativePath || "").split(path.sep).filter(Boolean);
    const rootSegment = (segments[0] || "").toLowerCase();
    const isPrivateTarget = segments.some((segment) => segment.startsWith("."))
      || privateRootDirectories.has(rootSegment)
      || (segments.length === 1 && !publicDirectories.has(rootSegment));
    throw createHttpError(isPrivateTarget ? 403 : 404, isPrivateTarget ? "Forbidden" : "Not found");
  }

  let data;
  try {
    if (await realpath(filePath) !== filePath) throw createHttpError(403, "Forbidden");
    data = await readFile(filePath);
  } catch (error) {
    if (isMissingStaticFileError(error)) {
      throw createHttpError(404, "Not found");
    }
    throw error;
  }
  res.writeHead(200, {
    "Content-Type": mimeTypes.get(path.extname(filePath).toLowerCase()) || "application/octet-stream",
    "Content-Length": data.byteLength,
  });
  res.end(req.method === "HEAD" ? undefined : data);
}

function isVisualStaticTemplateRoute(url) {
  return process.env.VISUAL_REGRESSION_STATIC_TEMPLATES === "1"
    && url.pathname.startsWith("/__visual/")
    && url.pathname.endsWith(".html");
}

function isVisualFixtureRequest(req) {
  if (process.env.VISUAL_REGRESSION_STATIC_TEMPLATES !== "1") return false;
  try {
    const referer = new URL(String(req.headers.referer || ""));
    return referer.protocol === "http:"
      && referer.host === String(req.headers.host || "")
      && referer.pathname.startsWith("/__visual/");
  } catch {
    return false;
  }
}

function serveVisualApiFixture(req, url, res) {
  if (!isVisualFixtureRequest(req)) return false;
  const payload = getVisualApiFixture(url);
  if (!payload) return false;
  const body = JSON.stringify(payload);
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(body);
  return true;
}

const server = createServer(async (req, res) => {
  try {
    const rawRequestUrl = typeof req.url === "string" && req.url ? req.url : "/";
    if (!rawRequestUrl.startsWith("/") || rawRequestUrl.startsWith("//") || rawRequestUrl.startsWith("/\\")) {
      throw createHttpError(400, "Invalid request URL");
    }
    let url;
    try {
      url = new URL(rawRequestUrl, baseOrigin);
    } catch {
      throw createHttpError(400, "Invalid request URL");
    }
    if (visualFixtures && url.pathname === "/api/image" && url.searchParams.get("src") === VISUAL_IMAGE) {
      const { verifyImageSourceSignature } = require("../server/image-source-policy");
      if (!verifyImageSourceSignature(VISUAL_IMAGE, url.searchParams.get("sig"), { scopes: ["block"] })) {
        throw createHttpError(403, "Invalid fixture image signature");
      }
      await serveStatic(req, new URL("/favicon.png", baseOrigin), res);
      return;
    }
    if (serveVisualApiFixture(req, url, res)) {
      return;
    }
    if (isVisualStaticTemplateRoute(url)) {
      await serveStatic(
        req,
        new URL(url.pathname.slice("/__visual".length), baseOrigin),
        res,
        { allowPostTemplate: true },
      );
      return;
    }

    const postMatch = url.pathname.match(/^\/posts\/([^/?#]+)\/?$/);
    if (postMatch) {
      let postId;
      try {
        postId = decodeURIComponent(postMatch[1]);
      } catch {
        throw createHttpError(400, "Invalid post URL encoding");
      }
      const routeQuery = readQuery(url);
      await invokeApiHandler(getApiHandler("/api/post"), req, res, {
        ...routeQuery,
        id: postId,
      });
      return;
    }

    if (url.pathname.toLowerCase() === "/post.html") {
      await invokeApiHandler(getApiHandler("/api/post"), req, res, readQuery(url));
      return;
    }

    const apiHandler = getApiHandler(url.pathname);
    if (apiHandler) {
      await invokeApiHandler(apiHandler, req, res, readQuery(url));
      return;
    }

    if (url.pathname === "/sitemap.xml" || url.pathname === "/rss.xml") {
      const handler = url.pathname === "/rss.xml" ? "/api/rss" : "/api/sitemap";
      await invokeApiHandler(getApiHandler(handler), req, res, readQuery(url));
      return;
    }

    if (url.pathname === "/robots.txt") {
      await invokeApiHandler(getApiHandler("/api/robots"), req, res, readQuery(url));
      return;
    }

    await serveStatic(req, url, res);
  } catch (error) {
    const statusCode = getErrorStatusCode(error);
    if (statusCode >= 500) {
      console.error("Local server request failed:", error);
    }

    if (res.headersSent || res.writableEnded || res.destroyed) {
      res.destroy?.();
      return;
    }

    try {
      res.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(
        statusCode === 404
          ? "Not found"
          : statusCode >= 500
            ? "Internal server error"
            : error?.message || "Request failed",
      );
    } catch {
      res.destroy?.();
    }
  }
});

server.listen(port, host, () => {
  const boundAddress = server.address();
  const boundPort = typeof boundAddress === "object" && boundAddress ? boundAddress.port : port;
  console.log(`Local server listening at http://${originHost}:${boundPort}`);
});
