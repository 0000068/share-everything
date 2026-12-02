import { assert, loadBrowserScript } from "./harness.mjs";

function createFrameClock(frameCostMs) {
  let now = 0;
  let readingFrameEnd = false;

  return {
    now() {
      if (!readingFrameEnd) {
        readingFrameEnd = true;
        return now;
      }

      readingFrameEnd = false;
      now += frameCostMs;
      return now;
    },
  };
}

function createParticleRuntime({
  width = 1280,
  reducedMotion = false,
  saveData = false,
  hardwareConcurrency = 8,
  deviceMemory = 8,
  frameCostMs = 0.5,
} = {}) {
  const animationFrames = [];
  const canvas = {
    dataset: {},
    style: {},
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width, height: 720 }),
    getContext: () => ({
      clearRect: () => {},
      fillRect: () => {},
      fillStyle: "",
      globalAlpha: 1,
    }),
  };
  const reducedMotionQuery = {
    matches: reducedMotion,
    addEventListener: () => {},
    addListener: () => {},
  };
  let nextFrameId = 1;
  let bodyMutationCallback = null;

  const runtime = loadBrowserScript("js/common.js", {
    window: {
      innerWidth: width,
      innerHeight: 720,
      navigator: {
        hardwareConcurrency,
        deviceMemory,
        connection: {
          saveData,
          addEventListener: () => {},
        },
      },
      SiteUtils: {
        createMediaQueryList: () => reducedMotionQuery,
        isNarrowViewport: () => width <= 768,
      },
      addEventListener: () => {},
      requestAnimationFrame: (callback) => {
        animationFrames.push(callback);
        const frameId = nextFrameId;
        nextFrameId += 1;
        return frameId;
      },
      cancelAnimationFrame: () => {},
    },
    document: {
      readyState: "complete",
      hidden: false,
      body: { dataset: { page: "blog" } },
      documentElement: { clientWidth: width, clientHeight: 720 },
      getElementById: (id) => (id === "particles-canvas" ? canvas : null),
      addEventListener: () => {},
    },
    globals: {
      MutationObserver: class {
        constructor(callback) {
          bodyMutationCallback = callback;
        }
        observe() {}
      },
      performance: createFrameClock(frameCostMs),
    },
  });

  function flushNextFrame(timestamp) {
    const callback = animationFrames.shift();
    assert.equal(typeof callback, "function", "particle runtime should keep a scheduled animation callback");
    callback(timestamp);
  }

  return {
    ...runtime,
    canvas,
    triggerBodyPageMutation() {
      bodyMutationCallback?.();
    },
    flushBootstrap() {
      flushNextFrame(0);
    },
    flushAnimationFrames(count, frameStepMs = 1000 / 60) {
      let timestamp = 0;
      for (let index = 0; index < count; index += 1) {
        timestamp += frameStepMs;
        flushNextFrame(timestamp);
      }
    },
  };
}

export function runParticleRuntimeChecks() {
  const narrowFinePointer = createParticleRuntime({ width: 320 });
  narrowFinePointer.flushBootstrap();
  assert.equal(
    narrowFinePointer.window.ParticlesRuntime.getProfile().reason,
    "narrow-viewport",
    "particle work should stop at narrow widths even when pointer capability is not coarse",
  );
  assert.equal(narrowFinePointer.canvas.dataset.particlesDisabled, "true");

  const reducedMotion = createParticleRuntime({ reducedMotion: true });
  reducedMotion.flushBootstrap();
  assert.equal(reducedMotion.window.ParticlesRuntime.getProfile().reason, "reduced-motion");
  assert.equal(reducedMotion.canvas.style.display, "none");

  const dataSaver = createParticleRuntime({ saveData: true });
  dataSaver.flushBootstrap();
  assert.equal(dataSaver.window.ParticlesRuntime.getProfile().reason, "save-data");
  assert.equal(dataSaver.canvas.dataset.particlesCount, "0");

  const lowHardware = createParticleRuntime({ hardwareConcurrency: 2, deviceMemory: 2 });
  lowHardware.flushBootstrap();

  const slowDesktop = createParticleRuntime({ frameCostMs: 10 });
  slowDesktop.flushBootstrap();
  const initial = slowDesktop.window.ParticlesRuntime.getProfile();
  assert.ok(lowHardware.window.ParticlesRuntime.getProfile().count <= initial.count);
  if (initial.disabled) return;
  slowDesktop.flushAnimationFrames(45);
  const reducedCount = slowDesktop.window.ParticlesRuntime.getProfile().count;
  assert.ok(reducedCount < initial.count);
  slowDesktop.triggerBodyPageMutation();
  slowDesktop.flushAnimationFrames(3);
  assert.equal(slowDesktop.window.ParticlesRuntime.getProfile().count, reducedCount);
}
