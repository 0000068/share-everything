// Run before styles are applied. The control lives outside the SPA's swap target.
(() => {
  const key = "site:theme";
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  const darkColor = meta?.content;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "theme-toggle";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", "浅色模式");
  button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
    <g class="theme-sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></g>
    <path class="theme-moon" d="M20.8 14.8A9.1 9.1 0 0 1 9.2 3.2a9.1 9.1 0 1 0 11.6 11.6Z"/>
  </svg>`;

  function apply(light) {
    root.dataset.theme = light ? "light" : "dark";
    if (meta) meta.content = light ? "#f8faff" : darkColor;
    button.setAttribute("aria-checked", String(light));
    button.title = light ? "切换到深色模式" : "切换到浅色模式";
  }

  function restore() {
    try {
      apply(localStorage.getItem(key) === "light");
    } catch {
      // Storage may be disabled. Keep the current in-memory choice.
      apply(root.dataset.theme === "light");
    }
  }

  restore();
  button.addEventListener("click", () => {
    apply(root.dataset.theme !== "light");
    try {
      localStorage.setItem(key, root.dataset.theme);
    } catch {
      // Switching must still work for this visit.
    }
  });
  document.addEventListener("DOMContentLoaded", () => document.body.prepend(button), { once: true });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) restore();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) restore();
  });
})();
