import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { diffPng } from "./lib/pixel-diff.mjs";
import { runNamedCleanupTasks } from "./lib/cleanup-tasks.mjs";
import { isMain } from "./lib/is-main.mjs";
import { VISUAL_SCENARIOS } from "./lib/visual-scenarios.mjs";
import { VISUAL_BLOCK_FAILURE_ID, VISUAL_MISSING_ID, VISUAL_POST_ID } from "./fixtures/visual-api-fixtures.mjs";

const rootDir = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const host = "127.0.0.1";
const baselineDir = path.join(rootDir, "scripts/visual-baselines");
let outputDir;
const mobileUserAgent = [
  "Mozilla/5.0 (Linux; Android 13; Pixel 7)",
  "AppleWebKit/537.36 (KHTML, like Gecko)",
  "Chrome/125.0.0.0 Mobile Safari/537.36",
].join(" ");
const siteConfig = JSON.parse(fs.readFileSync(path.join(rootDir, "site.config.json"), "utf8"));
const siteName = typeof siteConfig.siteName === "string" && siteConfig.siteName.trim()
  ? siteConfig.siteName.trim()
  : "Share Everything";
const SEMANTIC_READY_TIMEOUT_MS = 12_000;
const SEMANTIC_READY_POLL_MS = 100;
const FINITE_MOTION_TIMEOUT_MS = 4_000;
const BROWSER_READY_TIMEOUT_MS = 30_000;

const scenarios = [
  {
    name: VISUAL_SCENARIOS.mobileHome,
    path: "/",
    readiness: "home",
    viewport: { width: 390, height: 844, mobile: true },
    check: checkMobileHome,
    afterCaptureCheck: checkLongBrandNames,
  },
  {
    name: VISUAL_SCENARIOS.mobileBlog,
    path: "/__visual/blog.html",
    readiness: "blog",
    viewport: { width: 390, height: 844, mobile: true },
    check: checkMobileBlog,
  },
  {
    name: VISUAL_SCENARIOS.mobilePostContent,
    path: `/__visual/post.html?id=${VISUAL_POST_ID}`,
    readiness: "post-content",
    viewport: { width: 390, height: 844, mobile: true },
    check: checkMobilePostContent,
    async afterCaptureCheck(client) {
      await checkMobileBookmarkFocus(client);
      await checkLongInlineMath(client);
    },
  },
  {
    name: VISUAL_SCENARIOS.mobilePostEmpty,
    path: "/__visual/post.html",
    readiness: "post-empty",
    viewport: { width: 390, height: 844, mobile: true },
    check: checkMobilePostEmpty,
  },
  {
    name: VISUAL_SCENARIOS.desktopHome,
    path: "/",
    readiness: "home",
    viewport: { width: 1280, height: 720, mobile: false },
    check: checkDesktopHome,
    afterCaptureCheck: checkNarrowDesktopHomeReflow,
  },
  {
    name: VISUAL_SCENARIOS.desktopBlogContent,
    path: "/__visual/blog.html",
    readiness: "blog",
    viewport: { width: 1280, height: 720, mobile: false },
    check: checkDesktopBlogContent,
    afterCaptureCheck: checkNarrowDesktopBlogReflow,
  },
  {
    name: VISUAL_SCENARIOS.desktopPostContent,
    path: `/__visual/post.html?id=${VISUAL_POST_ID}`,
    readiness: "post-content",
    viewport: { width: 1280, height: 720, mobile: false },
    check: checkDesktopPostContent,
    afterCaptureCheck: checkPostFragmentMotion,
  },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeTemporaryDirectory(directory, { attempts = 80, retryDelayMs = 250 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      const isTransientWindowsLock = ["EBUSY", "ENOTEMPTY", "EPERM"].includes(error?.code);
      if (!isTransientWindowsLock || attempt === attempts) throw error;
      await sleep(retryDelayMs);
    }
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function httpRequest(url, { method = "GET", timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, timeout: timeoutMs }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          statusCode: response.statusCode || 0,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });

    request.on("timeout", () => {
      request.destroy(new Error(`Timed out requesting ${url}`));
    });
    request.on("error", reject);
    request.end();
  });
}

async function waitForHttpOk(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;

  while (Date.now() < deadline) {
    try {
      const response = await httpRequest(url, { timeoutMs: 1000 });
      if (response.statusCode >= 200 && response.statusCode < 500) return response;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }

  throw lastError || new Error(`Timed out waiting for ${url}`);
}

function findBrowserExecutable() {
  const candidates = [
    process.env.BROWSER_PATH,
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
  ];

  if (process.platform === "win32") {
    const programFiles = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA,
    ].filter(Boolean);

    for (const baseDir of programFiles) {
      candidates.push(
        path.join(baseDir, "Microsoft/Edge/Application/msedge.exe"),
        path.join(baseDir, "Google/Chrome/Application/chrome.exe"),
      );
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge",
    );
  }

  const executable = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (!executable) {
    throw new Error(
      "No Chrome/Edge executable found. Set BROWSER_PATH, CHROME_PATH, or EDGE_PATH before running visual regression.",
    );
  }

  return executable;
}

function startLocalServer(port, token = "visual-blog-first-fork-token-for-regression") {
  const child = spawn(process.execPath, ["scripts/local-server.mjs"], {
    cwd: rootDir,
    env: {
      ...process.env,
      HOST: host,
      PORT: String(port),
      VISUAL_REGRESSION_STATIC_TEMPLATES: "1",
      VISUAL_NOTION_TOKEN: token,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  child.once("exit", (code, signal) => {
    if (code || signal) {
      output += `\nlocal server exited early: code=${code} signal=${signal}`;
    }
  });

  return {
    child,
    getOutput: () => output.trim(),
    stop: () => stopProcess(child),
  };
}

function buildBrowserBaseArgs({ profileDir, viewport, mobile = false } = {}) {
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--disable-gpu-compositing",
    "--disable-accelerated-2d-canvas",
    "--disable-accelerated-video-decode",
    "--disable-background-networking",
    "--disable-background-mode",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-extensions",
    "--disable-dev-shm-usage",
    "--disable-sync",
    "--disable-features=CalculateNativeWinOcclusion,VizDisplayCompositor",
    "--disable-gpu-sandbox",
    "--disable-software-rasterizer",
    "--disable-breakpad",
    "--disable-crash-reporter",
    "--metrics-recording-only",
    "--mute-audio",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-allow-origins=*",
  ];

  if (profileDir) {
    args.push(`--user-data-dir=${profileDir}`);
  }

  if (viewport) {
    args.push(`--window-size=${viewport.width},${viewport.height}`);
  }

  if (mobile) {
    args.push("--touch-events=enabled", `--user-agent=${mobileUserAgent}`);
  }

  return args;
}

async function startBrowser(debugPort) {
  const executable = findBrowserExecutable();
  const profileDir = path.join(os.tmpdir(), `share-everything-visual-profile-${debugPort}`);
  let child = null;
  let output = "";
  try {
    await removeTemporaryDirectory(profileDir);
    fs.mkdirSync(profileDir, { recursive: true });

    child = spawn(executable, [
      ...buildBrowserBaseArgs({ profileDir }),
      `--remote-debugging-address=${host}`,
      `--remote-debugging-port=${debugPort}`,
      "about:blank",
    ], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });

    const earlyBrowserFailure = new Promise((_, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        reject(new Error(`Browser exited before CDP became ready: code=${code} signal=${signal}`));
      });
    });
    const versionResponse = await Promise.race([
      waitForHttpOk(`http://${host}:${debugPort}/json/version`, BROWSER_READY_TIMEOUT_MS),
      earlyBrowserFailure,
    ]);
    const browserWebSocketUrl = JSON.parse(versionResponse.body).webSocketDebuggerUrl;
    if (!browserWebSocketUrl) {
      throw new Error("Chrome DevTools version response did not include a browser WebSocket URL");
    }

    let stopPromise = null;
    return {
      child,
      getOutput: () => output.trim(),
      stop: () => {
        stopPromise ||= (async () => {
          if (child.exitCode === null) {
            const client = createDevToolsClient(browserWebSocketUrl);
            try {
              await client.connect();
              await client.command("Browser.close", {}, 2_000).catch(() => {});
            } catch {
              // The process fallback below still provides bounded cleanup when the
              // DevTools socket has already closed or browser startup was partial.
            } finally {
              client.close();
            }
          }
          await cleanupBrowserResources(child, profileDir);
        })();
        return stopPromise;
      },
    };
  } catch (startupError) {
    try {
      await cleanupBrowserResources(child, profileDir);
    } catch (cleanupError) {
      throw new AggregateError(
        [startupError, cleanupError],
        `Browser startup failed and cleanup was incomplete: ${startupError.message}`,
        { cause: cleanupError },
      );
    }
    throw startupError;
  }
}

