(() => {
  if (globalThis.IeltsFloating) return;

  let current;

  function setOpen(open, moveFocus = false) {
    const { frame, toggle, handle } = current;
    frame.hidden = !open;
    handle.hidden = !open;
    toggle.textContent = open ? "收起" : "题目";
    toggle.setAttribute("aria-expanded", String(open));
    if (moveFocus) (open ? frame : toggle).focus({ preventScroll: true });
  }

  function flip() {
    setOpen(current.frame.hidden, true);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !current || message?.id !== current.id) return;
    switch (message.type) {
      case "ielts-floating-ready":
        current.finish(true);
        break;
      case "ielts-floating-toggle":
        flip();
        break;
      case "ielts-floating-hide":
        setOpen(false, true);
        break;
      case "ielts-floating-show":
        setOpen(true);
        break;
      default:
        return;
    }
    reply(true);
  });

  document.addEventListener("keydown", event => {
    if (!current?.host.isConnected || !current.ready || event.repeat) return;
    const shortcut = event.code === "KeyY" && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
    if (!shortcut && !(event.key === "Escape" && !current.frame.hidden)) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(current.frame.hidden);
  }, true);

  globalThis.IeltsFloating = {
    mount(id, open = false) {
      if (current?.id === id && current.host.isConnected) {
        setOpen(open);
        return current.loaded;
      }
      if (current) current.finish(false);

      const host = document.createElement("div");
      host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
      const shadow = host.attachShadow({ mode: "open" });
      const style = new CSSStyleSheet();
      style.replaceSync(`
        :host { font: 13px/1.4 system-ui, sans-serif; color-scheme: light; }
        [hidden] { display: none !important; }
        .dock { position: absolute; right: 12px; bottom: 12px; display: grid; justify-items: end; gap: 6px;
          width: min(420px, calc(100vw - 24px)); }
        .dock[data-side='left'] { left: 12px; right: auto; justify-items: start; }
        .controls { display: flex; gap: 3px; padding: 3px; border: 1px solid #aabbd2; border-radius: 8px;
          background: #f7faff; box-shadow: 0 2px 10px #19233824; pointer-events: auto; }
        button { padding: 5px 10px; min-height: 32px; border: 1px solid transparent; border-radius: 5px;
          color: #fff; background: #214f91; font: inherit; font-weight: 650; cursor: pointer; }
        button:hover { background: #173f7c; }
        button:focus-visible { outline: 2px solid #2968c3; outline-offset: 2px; }
        .move { color: #24466e; background: #f7faff; cursor: grab; touch-action: none; }
        .move:hover { background: #e2ebf9; }
        .move:active { cursor: grabbing; }
        iframe { box-sizing: border-box; width: 100%; height: min(580px, max(0px, calc(100vh - 82px)));
          border: 1px solid #aabbd2; border-radius: 9px; background: #f3f6fb;
          box-shadow: 0 8px 32px #19233832; pointer-events: auto; }
      `);
      shadow.adoptedStyleSheets = [style];
      const dock = document.createElement("aside");
      dock.className = "dock";
      dock.setAttribute("aria-label", "IELTS 浮窗答题");
      const controls = document.createElement("div");
      controls.className = "controls";
      const handle = document.createElement("button");
      handle.className = "move";
      handle.type = "button";
      handle.textContent = "移动";
      handle.title = "拖动或点击，切换浮窗左右位置";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.setAttribute("aria-controls", "ielts-floating-frame");
      toggle.setAttribute("aria-keyshortcuts", "Control+Shift+Y Meta+Shift+Y");
      toggle.title = "Ctrl + Shift + Y 展开或收起题目";
      toggle.addEventListener("click", flip);
      const frame = document.createElement("iframe");
      frame.id = "ielts-floating-frame";
      frame.title = "IELTS 浮窗题目";
      controls.append(handle, toggle);
      dock.append(controls, frame);
      shadow.append(dock);
      installDrag(dock, handle);

      const state = { id, host, frame, toggle, handle, ready: false };
      current = state;
      state.loaded = new Promise(resolve => {
        const timeout = setTimeout(() => state.finish(false), 3500);
        state.finish = ready => {
          clearTimeout(timeout);
          state.ready = ready;
          if (!ready) {
            host.remove();
            if (current === state) current = null;
          }
          resolve(ready);
        };
      });
      setOpen(open);
      frame.src = chrome.runtime.getURL(`ielts-practice.html?id=${id}&floating=1`);
      document.documentElement.append(host);
      return state.loaded;
    }
  };

  function installDrag(dock, handle) {
    let start;
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      start = { x: event.clientX, left: dock.getBoundingClientRect().left };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", event => {
      if (!start || Math.abs(event.clientX - start.x) < 6) return;
      const maxLeft = Math.max(12, innerWidth - dock.offsetWidth - 12);
      dock.style.left = `${Math.min(maxLeft, Math.max(12, start.left + event.clientX - start.x))}px`;
      dock.style.right = "auto";
    });
    handle.addEventListener("pointerup", event => {
      if (!start) return;
      if (dock.style.left) dock.dataset.side = event.clientX < innerWidth / 2 ? "left" : "right";
      dock.style.left = dock.style.right = "";
    });
    handle.addEventListener("pointercancel", () => {
      start = null;
      dock.style.left = dock.style.right = "";
    });
    handle.addEventListener("click", event => {
      if (!start || Math.abs(event.clientX - start.x) < 6 || event.detail === 0) {
        dock.dataset.side = dock.dataset.side === "left" ? "right" : "left";
      }
      start = null;
    });
  }
})();
