import { spawn } from "node:child_process";
import path from "node:path";

function getNpmInvocation(scriptName) {
  if (process.env.npm_execpath) {
    return {
      command: process.execPath,
      args: [process.env.npm_execpath, "run", scriptName],
      options: {},
    };
  }

  if (process.platform === "win32") {
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", "npm.cmd", "run", scriptName],
      options: {},
    };
  }

  return {
    command: "npm",
    args: ["run", scriptName],
    options: {},
  };
}

const runningChildren = new Set();
let didRequestChildStop = false;
let firstFailureResult = null;
let interruptedExitCode = 0;

function isFailedResult(result) {
  return Boolean(result?.error || result?.signal || result?.status !== 0);
}

function safeKillChild(child, signal) {
  try {
    child.kill(signal);
  } catch {
    // Ignore already-exited child processes.
  }
}

function stopRunningChildren(signal) {
  for (const child of runningChildren) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    if (process.platform === "win32") {
      const taskkillPath = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
      try {
        const killer = spawn(taskkillPath, ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
          timeout: 5_000,
        });
        killer.once("error", () => safeKillChild(child, signal));
        killer.once("exit", (status) => {
          if (status !== 0) safeKillChild(child, signal);
        });
      } catch {
        safeKillChild(child, signal);
      }
      continue;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      safeKillChild(child, signal);
    }
  }
  if (process.platform !== "win32" && signal !== "SIGKILL") {
    setTimeout(() => stopRunningChildren("SIGKILL"), 5_000).unref();
  }
}

function stopSiblingsAfterFailure(result) {
  if (!isFailedResult(result) || didRequestChildStop) {
    return;
  }

  didRequestChildStop = true;
  firstFailureResult = result;
  stopRunningChildren("SIGTERM");
}

function runNpmScript(scriptName, env = {}, onResult = () => {}) {
  const invocation = getNpmInvocation(scriptName);
  const child = spawn(invocation.command, invocation.args, {
    ...invocation.options,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      ...env,
    },
    stdio: "inherit",
  });
  runningChildren.add(child);

  return new Promise((resolve) => {
    let settled = false;

    function finish(result) {
      if (settled) {
        return;
      }

      settled = true;
      runningChildren.delete(child);
      onResult(result);
      resolve(result);
    }

    child.once("error", (error) => {
      finish({ scriptName, error, status: 1, signal: null });
    });
    child.once("exit", (status, signal) => {
      finish({ scriptName, error: null, status, signal });
    });
  });
}

// Wait for the child exit handlers and Windows taskkill to settle before exiting.
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.once(signal, () => {
    interruptedExitCode = code;
    if (didRequestChildStop) return;
    didRequestChildStop = true;
    stopRunningChildren(signal);
  });
}

console.log("Running release checks in parallel: check, build, audit:dependencies, visual:check (VISUAL_STRICT=1, VISUAL_SKIP_DIFF=0)");
const results = await Promise.all([
  runNpmScript("check", {}, stopSiblingsAfterFailure),
  runNpmScript("build", {}, stopSiblingsAfterFailure),
  runNpmScript("audit:dependencies", {}, stopSiblingsAfterFailure),
  runNpmScript("visual:check", { VISUAL_STRICT: "1", VISUAL_SKIP_DIFF: "0" }, stopSiblingsAfterFailure),
]);

const failedResult = firstFailureResult || results.find(isFailedResult);
if (interruptedExitCode) {
  process.exitCode = interruptedExitCode;
} else if (failedResult) {
  if (failedResult.error) {
    console.error(`${failedResult.scriptName} failed to start:`, failedResult.error);
  } else if (failedResult.signal) {
    console.error(`${failedResult.scriptName} exited from signal ${failedResult.signal}`);
  } else {
    console.error(`${failedResult.scriptName} exited with status ${failedResult.status}`);
  }
  process.exitCode = failedResult.status || 1;
}