async function runCommandLineScreenshot({ executable, url, outputPath, viewport }) {
  const profileDir = path.join(os.tmpdir(), `share-everything-visual-cli-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  let child = null;
  let output = "";
  let operationError = null;
  let cleanupError = null;
  let screenshotBytes = null;
  try {
    try {
      await removeTemporaryDirectory(profileDir);
      fs.mkdirSync(profileDir, { recursive: true });

      child = spawn(executable, [
        ...buildBrowserBaseArgs({
          profileDir,
          viewport,
          mobile: viewport.mobile,
        }),
        "--run-all-compositor-stages-before-draw",
        "--virtual-time-budget=2500",
        `--screenshot=${outputPath}`,
        url,
      ], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });

      const exitCode = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // The shared finally cleanup below still performs bounded teardown.
          }
          reject(new Error(`Timed out capturing screenshot for ${url}`));
        }, 20_000);

        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

      if (exitCode !== 0) {
        throw new Error(`Browser screenshot command failed for ${url} with code ${exitCode}\n${output}`);
      }

      const stats = fs.statSync(outputPath);
      assert.ok(stats.size > 10_000, `${path.basename(outputPath)} screenshot should not be blank`);
      screenshotBytes = stats.size;
    } catch (error) {
      operationError = error;
    }
  } finally {
    try {
      await cleanupBrowserResources(child, profileDir);
    } catch (error) {
      cleanupError = error;
    }
  }

  if (operationError && cleanupError) {
    throw new AggregateError(
      [operationError, cleanupError],
      `Screenshot capture failed and cleanup was incomplete: ${operationError.message}`,
      { cause: cleanupError },
    );
  }
  if (operationError) throw operationError;
  if (cleanupError) throw cleanupError;
  return screenshotBytes;
}

async function runCommandLineFallback({ appOrigin }) {
  const executable = findBrowserExecutable();
  const results = [];

  for (const scenario of scenarios) {
    const outputPath = path.join(outputDir, `${scenario.name}.png`);
    const screenshotBytes = await runCommandLineScreenshot({
      executable,
      url: `${appOrigin}${scenario.path}`,
      outputPath,
      viewport: scenario.viewport,
    });
    results.push({
      name: scenario.name,
      screenshotBytes,
      mode: "command-line-screenshot",
    });
  }

  return results;
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process is already gone or cannot receive another signal.
      }
      finish();
    }, 2000);

    child.once("exit", finish);
    child.once("error", finish);
    try {
      child.kill();
    } catch {
      finish();
    }
  });
}

function runBoundedCleanupCommand(executable, args, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    let cleanupProcess;
    try {
      cleanupProcess = spawn(executable, args, {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (succeeded) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(succeeded);
    };
    const timer = setTimeout(() => {
      try {
        cleanupProcess.kill("SIGKILL");
      } catch {
        // The bounded cleanup command has already exited.
      }
      finish(false);
    }, timeoutMs);

    cleanupProcess.once("error", () => finish(false));
    cleanupProcess.once("exit", (code) => finish(code === 0));
  });
}

async function stopWindowsBrowserProcesses(child, profileDir) {
  if (process.platform !== "win32") return;

  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  if (child?.pid) {
    await runBoundedCleanupCommand(
      path.join(systemRoot, "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
    );
  }

  const escapedProfileDir = profileDir.replaceAll("'", "''");
  const cleanupScript = [
    `$browserProfileDir = '${escapedProfileDir}'`,
    "$browserNames = @('chrome.exe', 'msedge.exe', 'chromium.exe', 'chromium-browser.exe')",
    "Get-CimInstance Win32_Process | Where-Object { $browserNames -contains $_.Name -and $_.CommandLine -and $_.CommandLine.IndexOf($browserProfileDir, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  ].join("\n");
  const encodedCleanupScript = Buffer.from(cleanupScript, "utf16le").toString("base64");
  await runBoundedCleanupCommand(
    path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCleanupScript],
  );
}

async function cleanupBrowserResources(child, profileDir) {
  const cleanupErrors = [];
  try {
    await stopWindowsBrowserProcesses(child, profileDir);
    await stopProcess(child);
    await stopWindowsBrowserProcesses(null, profileDir);
  } catch (error) {
    cleanupErrors.push(error);
  }

  try {
    await removeTemporaryDirectory(profileDir);
  } catch (error) {
    cleanupErrors.push(error);
  }

  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, `Failed to clean browser resources for ${profileDir}`);
  }
}

function markVisualRegressionFailure(error) {
  if (error && typeof error === "object") {
    error.visualRegressionFailure = true;
  }
  return error;
}

function isVisualRegressionFailure(error) {
  return Boolean(
    error?.visualRegressionFailure
    || error?.name === "AssertionError"
    || error?.code === "ERR_ASSERTION",
  );
}

function isStrictVisualMode(env = process.env) {
  return env.VISUAL_STRICT === "1";
}

function shouldSkipVisualDiff(env = process.env) {
  return env.VISUAL_SKIP_DIFF === "1";
}

function getBaselinePath(directory, name, required) {
  const file = path.join(directory, `${name}.png`);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  const message = `Missing visual baseline: ${file}. Run npm run visual:approve only after reviewing the captured screenshots.`;
  if (required) throw markVisualRegressionFailure(new Error(message));
  console.warn(message);
  return null;
}

function compareWithBaseline(name, bytes) {
  if (shouldSkipVisualDiff()) return null;
  const baselinePath = getBaselinePath(baselineDir, name, isStrictVisualMode());
  if (!baselinePath) return null;

  const baselineBytes = fs.readFileSync(baselinePath);
  const diff = diffPng(bytes, baselineBytes, { threshold: 0.05 });
  const diffPath = path.join(outputDir, `${name}.diff.png`);
  fs.writeFileSync(diffPath, diff.diffBuffer);
  const maxDiffRatio = isStrictVisualMode() ? 0.005 : 0.01;
  if (diff.diffRatio > maxDiffRatio) {
    throw markVisualRegressionFailure(new Error(
      `${name} pixel diff ratio ${diff.diffRatio.toFixed(4)} exceeded ${maxDiffRatio}. ` +
      `Diff image: ${diffPath}`,
    ));
  }

  return diff;
}

class DevToolsWebSocket {
  constructor(webSocketUrl) {
    const parsedUrl = new URL(webSocketUrl);
    this.host = parsedUrl.hostname;
    this.port = Number(parsedUrl.port);
    this.path = `${parsedUrl.pathname}${parsedUrl.search}`;
    this.nextId = 1;
    this.buffer = Buffer.alloc(0);
    this.fragmentChunks = null;
    this.fragmentOpcode = 0;
    this.pending = new Map();
    this.eventWaiters = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString("base64");
      const socket = net.connect(this.port, this.host);
      let handshakeBuffer = Buffer.alloc(0);
      let connected = false;

      socket.on("connect", () => {
        socket.write([
          `GET ${this.path} HTTP/1.1`,
          `Host: ${this.host}:${this.port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"));
      });

      socket.on("data", (chunk) => {
        if (!connected) {
          handshakeBuffer = Buffer.concat([handshakeBuffer, chunk]);
          const headerEnd = handshakeBuffer.indexOf("\r\n\r\n");
          if (headerEnd < 0) return;

          const headerText = handshakeBuffer.slice(0, headerEnd).toString("utf8");
          if (!/^HTTP\/1\.1 101\b/.test(headerText)) {
            reject(new Error(`DevTools websocket handshake failed: ${headerText.split("\r\n")[0]}`));
            socket.destroy();
            return;
          }

          connected = true;
          this.socket = socket;
          this.buffer = handshakeBuffer.slice(headerEnd + 4);
          this.parseFrames();
          resolve();
          return;
        }

        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.parseFrames();
      });

      socket.on("error", reject);
      socket.on("close", () => {
        const closedError = new Error("DevTools websocket closed");
        if (!connected) {
          reject(closedError);
        }
        this.fragmentChunks = null;
        this.fragmentOpcode = 0;
        this.pending.forEach(({ reject: rejectPending, timer }) => {
          clearTimeout(timer);
          rejectPending(closedError);
        });
        this.pending.clear();
        this.eventWaiters.forEach((waiters) => {
          waiters.forEach(({ reject: rejectWaiter, timer }) => {
            clearTimeout(timer);
            rejectWaiter(closedError);
          });
        });
        this.eventWaiters.clear();
      });
    });
  }

  parseFrames() {
    while (this.buffer.length >= 2) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let length = secondByte & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (this.buffer.length < offset + 2) return;
        length = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (this.buffer.length < offset + 8) return;
        const bigLength = this.buffer.readBigUInt64BE(offset);
        if (bigLength > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error("DevTools websocket frame is too large");
        }
        length = Number(bigLength);
        offset += 8;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + length) return;

      let payload = this.buffer.slice(offset, offset + length);
      if (masked) {
        const mask = this.buffer.slice(maskOffset, maskOffset + 4);
        payload = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
      }
      this.buffer = this.buffer.slice(offset + length);

      if (opcode === 8) {
        this.socket.end();
      } else if (opcode === 9) {
        this.sendFrame(payload, 10);
      } else if (opcode === 10) {
        continue;
      } else if (opcode === 1) {
        if (fin) {
          this.fragmentChunks = null;
          this.fragmentOpcode = 0;
          this.handleMessage(payload.toString("utf8"));
        } else {
          this.fragmentOpcode = 1;
          this.fragmentChunks = [payload];
        }
      } else if (opcode === 0 && this.fragmentChunks) {
        this.fragmentChunks.push(payload);
        if (fin) {
          const messagePayload = Buffer.concat(this.fragmentChunks);
          const messageOpcode = this.fragmentOpcode;
          this.fragmentChunks = null;
          this.fragmentOpcode = 0;
          if (messageOpcode === 1) {
            this.handleMessage(messagePayload.toString("utf8"));
          }
        }
      }
    }
  }

  handleMessage(text) {
    let message;
    try {
      message = JSON.parse(text);
      if (!message || typeof message !== "object") throw new Error("Expected a CDP message object");
    } catch (error) {
      // Reject pending operations via the close handler, not an uncaught socket exception.
      this.socket.destroy(new Error("Invalid DevTools response", { cause: error }));
      return;
    }
    if (message.id && this.pending.has(message.id)) {
      const { resolve, reject, timer } = this.pending.get(message.id);
      clearTimeout(timer);
      this.pending.delete(message.id);
      if (message.error) {
        reject(new Error(`${message.error.message}: ${message.error.data || ""}`.trim()));
        return;
      }
      resolve(message.result || {});
      return;
    }

    if (message.method && this.eventWaiters.has(message.method)) {
      const waiters = this.eventWaiters.get(message.method);
      this.eventWaiters.delete(message.method);
      waiters.forEach(({ resolve, timer }) => {
        clearTimeout(timer);
        resolve(message.params || {});
      });
    }
  }

  sendFrame(payload, opcode = 1) {
    const mask = crypto.randomBytes(4);
    const length = payload.length;
    let header;

    if (length < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | length;
    } else if (length < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(length, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }

    header[0] = 0x80 | opcode;
    const maskedPayload = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
    this.socket.write(Buffer.concat([header, mask, maskedPayload]));
  }

  command(method, params = {}, timeoutMs = 10_000) {
    const id = this.nextId;
    this.nextId += 1;

    const payload = Buffer.from(JSON.stringify({ id, method, params }), "utf8");
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for CDP command ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });

    this.sendFrame(payload);
    return promise;
  }

  waitForEvent(method, timeoutMs = 10_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiters = this.eventWaiters.get(method) || [];
        this.eventWaiters.set(method, waiters.filter((waiter) => waiter.resolve !== resolve));
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const waiters = this.eventWaiters.get(method) || [];
      waiters.push({ resolve, reject, timer });
      this.eventWaiters.set(method, waiters);
    });
  }

  close() {
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
    }
  }
}

function createDevToolsClient(webSocketUrl) {
  // Use the small built-in CDP WebSocket client for deterministic CI behavior.
  // Node's native WebSocket has changed subtly across 22.x/24.x, which can
  // make strict visual checks pass on one matrix entry and fail on another.
  return new DevToolsWebSocket(webSocketUrl);
}

async function createPage(debugPort) {
  const response = await httpRequest(`http://${host}:${debugPort}/json/new?about:blank`, {
    method: "PUT",
  });
  assert.equal(response.statusCode, 200, "Chrome should create a DevTools page target");
  const target = JSON.parse(response.body);
  const client = createDevToolsClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.command("Page.enable");
  await client.command("Runtime.enable");
  return client;
}

function createScenarioSeed(name) {
  let seed = 0x811c9dc5;
  for (const character of String(name || "visual")) {
    seed ^= character.codePointAt(0);
    seed = Math.imul(seed, 0x01000193);
  }
  return seed >>> 0;
}

async function installDeterministicVisualRuntime(client, scenarioName) {
  const seed = createScenarioSeed(scenarioName);
  await client.command("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      let state = ${seed};
      Math.random = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
      };
    })();`,
  });
}

async function configureViewport(client, viewport) {
  await client.command("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: viewport.mobile,
    screenWidth: viewport.width,
    screenHeight: viewport.height,
  });

  if (viewport.mobile) {
    await client.command("Emulation.setUserAgentOverride", {
      userAgent: mobileUserAgent,
      platform: "Android",
    });
    await client.command("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 1,
    });
    await client.command("Emulation.setEmitTouchEventsForMouse", {
      enabled: true,
      configuration: "mobile",
    }).catch(() => {});
    await client.command("Emulation.setEmulatedMedia", {
      media: "screen",
      features: [
        { name: "hover", value: "none" },
        { name: "any-hover", value: "none" },
        { name: "pointer", value: "coarse" },
        { name: "any-pointer", value: "coarse" },
      ],
    }).catch(() => {});
  }
}

async function configureNarrowDesktopViewport(client, viewport) {
  // Headless Linux can legitimately expose `pointer: none` because it has no
  // physical input device, while a real desktop can legitimately expose touch
  // points. Keep this browser contract responsible for desktop device metrics,
  // UA shape, and geometry; the deterministic SiteUtils smoke harness separately
  // covers fine-pointer classification semantics.
  await configureViewport(client, viewport);
}

async function navigate(client, url) {
  const loadEvent = client.waitForEvent("Page.loadEventFired", 15_000);
  await client.command("Page.navigate", { url });
  await loadEvent;
}

async function evaluate(client, expression) {
  const result = await client.command("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });

  if (result.exceptionDetails) {
    const exceptionDescription =
      result.exceptionDetails.exception?.description
      || result.exceptionDetails.exception?.value
      || result.exceptionDetails.text
      || "Browser evaluation failed";
    throw new Error(exceptionDescription);
  }

  return result.result?.value;
}

function buildReadinessExpression(readiness) {
  if (readiness === "home") {
    return `(() => {
      const title = document.querySelector(".hero-title");
      const search = document.querySelector(".hero-search");
      const actions = document.querySelector("main a[aria-label]");
      const ready = document.body?.dataset.page === "index"
        && Boolean(title?.textContent.trim())
        && Boolean(search)
        && Boolean(actions);
      return {
        ready,
        page: document.body?.dataset.page || "",
        title: title?.textContent.trim() || "",
        hasSearch: Boolean(search),
        hasActions: Boolean(actions),
      };
    })()`;
  }

  if (readiness === "blog") {
    return `(() => {
      const grid = document.getElementById("blogGrid");
      const cards = [...(grid?.querySelectorAll(".blog-card") || [])];
      const busy = grid?.getAttribute("aria-busy") || "missing";
      const settledCardCount = cards.slice(0, 3).filter((card) => {
        const style = getComputedStyle(card);
        const hasActiveMotion = card.getAnimations().some((animation) => (
          animation.playState !== "finished" && animation.playState !== "idle"
        ));
        return card.classList.contains("visible")
          && Number.parseFloat(style.opacity) >= 0.999
          && !hasActiveMotion;
      }).length;
      const ready = document.body?.dataset.page === "blog"
        && busy === "false"
        && cards.length >= 3
        && settledCardCount === 3
        && cards.slice(0, 3).every((card) => Boolean(card.querySelector(".blog-card-title")?.textContent.trim()));
      return {
        ready,
        page: document.body?.dataset.page || "",
        busy,
        cardCount: cards.length,
        settledCardCount,
      };
    })()`;
  }

  if (readiness === "post-content") {
    return `(() => {
      const article = document.getElementById("postArticle");
      const title = article?.querySelector(".post-title");
      const content = article?.querySelector(".post-content");
      const skeleton = document.getElementById("postSkeleton");
      const empty = document.getElementById("postEmpty");
      const skeletonDisplay = skeleton ? getComputedStyle(skeleton).display : "missing";
      const emptyDisplay = empty ? getComputedStyle(empty).display : "missing";
      const blockCount = content?.children.length || 0;
      const ready = document.body?.dataset.page === "post"
        && title?.textContent.trim() === "从第一原则改善加载体验"
        && blockCount >= 8
        && Boolean(content?.querySelector(".post-callout"))
        && Boolean(content?.querySelector("pre code"))
        && skeletonDisplay === "none"
        && emptyDisplay === "none";
      return {
        ready,
        page: document.body?.dataset.page || "",
        title: title?.textContent.trim() || "",
        blockCount,
        skeletonDisplay,
        emptyDisplay,
      };
    })()`;
  }

  if (readiness === "post-empty") {
    return `(() => {
      const article = document.getElementById("postArticle");
      const skeleton = document.getElementById("postSkeleton");
      const empty = document.getElementById("postEmpty");
      const skeletonDisplay = skeleton ? getComputedStyle(skeleton).display : "missing";
      const emptyDisplay = empty ? getComputedStyle(empty).display : "missing";
      const ready = document.body?.dataset.page === "post"
        && Boolean(article)
        && skeletonDisplay === "none"
        && emptyDisplay !== "none"
        && emptyDisplay !== "missing";
      return {
        ready,
        page: document.body?.dataset.page || "",
        hasArticle: Boolean(article),
        skeletonDisplay,
        emptyDisplay,
      };
    })()`;
  }

  throw new Error(`Unknown visual readiness contract: ${readiness}`);
}

async function waitForSemanticReadiness(client, readiness, timeoutMs = SEMANTIC_READY_TIMEOUT_MS) {
  const expression = buildReadinessExpression(readiness);
  const deadline = Date.now() + timeoutMs;
  let lastState = null;

  while (Date.now() < deadline) {
    lastState = await evaluate(client, expression);
    if (lastState?.ready) return lastState;
    await sleep(SEMANTIC_READY_POLL_MS);
  }

  throw new Error(
    `Timed out waiting for visual readiness '${readiness}' after ${timeoutMs}ms: ${JSON.stringify(lastState)}`,
  );
}

async function waitForFiniteCssMotion(client) {
  return evaluate(client, `(async () => {
    const finiteAnimations = document.getAnimations({ subtree: true }).filter((animation) => {
      const isCssAnimation = typeof CSSAnimation === "undefined"
        ? typeof animation.animationName === "string"
        : animation instanceof CSSAnimation;
      const isCssTransition = typeof CSSTransition === "undefined"
        ? typeof animation.transitionProperty === "string"
        : animation instanceof CSSTransition;
      const iterations = animation.effect?.getTiming?.().iterations;
      return (isCssAnimation || isCssTransition)
        && iterations !== Infinity
        && animation.playState !== "finished"
        && animation.playState !== "idle";
    });
    if (finiteAnimations.length === 0) {
      return { count: 0, timedOut: false };
    }

    let timeoutId = null;
    const result = await Promise.race([
      Promise.allSettled(finiteAnimations.map((animation) => animation.finished))
        .then(() => ({ timedOut: false })),
      new Promise((resolve) => {
        timeoutId = setTimeout(() => resolve({ timedOut: true }), ${FINITE_MOTION_TIMEOUT_MS});
      }),
    ]);
    if (timeoutId !== null) clearTimeout(timeoutId);
    return { count: finiteAnimations.length, timedOut: result.timedOut };
  })()`);
}

async function stabilizeInfiniteCssMotion(client) {
  const state = await evaluate(client, `(() => {
    const failures = [];
    const animations = document.getAnimations({ subtree: true }).filter((animation) => (
      animation.effect?.getTiming?.().iterations === Infinity
      && animation.playState !== "idle"
    ));

    animations.forEach((animation) => {
      try {
        animation.pause();
        animation.currentTime = 0;
      } catch (error) {
        failures.push(error?.message || String(error));
      }
    });
    // Resolve styles after assigning a common timeline position so screenshot
    // capture cannot race a pending animation update.
    document.documentElement.getBoundingClientRect();
    return { count: animations.length, failures };
  })()`);

  assert.deepEqual(
    state?.failures || [],
    [],
    "infinite CSS animations should stabilize at one deterministic screenshot phase",
  );
  return state;
}

async function captureScreenshot(client, name) {
  const result = await client.command("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  }, 20_000);
  const bytes = Buffer.from(result.data, "base64");
  assert.ok(bytes.length > 10_000, `${name} screenshot should not be blank`);
  fs.writeFileSync(path.join(outputDir, `${name}.png`), bytes);
  compareWithBaseline(name, bytes);
  return bytes.length;
}

function assertRectInsideViewport(rect, viewport, label) {
  assert.ok(rect.left >= -1, `${label} should not overflow left`);
  assert.ok(rect.right <= viewport.width + 1, `${label} should not overflow right`);
  assert.ok(rect.width > 0, `${label} should be visible`);
  assert.ok(rect.height > 0, `${label} should have height`);
}

function assertNarrowDesktopContext(metrics, viewport, label) {
  assert.equal(metrics.narrowViewport, true, `${label} should match its narrow geometry breakpoint`);
  assert.equal(metrics.viewportWidth, viewport.width, `${label} should retain the requested desktop CSS viewport width`);
  assert.equal(metrics.screenWidth, viewport.width, `${label} should retain the requested desktop screen width`);
  assert.doesNotMatch(metrics.userAgent, /\b(?:Android|Mobile)\b/i, `${label} should keep a desktop user agent`);
  if (typeof metrics.userAgentDataMobile === "boolean") {
    assert.equal(metrics.userAgentDataMobile, false, `${label} should keep a desktop UA client hint`);
  }
}

async function checkHomeLayout(client, viewport) {
  const metrics = await evaluate(client, `(() => {
    const title = document.querySelector("h1");
    const search = document.querySelector('form[role="search"], #heroSearchForm');
    const input = search.querySelector('input[type="search"]');
    const titleBox = title.getBoundingClientRect(), searchBox = search.getBoundingClientRect();
    const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const links = [...document.querySelectorAll("main a[href]")].filter(link => link.getClientRects().length);
    return {
      title: title.textContent.trim(), rect: title.getBoundingClientRect().toJSON(),
      labeledSearch: !input.placeholder && !!input.getAttribute("aria-label")?.trim(),
      fits: title.scrollWidth <= title.clientWidth + 1,
      clear: !overlap(titleBox, searchBox) && links.every(link => {
        const box = link.getBoundingClientRect();
        return !overlap(titleBox, box) && !overlap(searchBox, box);
      }), width: document.documentElement.scrollWidth
    };
  })()`);
  assertRectInsideViewport(metrics.rect, viewport, "home title");
  assert.ok(metrics.labeledSearch, "keep an accessible search name without placeholder text");
  assert.ok(metrics.fits && metrics.width <= viewport.width + 1, "title and document should fit the viewport");
  assert.ok(metrics.clear, "title, search and navigation must not obscure one another");
  return metrics.title;
}

async function checkMobileHome(client, viewport) {
  assert.equal(await checkHomeLayout(client, viewport), siteName);
  const controls = await evaluate(client, `(() => {
    const links = [...document.querySelectorAll(".hero-cta-group a")];
    const surface = getComputedStyle(links[0]).backgroundColor;
    return {
      textButtons: !document.querySelector(".hero-section > svg") && links.every(link => {
        const label = link.querySelector(".btn-tooltip");
        const style = getComputedStyle(link);
        return style.backgroundColor === surface && surface !== "rgba(0, 0, 0, 0)" && style.backgroundImage === "none"
          && label.getClientRects().length > 0 && getComputedStyle(label).visibility === "visible"
          && getComputedStyle(label).opacity === "1" && label.textContent.trim() === link.getAttribute("aria-label")
          && !link.querySelector("svg").getClientRects().length;
      }),
      touch: links.length === 3 && links.every(link => {
        const box = link.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        return [-21, 0, 21].every(dx => [-21, 0, 21].every(dy =>
          link.contains(document.elementFromPoint(x + dx, y + dy))));
      }),
      inputSize: parseFloat(getComputedStyle(document.querySelector("#heroSearch")).fontSize),
    };
  })()`);
  assert.ok(controls.textButtons, "mobile shortcuts should be matching buttons with always-visible names");
  assert.ok(controls.touch && controls.inputSize >= 16, "keep touch targets and avoid iOS focus zoom");
  const touchPress = await evaluate(client, `(() => {
    const btn = document.getElementById("ctaHome");
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, pointerType: "touch", pointerId: 1, clientX: 50, clientY: 50 }));
    const pressed = btn.dataset.touchPressed === "true";
    btn.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, isPrimary: true, pointerType: "touch", pointerId: 1, clientX: 50, clientY: 75 }));
    const clearedOnScroll = !btn.dataset.touchPressed;
    return { pressed, clearedOnScroll };
  })()`);
  const reduced = await evaluate(client, 'matchMedia("(prefers-reduced-motion: reduce)").matches');
  if (!reduced) {
    assert.deepEqual(touchPress, { pressed: true, clearedOnScroll: true }, "touch press feedback must activate on touchstart and cancel on scroll");
  }
}

async function checkLongBrandNames(client) {
  for (const name of ["独立开发者的工程实践与开源维护笔记".repeat(3), "OpenSourceEngineeringJournal".repeat(2)]) {
    await evaluate(client, `document.querySelector("h1").textContent = ${JSON.stringify(name)}`);
    assert.equal(await checkHomeLayout(client, { width: 390 }), name);
    const wraps = await evaluate(client, `(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("h1"));
      return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1;
    })()`);
    assert.ok(wraps, "long brand should wrap across visible lines");
  }
}

async function checkPrimaryTargets(client, selector) {
  const samples = await evaluate(client, `(() => {
    const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
    const neighbors = [...document.querySelectorAll('a[href],button:not(:disabled),input:not(:disabled),select,textarea,[role="button"]')].filter(visible);
    return [...document.querySelectorAll(${JSON.stringify(selector)})].filter(visible).map(target => {
      target.scrollIntoView({ block: "center", behavior: "instant" });
      const box = target.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const hit = (dx, dy) => target.contains(document.elementFromPoint(x + dx, y + dy));
      // Includes any transparent hit padding contributed by pseudo-elements.
      const hasArea = [-11.99, 0, 11.99].every(dx => [-11.99, 0, 11.99].every(dy => hit(dx, dy)));
      const spaced = neighbors.every(other => {
        if (other === target) return true;
        const r = other.getBoundingClientRect();
        if (r.width < 24 || r.height < 24) {
          return Math.hypot(x - r.left - r.width / 2, y - r.top - r.height / 2) >= 24;
        }
        return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)) >= 12;
      });
      return { label: target.id || target.getAttribute("aria-label") || target.textContent.trim(), pass: hasArea || (hit(0, 0) && spaced) };
    });
  })()`);
  assert.ok(samples.length, "expected visible primary controls");
  assert.deepEqual(samples.filter(sample => !sample.pass).map(sample => sample.label), [], "pointer target size or spacing");
  return samples.length;
}

async function checkBookmarkInput(client) {
  const hit = await evaluate(client, `(() => {
    const button = document.querySelector("button[data-bookmark-id]");
    button.scrollIntoView({ block: "center", behavior: "instant" });
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return { x, y, before: button.getAttribute("aria-pressed") };
  })()`);
  await client.command("Emulation.setEmitTouchEventsForMouse", { enabled: false });
  await client.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: hit.x, y: hit.y }] });
  await client.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const button = 'document.querySelector("button[data-bookmark-id]")';
  await waitForBrowserState(client, button + '.getAttribute("aria-pressed") !== ' + JSON.stringify(hit.before));
  await evaluate(client, button + ".focus()");
  for (const type of ["keyDown", "keyUp"]) {
    await client.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
      ...(type === "keyDown" ? { text: "\r" } : {}) });
  }
  await waitForBrowserState(client, button + '.getAttribute("aria-pressed") === ' + JSON.stringify(hit.before));
}

async function checkMobileBlog(client, viewport) {
  const metrics = await evaluate(client, `(() => {
    const card = document.querySelector(".blog-card");
    if (!card) throw new Error("visual blog fixture did not render a real card");

    const title = card.querySelector(".blog-card-title");
    const category = card.querySelector(".blog-card-category");
    const button = card.querySelector(".card-bookmark-btn");
    const titleRect = title.getBoundingClientRect();
    const categoryRect = category.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const coverRect = card.querySelector(".blog-card-cover-placeholder").getBoundingClientRect();
    const header = document.querySelector(".page-header");
    const input = document.getElementById("blogSearch");
    const search = input.getBoundingClientRect();
    const toggle = document.querySelector(".theme-toggle").getBoundingClientRect();
    const filter = document.querySelector(".filter-btn");
    const rect = filter.getBoundingClientRect();
    const hit = x => [rect.top + 1, rect.bottom - 1].every(y => filter.contains(document.elementFromPoint(x, y)));
    const grid = card.parentElement;
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    const columnWidth = (grid.clientWidth - gap) / 2;
    return {
      bookmarkBesideText: buttonRect.top >= coverRect.bottom && buttonRect.bottom <= cardRect.bottom + 1
        && buttonRect.left >= Math.max(titleRect.right, categoryRect.right) && buttonRect.right <= cardRect.right + 1,
      titleFirst: titleRect.bottom <= categoryRect.top && categoryRect.height > 0,
      quietMetadata: [...card.querySelectorAll(".blog-card-meta > span")].every(item => !item.getClientRects().length),
      alignedCards: [...grid.querySelectorAll(".blog-card")].every((item, index) => {
        const box = item.getBoundingClientRect();
        const cover = item.querySelector(".blog-card-cover-placeholder").getBoundingClientRect();
        const expectedLeft = grid.getBoundingClientRect().left + (index % 2) * (columnWidth + gap);
        return Math.abs(box.width - columnWidth) <= 1 && Math.abs(box.left - expectedLeft) <= 1
          && Math.abs(cover.width - item.clientWidth) <= 1 && Math.abs(cover.height - cover.width * 9 / 16) <= 1;
      }),
      compactHeading: header.offsetHeight <= 1 && header.querySelector("h1[data-page-focus]")?.getClientRects().length > 0,
      searchRow: !input.placeholder && !!input.getAttribute("aria-label")?.trim()
        && search.height >= 44 && toggle.height >= 44 && search.right < toggle.left
        && Math.abs(search.top - toggle.top) <= 1 && Math.abs(search.left - grid.getBoundingClientRect().left) <= 1,
      inputSize: parseFloat(getComputedStyle(input).fontSize),
      activeNav: document.querySelector("[data-nav][aria-current=page]")?.dataset.nav,
      hitFilterEdges: rect.width >= 44 && rect.height >= 44
        && [rect.left + 1, rect.left + rect.width / 2, rect.right - 1].every(hit),
      pagePadding: getComputedStyle(document.querySelector(".page-container")).paddingLeft,
      htmlClass: document.documentElement.className,
      cardCount: document.querySelectorAll(".blog-card").length,
      scrollWidth: document.documentElement.scrollWidth,
      titleRect: {
        top: titleRect.top,
        bottom: titleRect.bottom,
        left: titleRect.left,
        right: titleRect.right,
        width: titleRect.width,
        height: titleRect.height,
      },
      categoryRect: { left: categoryRect.left, right: categoryRect.right, width: categoryRect.width, height: categoryRect.height },
      buttonRect: {
        top: buttonRect.top,
        bottom: buttonRect.bottom,
        left: buttonRect.left,
        right: buttonRect.right,
        width: buttonRect.width,
        height: buttonRect.height,
      },
      cardRect: { left: cardRect.left, right: cardRect.right, width: cardRect.width, height: cardRect.height },
    };
  })()`);

  assert.ok(metrics.htmlClass.includes("is-mobile-device-viewport"), "mobile blog should use the mobile compatibility class");
  assert.equal(metrics.pagePadding, "16px");
  assert.ok(metrics.compactHeading, "retain the heading for navigation without reserving a title row");
  assert.ok(metrics.searchRow, "align the empty, labeled search with the theme switch and the card grid");
  assert.ok(metrics.bookmarkBesideText, "the mobile bookmark must not cover the image, headline or category");
  assert.ok(metrics.titleFirst && metrics.quietMetadata, "show only the headline and category beside the bookmark");
  assert.ok(metrics.alignedCards, "each mobile column should contain a full-width 16:9 cover");
  assert.ok(metrics.buttonRect.width >= 44 && metrics.buttonRect.height >= 44, "card bookmark touch area");
  assert.ok(metrics.inputSize >= 16, "avoid iOS search focus zoom");
  assert.equal(metrics.activeNav, "overview");
  assert.ok(metrics.hitFilterEdges, "the scroll container must not clip filter hit targets");
  assert.ok(metrics.cardCount >= 3, "mobile blog should render the deterministic fixture through blog-page.js");
  assert.ok(metrics.scrollWidth <= viewport.width + 1, "mobile blog should not create horizontal overflow");
  assertRectInsideViewport(metrics.cardRect, viewport, "mobile blog card");
  assertRectInsideViewport(metrics.titleRect, viewport, "mobile blog title");
  assertRectInsideViewport(metrics.buttonRect, viewport, "mobile blog bookmark button");
  assert.ok(metrics.categoryRect.right <= metrics.cardRect.right + 1, "mobile blog category should stay inside the card");

}

async function checkMobilePostContent(client, viewport) {
  const metrics = await evaluate(client, `(() => {
    const article = document.getElementById("postArticle");
    const title = article.querySelector(".post-title");
    const content = article.querySelector(".post-content");
    const empty = document.getElementById("postEmpty");
    const skeleton = document.getElementById("postSkeleton");
    if (!title || !content) throw new Error("visual post fixture did not render the real article renderer");
    const articleRect = article.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    const bookmark = document.querySelector("#fabBookmark");
    const button = bookmark.getBoundingClientRect();
    const back = document.querySelector("#postBack").getBoundingClientRect();
    return {
      headerActions: Math.abs(button.top - back.top) < 1 && button.left > back.right
        && button.height >= 44 && back.height >= 44 && button.bottom < titleRect.top
        && getComputedStyle(bookmark).position !== "fixed",
      htmlClass: document.documentElement.className,
      scrollWidth: document.documentElement.scrollWidth,
      articleRect: { left: articleRect.left, right: articleRect.right, width: articleRect.width, height: articleRect.height },
      titleRect: { left: titleRect.left, right: titleRect.right, width: titleRect.width, height: titleRect.height },
      title: title.textContent.trim(),
      paragraphCount: content.querySelectorAll("p").length,
      hasCallout: Boolean(content.querySelector(".post-callout")),
      hasCode: Boolean(content.querySelector("pre code")),
      emptyDisplay: getComputedStyle(empty).display,
      skeletonDisplay: getComputedStyle(skeleton).display,
    };
  })()`);

  assert.ok(metrics.htmlClass.includes("is-mobile-device-viewport"), "mobile full post should use the mobile compatibility class");
  assert.ok(metrics.headerActions, "mobile bookmark belongs next to Back, not floating over the article");
  assert.ok(metrics.scrollWidth <= viewport.width + 1, "mobile full post should not create horizontal overflow");
  assertRectInsideViewport(metrics.articleRect, viewport, "mobile full post article");
  assertRectInsideViewport(metrics.titleRect, viewport, "mobile full post title");
  assert.equal(metrics.title, "从第一原则改善加载体验", "mobile full post should render fixture metadata");
  assert.ok(metrics.paragraphCount >= 2, "mobile full post should render representative article paragraphs");
  assert.equal(metrics.hasCallout, true, "mobile full post should render rich callout content");
  assert.equal(metrics.hasCode, true, "mobile full post should render code content");
  assert.equal(metrics.emptyDisplay, "none", "mobile full post should hide the empty state");
  assert.equal(metrics.skeletonDisplay, "none", "mobile full post should hide the skeleton after loading");
}

async function checkMobileBookmarkFocus(client) {
  // Tab from a temporary focus anchor to exercise real keyboard :focus-visible.
  await client.command("Page.bringToFront");
  await evaluate(client, `(() => {
    const marker = document.createElement("button");
    document.querySelector("#fabBookmark").before(marker);
    marker.focus({ preventScroll: true });
  })()`);
  for (const type of ["keyDown", "keyUp"]) {
    await client.command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  }
  await waitForBrowserState(client, 'document.querySelector("#fabBookmark:focus-visible")');
  await waitForFiniteCssMotion(client);
  const width = await evaluate(client, `(() => {
    const button = document.querySelector("#fabBookmark");
    button.previousElementSibling.remove();
    return getComputedStyle(button).width;
  })()`);
  assert.equal(width, "44px", "keyboard focus must not expand a mobile icon with a hidden label");
}

async function checkLongInlineMath(client) {
  const metrics = await evaluate(client, `(() => {
    const content = document.querySelector(".post-content");
    const expression = Array.from({ length: 24 }, (_, index) => "a_{" + (index + 1) + "}").join("+") + "=S";
    const paragraph = document.createElement("p");
    paragraph.innerHTML = window.NotionContent.renderMathExpression(expression);
    content.appendChild(paragraph);
    const math = paragraph.querySelector(".post-math-inline");
    math.scrollLeft = 10000;
    const result = { scrollLeft: math.scrollLeft, clientWidth: math.clientWidth, scrollWidth: math.scrollWidth,
      pageWidth: document.documentElement.scrollWidth, viewport: innerWidth };
    paragraph.remove();
    return result;
  })()`);
  assert.ok(metrics.scrollWidth > metrics.clientWidth, "long math fixture must exceed its mobile container");
  assert.ok(metrics.scrollLeft > 0, "the end of long inline math must remain reachable by scrolling");
  assert.ok(metrics.pageWidth <= metrics.viewport + 1, "math scrolling must not widen the page");
}

async function checkPostFragmentMotion(client) {
  const metrics = await evaluate(client, `(async () => {
    const target = document.getElementById("postContent");
    history.replaceState(null, "", location.pathname + location.search + "#postContent");
    const enter = target.animate([{ transform: "translateY(24px)" }, { transform: "none" }], { duration: 100 });
    window.scrollToPageFragment();
    await enter.finished;
    await new Promise(requestAnimationFrame);
    const finalTop = target.getBoundingClientRect().top;
    const second = target.animate([{ transform: "translateY(24px)" }, { transform: "none" }], { duration: 100 });
    window.scrollToPageFragment();
    window.scrollTo({ top: 0, behavior: "instant" });
    await second.finished;
    await new Promise(requestAnimationFrame);
    return { finalTop, userScrollY: scrollY };
  })()`);
  assert.ok(Math.abs(metrics.finalTop) <= 1, "fragment positioning must remain correct after entry motion");
  assert.equal(metrics.userScrollY, 0, "late animation completion must not override user scrolling");
}

async function checkMobilePostEmpty(client, viewport) {
  const metrics = await evaluate(client, `(() => {
    const empty = document.getElementById("postEmpty");
    const skeleton = document.getElementById("postSkeleton");
    const article = document.getElementById("postArticle");
    const emptyStyle = getComputedStyle(empty);
    const skeletonStyle = getComputedStyle(skeleton);
    const articleRect = article.getBoundingClientRect();
    const emptyRect = empty.getBoundingClientRect();

    return {
      htmlClass: document.documentElement.className,
      scrollWidth: document.documentElement.scrollWidth,
      emptyDisplay: emptyStyle.display,
      skeletonDisplay: skeletonStyle.display,
      articleRect: { left: articleRect.left, right: articleRect.right, width: articleRect.width, height: articleRect.height },
      emptyRect: { top: emptyRect.top, bottom: emptyRect.bottom, left: emptyRect.left, right: emptyRect.right, width: emptyRect.width, height: emptyRect.height },
    };
  })()`);

  assert.ok(metrics.htmlClass.includes("is-mobile-device-viewport"), "mobile post should use the mobile compatibility class");
  assert.ok(metrics.scrollWidth <= viewport.width + 1, "mobile post should not create horizontal overflow");
  assert.equal(metrics.skeletonDisplay, "none", "mobile post empty template should hide the skeleton");
  assert.notEqual(metrics.emptyDisplay, "none", "mobile post empty state should be visible");
  assertRectInsideViewport(metrics.articleRect, viewport, "mobile post article");
  assertRectInsideViewport(metrics.emptyRect, viewport, "mobile post empty state");
  assert.ok(metrics.emptyRect.top < viewport.height * 0.72, "mobile post empty state should sit in the first screen");
}

async function checkDesktopHome(client, viewport) {
  assert.equal(await checkHomeLayout(client, viewport), siteName);
  assert.ok(await evaluate(client, `!document.querySelector(".hero-section > svg")
    && [...document.querySelectorAll(".hero-cta-group a")].every(link => link.querySelector("svg").getClientRects().length)`),
    "keep the desktop icon shortcuts");
}

async function checkNarrowDesktopHomeReflow(client) {
  const viewport = { width: 320, height: 720, mobile: false };
  await configureNarrowDesktopViewport(client, viewport);
  const metrics = await evaluate(client, `(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const title = document.querySelector(".hero-title");
    if (!title) throw new Error("narrow desktop home contract requires the hero title");
    const titleRect = title.getBoundingClientRect();
    return {
      narrowViewport: matchMedia("(max-width: 360px)").matches,
      viewportWidth: window.innerWidth,
      screenWidth: window.screen.width,
      userAgent: navigator.userAgent,
      userAgentDataMobile: navigator.userAgentData?.mobile ?? null,
      rootScrollWidth: document.documentElement.scrollWidth,
      titleClientWidth: title.clientWidth,
      titleScrollWidth: title.scrollWidth,
      titleRect: { left: titleRect.left, right: titleRect.right, width: titleRect.width, height: titleRect.height },
    };
  })()`);

  assertNarrowDesktopContext(metrics, viewport, "narrow desktop home contract");
  assert.ok(metrics.rootScrollWidth <= viewport.width + 1, "narrow desktop 320px home should not hide horizontal overflow");
  assert.ok(metrics.titleScrollWidth <= metrics.titleClientWidth + 1, "narrow desktop 320px home title text must fit its content box");
  assertRectInsideViewport(metrics.titleRect, viewport, "narrow desktop home title");
}

async function checkDesktopBlogContent(client, viewport) {
  const metrics = await evaluate(client, `(() => {
    const cards = [...document.querySelectorAll(".blog-card")];
    if (cards.length < 3) throw new Error("desktop visual blog fixture did not render all cards");
    return {
      htmlClass: document.documentElement.className,
      scrollWidth: document.documentElement.scrollWidth,
      cardRects: cards.slice(0, 3).map((card) => {
        const rect = card.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width, height: rect.height };
      }),
      titleTexts: cards.slice(0, 3).map((card) => card.querySelector(".blog-card-title")?.textContent.trim()),
    };
  })()`);

  assert.ok(!metrics.htmlClass.includes("is-mobile-device-viewport"), "desktop blog should not use the mobile compatibility class");
  assert.ok(metrics.scrollWidth <= viewport.width + 1, "desktop blog should not create horizontal overflow");
  metrics.cardRects.forEach((rect, index) => assertRectInsideViewport(rect, viewport, `desktop blog card ${index + 1}`));
  assert.equal(new Set(metrics.titleTexts).size, 3, "desktop blog should render distinct real fixture cards");
}

async function checkNarrowDesktopBlogReflow(client) {
  const viewport = { width: 320, height: 720, mobile: false };
  await configureNarrowDesktopViewport(client, viewport);

  const metrics = await evaluate(client, `(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const grid = document.getElementById("blogGrid");
    const cards = [...(grid?.querySelectorAll(".blog-card") || [])].slice(0, 3);
    if (!grid || cards.length < 3) throw new Error("narrow desktop blog contract requires three cards");
    const gridRect = grid.getBoundingClientRect();
    const cardRects = cards.map((card) => {
      const rect = card.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, width: rect.width, height: rect.height };
    });
    return {
      narrowViewport: matchMedia("(max-width: 768px)").matches,
      viewportWidth: window.innerWidth,
      screenWidth: window.screen.width,
      userAgent: navigator.userAgent,
      userAgentDataMobile: navigator.userAgentData?.mobile ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      gridRect: { left: gridRect.left, right: gridRect.right, width: gridRect.width, height: gridRect.height },
      cardRects,
    };
  })()`);

  assertNarrowDesktopContext(metrics, viewport, "narrow desktop blog contract");
  assert.ok(metrics.scrollWidth <= viewport.width + 1, "narrow desktop 320px blog should not overflow the root viewport");
  assert.ok(metrics.bodyScrollWidth <= viewport.width + 1, "narrow desktop 320px blog should not overflow the body");
  assertRectInsideViewport(metrics.gridRect, viewport, "narrow desktop blog grid");
  metrics.cardRects.forEach((rect, index) => {
    assertRectInsideViewport(rect, viewport, `narrow desktop blog card ${index + 1}`);
  });
}

async function checkDesktopPostContent(client, viewport) {
  const metrics = await evaluate(client, `(() => {
    const article = document.getElementById("postArticle");
    const title = article.querySelector(".post-title");
    const content = article.querySelector(".post-content");
    if (!title || !content) throw new Error("desktop visual post fixture did not render the article");
    const articleRect = article.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    return {
      htmlClass: document.documentElement.className,
      scrollWidth: document.documentElement.scrollWidth,
      articleRect: { left: articleRect.left, right: articleRect.right, width: articleRect.width, height: articleRect.height },
      titleRect: { left: titleRect.left, right: titleRect.right, width: titleRect.width, height: titleRect.height },
      contentBlocks: content.children.length,
      title: title.textContent.trim(),
    };
  })()`);

  assert.ok(!metrics.htmlClass.includes("is-mobile-device-viewport"), "desktop full post should not use the mobile compatibility class");
  assert.ok(metrics.scrollWidth <= viewport.width + 1, "desktop full post should not create horizontal overflow");
  assertRectInsideViewport(metrics.articleRect, viewport, "desktop full post article");
  assertRectInsideViewport(metrics.titleRect, viewport, "desktop full post title");
  assert.ok(metrics.articleRect.width >= 640, "desktop full post should retain a readable content measure");
  assert.ok(metrics.contentBlocks >= 8, "desktop full post should render the complete representative fixture");
  assert.equal(metrics.title, "从第一原则改善加载体验", "desktop full post should render fixture metadata");
}

async function waitForBrowserState(client, condition) {
  const deadline = Date.now() + SEMANTIC_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await evaluate(client, condition)) return;
    await sleep(40);
  }
  assert.fail(`Browser did not reach: ${condition}`);
}

async function checkArticleContrast(client) {
  const sample = await evaluate(client, `(() => {
    const span = document.querySelector(".post-content p span[style]");
    span.scrollIntoView({ block: "center", behavior: "instant" });
    const box = span.getBoundingClientRect();
    const rgb = getComputedStyle(span).color.match(/[0-9.]+/g).map(Number);
    span.style.visibility = "hidden";
    return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2), rgb };
  })()`);
  const { data } = await client.command("Page.captureScreenshot", { format: "png", fromSurface: true });
  await evaluate(client, `document.querySelector(".post-content p span[style]").style.visibility = ""`);
  const pixel = await sharp(Buffer.from(data, "base64")).extract({
    left: sample.x, top: sample.y, width: 1, height: 1,
  }).removeAlpha().raw().toBuffer();
  const luminance = (rgb) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const v = rgb[i] / 255;
    return sum + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  assert.equal(contrast(0, 1), 21);
  assert.equal(contrast(1, 0), 21);
  const ratio = contrast(luminance(sample.rgb), luminance(pixel));
  assert.ok(ratio >= 4.5, `Brown article text contrast was ${ratio.toFixed(2)}:1`);
  return ratio;
}

async function checkThemeAndDock(client, origin) {
  await navigate(client, origin + "/__visual/blog.html");
  await waitForBrowserState(client, 'document.querySelector(".theme-toggle[aria-checked=false]") && document.querySelector(".blog-card.visible")');
  await evaluate(client, `document.querySelector(".theme-toggle").click()`);
  const saved = await evaluate(client, `({
    theme: document.documentElement.dataset.theme,
    pressed: document.querySelector(".theme-toggle").getAttribute("aria-checked"),
    color: document.querySelector('meta[name="theme-color"]').content,
    scheme: getComputedStyle(document.documentElement).colorScheme,
  })`);
  assert.deepEqual(saved, { theme: "light", pressed: "true", color: "#f8faff", scheme: "light" });
  for (const view of ["bookmarks", "overview"]) {
    await evaluate(client, `document.querySelector('[data-nav="${view}"]').click()`);
    await waitForBrowserState(client, `document.querySelector('[data-active-nav="${view}"] [data-nav="${view}"][aria-current="page"]')`);
    await waitForFiniteCssMotion(client);
    const aligned = await evaluate(client, `(() => {
      const dock = document.querySelector(".top-actions");
      const indicator = getComputedStyle(dock, "::before");
      const offset = new DOMMatrixReadOnly(indicator.transform).m41 + parseFloat(indicator.left);
      const active = dock.querySelector(".active");
      return Math.abs(offset - active.offsetLeft) < 1 && Math.abs(parseFloat(indicator.width) - active.offsetWidth) < 1
        && [...dock.querySelectorAll("[data-nav]")].every(link => link.offsetHeight >= 44
          && link.innerText.trim() && !link.querySelector("svg").getClientRects().length);
    })()`);
    assert.ok(aligned, `Text-only mobile dock must keep 44px targets and align its indicator with ${view}`);
  }
  await navigate(client, `${origin}/posts/${VISUAL_POST_ID}`);
  await waitForBrowserState(client, 'document.querySelector(".theme-toggle[aria-checked=true]") && document.querySelector(".post-title")');
  const contrast = await checkArticleContrast(client);
  console.log(`Light SSR article text contrast: ${contrast.toFixed(2)}:1 at 320px`);
  await configureViewport(client, { width: 1280, height: 720, mobile: false });
  assert.equal(await evaluate(client, `getComputedStyle(document.getElementById("postBack")).backgroundColor`),
    "rgba(0, 0, 0, 0)", "the desktop Back link should not inherit the mobile pill background");
  await configureViewport(client, { width: 320, height: 640, mobile: true });
  await evaluate(client, `document.querySelector(".theme-toggle").click()`);
  assert.equal(await evaluate(client, `document.documentElement.dataset.theme`), "dark");
}

async function checkListingInteractions(client, origin) {
  await client.command("Page.bringToFront");
  await configureViewport(client, { width: 390, height: 844, mobile: true });
  await navigate(client, origin + "/__visual/blog.html");
  await waitForBrowserState(client, 'document.querySelector(".blog-card.visible") && document.querySelector(".filter-btn[data-category=engineering]") && window.BookmarkManager');
  const targetCount = await checkPrimaryTargets(client, "[data-nav], #blogSearch, button[data-category], button[data-bookmark-id], button[data-page]");
  await checkBookmarkInput(client);
  await evaluate(client, `(() => {
    const fetchPage = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await fetchPage(...args);
      if (!new URL(args[0], location.href).pathname.endsWith("/posts-data")) return response;
      const data = await response.json();
      if (document.querySelector("#blogSearch").value === "changed") {
        data.categories.push(...Array.from({ length: 10 }, (_, i) => ({ name: "extra-" + i, emoji: "📚" })));
      }
      return Response.json({ ...data, totalPages: 2, total: 18 });
    };
    const input = document.querySelector("#blogSearch");
    input.value = "pending";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector(".filter-btn[data-category=engineering]").focus();
  })()`);
  for (const type of ["keyDown", "keyUp"]) {
    await client.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r", unmodifiedText: "\r" } : {}) });
  }
  await waitForBrowserState(client, 'new URL(location.href).searchParams.get("category") === "engineering" && new URL(location.href).searchParams.get("search") === "pending" && document.querySelector(".page-btn[data-page=\'2\']")');
  assert.deepEqual(await evaluate(client, '({ category: document.activeElement.dataset.category, pressed: document.activeElement.getAttribute("aria-pressed") })'),
    { category: "engineering", pressed: "true" });
  await evaluate(client, `(() => {
    const input = document.querySelector("#blogSearch");
    input.value = "changed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('.page-btn[data-page="2"]').click();
  })()`);
  await waitForBrowserState(client, 'new URL(location.href).searchParams.get("search") === "changed" && !new URL(location.href).searchParams.has("page")');
  // Simulate selecting an off-screen category without the browser focusing or revealing it first.
  await waitForBrowserState(client, 'document.querySelector(".filter-btn[data-category=extra-9]")');
  await evaluate(client, 'document.querySelector(".filter-btn[data-category=extra-9]").click()');
  await waitForBrowserState(client, `(() => {
    const tab = document.querySelector(".filter-btn.active[data-category=extra-9]");
    if (!tab) return false;
    const strip = tab.parentElement;
    return strip.scrollLeft > 0 && tab.getBoundingClientRect().right <= strip.getBoundingClientRect().right + 1
      && getComputedStyle(tab.querySelector(".filter-emoji")).display === "none";
  })()`);
  assert.ok(await evaluate(client, `(() => {
    const active = document.querySelector('.filter-btn[aria-pressed="true"]');
    return getComputedStyle(active, "::after").content === "none"
      && Number(getComputedStyle(active).fontWeight) > Number(getComputedStyle(document.querySelector(".filter-btn:not(.active)")).fontWeight);
  })()`), "distinguish the selected mobile category by weight, not by an underline");
  await evaluate(client, `(() => {
    window.__listingSearchNode = document.getElementById("blogSearch");
    window.__sameListingHtmlFetches = 0;
    const prevFetch = window.fetch.bind(window);
    window.fetch = (...args) => {
      if (new URL(args[0], location.href).pathname.endsWith("/blog.html")) window.__sameListingHtmlFetches++;
      return prevFetch(...args);
    };
    history.back();
  })()`);
  await waitForBrowserState(client, 'new URL(location.href).searchParams.get("category") === "engineering" && new URL(location.href).searchParams.get("search") === "changed"');
  assert.deepEqual(await evaluate(client, `({
    sameDom: document.getElementById("blogSearch") === window.__listingSearchNode,
    searchValue: document.getElementById("blogSearch").value,
    htmlFetches: window.__sameListingHtmlFetches,
  })`), { sameDom: true, searchValue: "changed", htmlFetches: 0 }, "same-listing Back must reuse the mounted DOM without fetching blog.html");
  await evaluate(client, "history.forward()");
  await waitForBrowserState(client, 'new URL(location.href).searchParams.get("category") === "extra-9"');
  assert.deepEqual(await evaluate(client, `({
    sameDom: document.getElementById("blogSearch") === window.__listingSearchNode,
    htmlFetches: window.__sameListingHtmlFetches,
  })`), { sameDom: true, htmlFetches: 0 }, "same-listing Forward must reuse the mounted DOM without fetching blog.html");

  // Verify in-bookmarks category filtering on both mobile and desktop viewports:
  // clicking a category pill inside #bookmarks must stay in #bookmarks instead of jumping to Overview.
  await evaluate(client, `(() => {
    window.BookmarkManager.toggle({
      id: "123456781234123412341234567890ab",
      title: "从第一原则改善加载体验",
      category: "engineering",
      categoryLabel: "工程实践",
    });
    window.BookmarkManager.toggle({
      id: "223456781234123412341234567890ab",
      title: "把发布门禁变成可执行的质量标准",
      category: "quality",
      categoryLabel: "质量工程",
    });
  })()`);
  for (const viewport of [
    { width: 390, height: 844, mobile: true },
    { width: 1280, height: 720, mobile: false },
  ]) {
    await configureViewport(client, viewport);
    await evaluate(client, 'document.querySelector(\'[data-nav="bookmarks"]\').click()');
    await waitForBrowserState(client, 'location.hash === "#bookmarks" && document.querySelectorAll(".blog-card").length === 2');
    assert.deepEqual(
      await evaluate(client, `({
        heading: document.querySelector(".page-title").textContent,
        activeNav: document.getElementById("topActions").dataset.activeNav,
        allPressed: document.querySelector('.filter-btn[data-view="all"]')?.getAttribute("aria-pressed"),
        categories: [...document.querySelectorAll("#blogFilters .filter-btn")].map((b) => b.dataset.category),
      })`),
      { heading: "收藏", activeNav: "bookmarks", allPressed: "true", categories: ["全部", "engineering", "quality"] },
      `bookmarks view must activate All and list bookmark categories (${viewport.mobile ? "mobile" : "desktop"})`,
    );
    await evaluate(client, 'document.querySelector(\'.filter-btn[data-category="quality"]\').click()');
    await waitForBrowserState(client, 'location.hash === "#bookmarks?category=quality" && document.querySelectorAll(".blog-card").length === 1');
    assert.deepEqual(
      await evaluate(client, `({
        search: location.search,
        hash: location.hash,
        heading: document.querySelector(".page-title").textContent,
        activeNav: document.getElementById("topActions").dataset.activeNav,
        qualityPressed: document.querySelector('.filter-btn[data-category="quality"]')?.getAttribute("aria-pressed"),
        cardIds: [...document.querySelectorAll(".blog-card")].map((card) => card.dataset.postId),
      })`),
      {
        search: "",
        hash: "#bookmarks?category=quality",
        heading: "收藏",
        activeNav: "bookmarks",
        qualityPressed: "true",
        cardIds: ["223456781234123412341234567890ab"],
      },
      `clicking a category inside bookmarks must filter inside bookmarks without jumping to overview (${viewport.mobile ? "mobile" : "desktop"})`,
    );
    await evaluate(client, 'document.querySelector(\'.filter-btn[data-view="all"]\').click()');
    await waitForBrowserState(client, 'location.hash === "#bookmarks" && document.querySelectorAll(".blog-card").length === 2');
    await evaluate(client, "history.back()");
    await waitForBrowserState(client, 'location.hash === "#bookmarks?category=quality" && document.querySelectorAll(".blog-card").length === 1');
  }
  await evaluate(client, `(() => {
    window.BookmarkManager.toggle({ id: "123456781234123412341234567890ab" });
    window.BookmarkManager.toggle({ id: "223456781234123412341234567890ab" });
  })()`);
  return targetCount;
}

async function checkBookmarkAcrossTabs(client, debugPort, origin) {
  const peer = await createPage(debugPort);
  const tabs = [client, peer];
  const ids = ["6".repeat(32), "7".repeat(32)];
  try {
    await navigate(peer, origin + "/__visual/blog.html");
    await Promise.all(tabs.map(tab =>
      waitForBrowserState(tab, 'window.BookmarkManager && !window.BookmarkManager.getAll().length')));
    // Warm both snapshots, then dispatch each write on its own DevTools connection.
    const added = await Promise.all(tabs.map((tab, index) => evaluate(tab,
      `window.BookmarkManager.toggle({ id: "${ids[index]}", title: "Tab ${index + 1}" })`)));
    assert.deepEqual(added, [true, true]);
    for (const tab of tabs) {
      await waitForBrowserState(tab, 'window.BookmarkManager.getAll().length === 2');
      assert.deepEqual(await evaluate(tab, 'window.BookmarkManager.getAll().map(item => item.id).sort()'), ids);
    }
    assert.deepEqual(await evaluate(client,
      'Object.keys(localStorage).filter(key => key.startsWith("bookmarked_post:")).sort()'),
      ids.map(id => "bookmarked_post:" + id));

    // Click while the storage event has invalidated the cache but the UI still says "add".
    await navigate(client, origin + "/__visual/blog.html");
    const selector = `button[data-bookmark-id="${VISUAL_POST_ID}"]`;
    const button = `document.querySelector('${selector}')`;
    await Promise.all(tabs.map(tab => waitForBrowserState(tab, `${button}?.getAttribute("aria-pressed") === "false"`)));
    await evaluate(client, `window.addEventListener("storage", function clickStaleControl(event) {
      if (event.key !== "bookmarked_post:${VISUAL_POST_ID}") return;
      window.removeEventListener("storage", clickStaleControl);
      const button = ${button};
      const before = button.getAttribute("aria-pressed");
      button.click();
      window.bookmarkClickResult = [before, button.getAttribute("aria-pressed"), !!localStorage.getItem(event.key)];
    })`);
    await evaluate(peer, `${button}.click()`);
    await waitForBrowserState(client, "window.bookmarkClickResult");
    assert.deepEqual(await evaluate(client, "window.bookmarkClickResult"), ["false", "true", true]);
  } finally { peer.close(); }
}

async function checkArticleRuntime(client, mode) {
  const state = await evaluate(client, `(() => {
    const nodes = document.querySelectorAll('script[data-structured-data="post-article"]');
    const canonical = document.querySelector('link[rel="canonical"]').href;
    const article = nodes.length ? JSON.parse(nodes[0].textContent) : null;
    const paths = performance.getEntriesByType("resource").map(entry => new URL(entry.name).pathname);
    return {
      articles: nodes.length,
      valid: !article || (article.url === canonical && article.mainEntityOfPage === canonical && new URL(canonical).pathname === location.pathname),
      renderer: !!window.NotionArticleRenderer, blocks: !!window.NotionContent,
      modules: paths.filter(path => ["/js/notion-article-renderer.js", "/js/notion-content.js"].includes(path)).length,
      details: paths.filter(path => path === "/api/post-data").length,
    };
  })()`);
  const recovery = mode === "recovered";
  // Recovery uses an intercepted fetch, so no real detail request should appear.
  assert.deepEqual(state, { articles: mode === "missing" ? 0 : 1, valid: true,
    renderer: recovery, blocks: recovery, modules: recovery ? 2 : 0, details: 0 }, `article runtime: ${mode}`);
}

async function checkMobileReturn(client, origin) {
  await client.command("Page.bringToFront");
  await configureViewport(client, { width: 390, height: 600, mobile: true });
  await navigate(client, origin + "/");
  await waitForBrowserState(client, "window.SPARouter && document.getElementById('ctaHome')");
  await evaluate(client, `(() => {
    const original = window.fetch.bind(window);
    let reads = 0;
    window.fetch = async (input, options) => {
      if (new URL(input, location.href).pathname !== '/api/posts-data') return original(input, options);
      if (++reads === 2) await new Promise(resolve => { window.releaseListing = resolve; });
      return Response.json({
        currentPage: 1, totalPages: 1, total: 9,
        categories: Array.from({ length: 12 }, (_, i) => ({ name: 'category-' + i })),
        results: Array.from({ length: 9 }, (_, i) => ({
          id: i === 8 ? '${VISUAL_POST_ID}' : String(i + 1).repeat(32), title: 'Article ' + (i + 1)
        }))
      });
    };
    document.getElementById('ctaHome').click();
  })()`);
  const listReady = `document.querySelector('.blog-card.visible:nth-child(9)') && document.activeElement.matches('.page-title')`;
  const postReady = `document.activeElement.matches('.post-title') && document.getElementById('fabBookmark').style.display === 'flex'`;
  const listState = `({ y: scrollY, left: document.getElementById('blogFilters').scrollLeft, index: history.state.spaIndex })`;
  const motion = selector => evaluate(client, `getComputedStyle(document.querySelector('${selector}')).animationName`);
  await waitForBrowserState(client, listReady);
  const reduced = await evaluate(client, 'matchMedia("(prefers-reduced-motion: reduce)").matches');
  assert.equal(await motion(".blog-card"), reduced ? "none" : "mobile-arrival");
  await evaluate(client, `document.getElementById('blogFilters').scrollTo({ left: 67, behavior: 'instant' });
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })`);
  const list = await evaluate(client, listState);
  assert.ok(list.y > 100 && list.left > 0, "use a scrolled mobile listing and filter strip");
  await evaluate(client, `document.querySelector('.blog-card:last-child .blog-card-link').click()`);
  await waitForBrowserState(client, postReady);
  assert.equal(await evaluate(client, "scrollY"), 0);
  assert.equal(await motion("#postContent"), reduced ? "none" : "mobile-read");
  await checkArticleRuntime(client, "spa");
  const articleY = await evaluate(client, `(() => {
    const now = Date.now;
    Date.now = () => now() + 25000; // Expire list JSON, not the cached HTML shell.
    window.scrollTo({ top: 90, behavior: 'instant' });
    const y = scrollY;
    document.getElementById('postBack').click();
    return y;
  })()`);
  assert.ok(articleY > 0);
  await waitForBrowserState(client, "typeof window.releaseListing === 'function'");
  assert.deepEqual(await evaluate(client, `({ page: document.body.dataset.page, y: scrollY })`),
    { page: "post", y: articleY }, "pending data must not expose a blank grid or scroll the outgoing post");
  await evaluate(client, `(() => {
    requestAnimationFrame(function sample() {
      if (document.body.dataset.page !== 'blog') return requestAnimationFrame(sample);
      window.firstGridFrame = { ...${listState}, cards: document.querySelectorAll('.blog-card.visible').length };
    });
    window.releaseListing();
  })()`);
  await waitForBrowserState(client, `window.firstGridFrame && ${listReady}`);
  assert.deepEqual(await evaluate(client, "window.firstGridFrame"), { ...list, cards: 9 },
    "the first listing frame must already have the cards and both restored offsets");
  assert.deepEqual(await evaluate(client, listState), list, "Back should reuse the listing entry and both scroll offsets");
  assert.equal(await motion(".blog-card"), "none");
  await evaluate(client, "history.forward()");
  await waitForBrowserState(client, postReady);
  assert.equal(await evaluate(client, "scrollY"), articleY, "Forward should resume reading without replaying the entry");
  assert.equal(await motion("#postContent"), "none");
  await checkArticleRuntime(client, "forward");
  await evaluate(client, "history.back()");
  await waitForBrowserState(client, listReady);
  assert.deepEqual(await evaluate(client, listState), list);
  await evaluate(client, "history.back()");
  await waitForBrowserState(client, `document.activeElement.matches('.hero-title')`);
  for (const selector of [".hero-title", ".hero-search", ".hero-cta-group"]) assert.equal(await motion(selector), "none");
}

async function checkHistoryRecovery(client, origin) {
  const article = "/posts/" + VISUAL_POST_ID;
  await navigate(client, origin + article + "#section");
  await waitForBrowserState(client, 'window.SPARouter && document.querySelector("#fabBookmark").style.display === "flex"');
  await evaluate(client, 'window.SPARouter.navigate("/blog.html")');
  await waitForBrowserState(client, 'location.pathname === "/blog.html" && document.body.dataset.page === "blog"');
  await evaluate(client, `(() => {
    const original = window.fetch.bind(window);
    window.fetch = (...args) => {
      const route = new URL(args[0], location.href).pathname;
      if (route === "/api/post" || route.startsWith("/posts/")) {
        window.fetch = original;
        return Promise.resolve(new Response("", { status: 503 }));
      }
      return original(...args);
    };
    history.back();
  })()`);
  await waitForBrowserState(client, 'location.pathname === "/blog.html" && document.querySelector("#navigationFeedback")?.hidden === false');
  await evaluate(client, 'document.querySelector("#navigationFeedback button").click()');
  await waitForBrowserState(client, `location.pathname === "${article}" && location.hash === "#section" && document.body.dataset.page === "post"`);
  await evaluate(client, "history.forward()");
  await waitForBrowserState(client, 'location.pathname === "/blog.html" && document.body.dataset.page === "blog"');
}

async function checkRecoveredPost(client, origin) {
  // The SSR handler fails while reading a child block; only the next client read recovers.
  const id = VISUAL_BLOCK_FAILURE_ID;
  const response = await fetch(`${origin}/api/post-data?id=${VISUAL_POST_ID}`);
  assert.equal(response.status, 200);
  const payload = { ...await response.json(), id };
  const { identifier } = await client.command("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const original = window.fetch.bind(window);
      window.fetch = (url, ...args) => String(url) === "/api/post-data?id=${id}"
        ? Promise.resolve(Response.json(${JSON.stringify(payload)})) : original(url, ...args);
    })()`,
  });
  try {
    await navigate(client, `${origin}/posts/${id}`);
    await waitForBrowserState(client, 'document.querySelector("#postContent .post-title")');
    const state = await evaluate(client, `({
      status: performance.getEntriesByType("navigation")[0].responseStatus,
      empty: getComputedStyle(document.querySelector("#postEmpty")).display,
      staleError: document.querySelector("#postEmpty").hasAttribute("data-ssr-empty"),
      back: getComputedStyle(document.querySelector("#postBack")).display !== "none",
      article: getComputedStyle(document.querySelector("#postContent")).display !== "none",
    })`);
    assert.deepEqual(state, { status: 502, empty: "none", staleError: false, back: true, article: true });
    await checkArticleRuntime(client, "recovered");
  } finally {
    await client.command("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
}

async function checkSsrBrowserContracts(debugPort, firstOrigin) {
  const port = await getFreePort();
  const second = startLocalServer(port, "visual-blog-second-fork-token-for-regression");
  const secondOrigin = `http://${host}:${port}`;
  assert.notEqual(firstOrigin, secondOrigin);
  let client;
  try {
    await waitForHttpOk(`${secondOrigin}/`);
    client = await createPage(debugPort);
    const sources = [];
    for (const origin of [firstOrigin, secondOrigin]) {
      const url = `${origin}/posts/${VISUAL_POST_ID}`;
      const raw = await fetch(url);
      assert.equal(raw.status, 200);
      const html = await raw.text();
      const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
      assert.ok(canonical && new URL(canonical).origin !== origin);
      await navigate(client, url);
      const result = await evaluate(client, `(async () => {
        const img = document.querySelector(".post-figure-media");
        await img.decode();
        return { src: img.getAttribute("src"), status: performance.getEntriesByType("navigation")[0].responseStatus,
          canonical: document.querySelector('link[rel="canonical"]').href,
          og: document.querySelector('meta[property="og:url"]').content,
          image: document.querySelector('meta[property="og:image"]').content,
          article: JSON.parse(document.querySelector('script[data-structured-data="post-article"]').textContent) };
      })()`);
      const feedValid = await evaluate(client, `(async () => {
        const url = document.querySelector('link[rel="alternate"][type="application/rss+xml"]').href;
        const response = await fetch(url);
        const xml = new DOMParser().parseFromString(await response.text(), "application/xml");
        return response.ok && xml.documentElement.localName === "rss" && !xml.querySelector("parsererror") && xml.querySelectorAll("channel > item").length === 1;
      })()`);
      assert.equal(feedValid, true, "the discovered feed must parse as XML");
      assert.equal(result.status, 200);
      assert.match(result.src, /^\/api\/image\?/);
      assert.equal(result.canonical, canonical);
      assert.equal(result.og, canonical);
      await waitForBrowserState(client, 'document.getElementById("fabBookmark").style.display === "flex"');
      await checkArticleRuntime(client, "direct");
      assert.equal(result.article.url, canonical);
      assert.equal(result.article.mainEntityOfPage, canonical);
      assert.equal(new URL(result.article.publisher.logo.url).origin, new URL(canonical).origin);
      assert.equal(result.image, result.article.image[0]);
      sources.push(result.src);
    }
    await configureViewport(client, { width: 320, height: 640, mobile: true });
    const contrast = await checkArticleContrast(client);
    console.log(`SSR article text contrast: ${contrast.toFixed(2)}:1 at 320px`);
    const articleTargets = await checkPrimaryTargets(client, ".theme-toggle, [data-nav], [data-post-slot=postBack], [data-post-slot=fabBookmark]");
    await checkThemeAndDock(client, secondOrigin);
    await navigate(client, firstOrigin + "/");
    await waitForBrowserState(client, 'document.querySelector("h1") && document.querySelector("form input")');
    await waitForFiniteCssMotion(client);
    const homeTargets = await checkPrimaryTargets(client, "main form input, main form button, main a[aria-label]");
    const listingTargets = await checkListingInteractions(client, firstOrigin);
    await checkBookmarkAcrossTabs(client, debugPort, firstOrigin);
    await checkHistoryRecovery(client, firstOrigin);
    await checkMobileReturn(client, firstOrigin);
    assert.notEqual(sources[0], sources[1], "independent Fork credentials must produce different signatures");
    assert.equal((await fetch(secondOrigin + sources[0])).status, 403);
    for (const [id, status, kind] of [[VISUAL_MISSING_ID, 404, "not-found"], [VISUAL_BLOCK_FAILURE_ID, 502, "unavailable"]]) {
      const url = `${firstOrigin}/posts/${id}`;
      const response = await fetch(url);
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      if (status === 502) assert.equal(response.headers.get("retry-after"), "2");
      const source = await response.text();
      assert.equal(/<meta name="robots" content="noindex/.test(source), status === 404);
      await navigate(client, url);
      const state = await evaluate(client, `({ kind: document.querySelector("#postEmpty").dataset.ssrEmpty, visible: getComputedStyle(document.querySelector("#postEmpty")).display !== "none",
        status: performance.getEntriesByType("navigation")[0].responseStatus, robots: document.querySelector('meta[name="robots"]')?.content || "" })`);
      assert.equal(state.status, status);
      assert.equal(state.kind, kind);
      assert.ok(state.visible);
      assert.equal(state.robots.includes("noindex"), status === 404);
      if (status === 404) {
        await waitForBrowserState(client, 'document.getElementById("postStatus").textContent.trim()');
        await checkArticleRuntime(client, "missing");
      }
      const json = await fetch(`${firstOrigin}/api/post-data?id=${id}`);
      assert.equal(json.status, status);
      assert.equal(json.headers.get("cache-control"), "no-store");
      if (status === 502) assert.equal(json.headers.get("retry-after"), "2");
    }
    await checkRecoveredPost(client, firstOrigin);
    const missingRoute = firstOrigin + "/post.html";
    const response = await fetch(missingRoute);
    assert.equal(response.status, 404);
    const expected = (await response.text()).match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    assert.ok(expected && expected === new URL("/post.html", siteConfig.siteUrl).href);
    await navigate(client, missingRoute);
    await waitForBrowserState(client, 'document.querySelector("#postStatus")?.textContent.trim()');
    const emptySeo = await evaluate(client, `({ url: location.href, canonical: document.querySelector('link[rel="canonical"]').href,
      og: document.querySelector('meta[property="og:url"]').content, robots: document.querySelector('meta[name="robots"]').content })`);
    assert.deepEqual(emptySeo, { url: missingRoute, canonical: expected, og: expected, robots: "noindex, nofollow" });
    return { deployments: 2, aliasEmptyCanonical: true, recoveredArticle: true, articleStatuses: [200, 404, 502], contrast: Number(contrast.toFixed(2)),
      pointerTargets: { home: homeTargets, listing: listingTargets, article: articleTargets },
      historyRetry: true, mobileReturn: true, keyboardFilters: true, concurrentBookmarkTabs: 2 };
  } finally {
    client?.close();
    await second.stop();
  }
}

async function runScenario({ debugPort, appOrigin, scenario }) {
  const client = await createPage(debugPort);
  try {
    await configureViewport(client, scenario.viewport);
    await installDeterministicVisualRuntime(client, scenario.name);
    await navigate(client, `${appOrigin}${scenario.path}`);
    try {
      await waitForSemanticReadiness(client, scenario.readiness);
      const motionState = await waitForFiniteCssMotion(client);
      if (motionState.timedOut) {
        const message = `Timed out waiting for ${motionState.count} finite CSS animations/transitions`;
        if (isStrictVisualMode()) throw new Error(message);
        console.warn(message);
      }
      await scenario.check(client, scenario.viewport);
      await stabilizeInfiniteCssMotion(client);
      // Allow text layers to repaint after the final animation transform and font load.
      await evaluate(client, `(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`);
      const bytes = await captureScreenshot(client, scenario.name);
      await scenario.afterCaptureCheck?.(client);
      return { name: scenario.name, screenshotBytes: bytes };
    } catch (error) {
      throw markVisualRegressionFailure(error);
    }
  } finally {
    client.close();
  }
}

// Resolve links in the existing prefix before creating any missing output directories.
function resolveVisualDirectory(directory) {
  const target = path.resolve(directory);
  let existing = target;
  while (path.dirname(existing) !== existing && !fs.lstatSync(existing, { throwIfNoEntry: false })) {
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync.native(existing), path.relative(existing, target));
}

function containsDirectory(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function prepareVisualOutput({ baselineDir, env, tempDir }) {
  const requested = env.VISUAL_OUTPUT_DIR;
  const directory = resolveVisualDirectory(requested || tempDir);
  const baselines = resolveVisualDirectory(baselineDir);
  const statOptions = { bigint: true, throwIfNoEntry: false };
  const target = fs.statSync(directory, statOptions);
  const source = fs.statSync(baselines, statOptions);
  if (containsDirectory(baselines, directory) || (requested && containsDirectory(directory, baselines))
    || (source && target && source.dev === target.dev && source.ino === target.ino)) {
    throw new Error("VISUAL_OUTPUT_DIR must be separate from the visual baseline directory");
  }
  if (isStrictVisualMode(env) && !shouldSkipVisualDiff(env)) {
    for (const { name } of scenarios) getBaselinePath(baselines, name, true);
  }
  if (!requested) return fs.promises.mkdtemp(path.join(directory, "share-everything-visual-regression-"));

  // Approve/generate consume captures directly from their own explicit directories.
  const files = ["report.json", ...scenarios.flatMap(({ name }) => [`${name}.png`, `${name}.diff.png`])]
    .map(file => path.join(directory, file));
  for (const file of files) {
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error(`Unsafe visual output file: ${file}`);
  }
  fs.mkdirSync(directory, { recursive: true });
  for (const file of files) fs.rmSync(file, { force: true });
  return directory;
}

async function main() {
  outputDir = await prepareVisualOutput({ baselineDir, env: process.env, tempDir: os.tmpdir() });

  const appPort = await getFreePort();
  const debugPort = await getFreePort();
  const appOrigin = `http://${host}:${appPort}`;
  const localServer = startLocalServer(appPort);
  let browser = null;

  let operationError = null;
  try {
    await waitForHttpOk(`${appOrigin}/`);
    let results = [];
    let mode = "cdp";
    let browserContracts;

    try {
      browser = await startBrowser(debugPort);

      for (const scenario of scenarios) {
        results.push(await runScenario({ debugPort, appOrigin, scenario }));
      }
      browserContracts = await checkSsrBrowserContracts(debugPort, appOrigin).catch(error => { throw markVisualRegressionFailure(error); });
    } catch (cdpError) {
      const diagnostics = [
        localServer.getOutput(),
        browser?.getOutput?.(),
      ].filter(Boolean).join("\n\n");
      if (diagnostics) {
        console.warn(diagnostics);
      }
      if (isVisualRegressionFailure(cdpError)) {
        throw cdpError;
      }
      console.warn(`CDP visual checks were unavailable: ${cdpError.message}`);
      if (isStrictVisualMode()) {
        throw cdpError;
      }
      console.warn("Falling back to browser command-line screenshots.");
      await browser?.stop?.();
      browser = null;
      mode = "command-line-screenshot";
      try {
        results = await runCommandLineFallback({ appOrigin });
      } catch (fallbackError) {
        if (isStrictVisualMode()) {
          throw fallbackError;
        }

        mode = "skipped-browser-unavailable";
        console.warn(`Browser command-line screenshots were unavailable: ${fallbackError.message}`);
        console.warn("Set VISUAL_STRICT=1 to make browser startup issues fail this command.");
        results = scenarios.map((scenario) => ({
          name: scenario.name,
          skipped: true,
          reason: fallbackError.message,
        }));
      }
    }

    const reportPath = path.join(outputDir, "report.json");
    fs.writeFileSync(reportPath, JSON.stringify({
      appOrigin,
      generatedAt: new Date().toISOString(),
      mode,
      strict: isStrictVisualMode(),
      skipDiff: shouldSkipVisualDiff(),
      results,
      browserContracts,
    }, null, 2));

    if (mode === "skipped-browser-unavailable") {
      console.log(`Visual regression skipped because the local browser could not capture screenshots. Report: ${reportPath}`);
    } else {
      console.log(`Visual regression passed. Screenshots: ${outputDir}`);
    }
  } catch (error) {
    const diagnostics = [
      localServer.getOutput(),
      browser?.getOutput?.(),
    ].filter(Boolean).join("\n\n");
    if (diagnostics) {
      console.error(diagnostics);
    }
    operationError = error;
  }

  let cleanupError = null;
  try {
    await runNamedCleanupTasks([
      { name: "browser", run: () => browser?.stop?.() },
      { name: "local server", run: () => localServer.stop() },
    ], "Visual regression cleanup failed");
  } catch (error) {
    cleanupError = error;
  }

  if (operationError && cleanupError) {
    throw new AggregateError(
      [operationError, cleanupError],
      `Visual regression failed and cleanup was incomplete: ${operationError.message}`,
      { cause: operationError },
    );
  }
  if (operationError) throw operationError;
  if (cleanupError) throw cleanupError;
}

if (isMain(import.meta)) await main();
