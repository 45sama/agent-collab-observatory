(function (ACM) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const DOCK_RESERVE = 64;
  const STAGE_MARGIN = 10;

  const PLANET_SPECS = [
    { id: "models",     title: "模型额度",   tone: "sky",    angle: 206 * Math.PI / 180, periodSec: 72  },
    { id: "topology",   title: "协作路径",   tone: "blue",   angle: 342 * Math.PI / 180, periodSec: 88  },
    { id: "trends",     title: "用量趋势",   tone: "green",  angle: 150 * Math.PI / 180, periodSec: 108 },
    { id: "timeline",   title: "协作时间线", tone: "violet", angle: 24  * Math.PI / 180, periodSec: 128 },
    { id: "directives", title: "指令队列",   tone: "amber",  angle: 312 * Math.PI / 180, periodSec: 150 },
    { id: "settings",   title: "运行设置",   tone: "silver", angle: 124 * Math.PI / 180, periodSec: 176 }
  ];

  const WIN_SPECS = {
    command:        { title: "总控中心",   tone: "amber",  dot: "amber-dot",  prefW: 480, prefH: 480, minW: 320, minH: 260, bodyId: "command" },
    models:         { title: "模型额度",   tone: "sky",    dot: "sky-dot",    prefW: 780, prefH: 430, minW: 340, minH: 260, bodyId: "models" },
    topology:       { title: "协作路径",   tone: "blue",   dot: "blue-dot",   prefW: 700, prefH: 420, minW: 340, minH: 250, bodyId: "topology" },
    trends:         { title: "用量趋势",   tone: "green",  dot: "green-dot",  prefW: 740, prefH: 410, minW: 360, minH: 280, bodyId: "trends" },
    timeline:       { title: "协作时间线", tone: "violet", dot: "violet-dot", prefW: 800, prefH: 540, minW: 380, minH: 300, bodyId: "timeline" },
    directives:     { title: "指令队列",   tone: "amber",  dot: "amber-dot",  prefW: 500, prefH: 520, minW: 320, minH: 280, bodyId: "directives" },
    settings:       { title: "运行设置",   tone: "silver", dot: "silver-dot", prefW: 480, prefH: 500, minW: 320, minH: 280, bodyId: "settings" },
    "event-detail": { title: "事件详情",   tone: "violet", dot: "violet-dot", prefW: 520, prefH: 500, minW: 320, minH: 260, bodyId: null }
  };

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.max(min, Math.min(max, value));
  }

  function createSvgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        el.setAttribute(k, String(attrs[k]));
      });
    }
    return el;
  }

  function seededRandom(seed) {
    let s = seed >>> 0;
    return function () {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function initSolarWindowManager(callbacks) {
    const hooks = callbacks || {};
    const stage = document.getElementById("solar-stage");
    const starCanvas = document.getElementById("starfield-canvas");
    const orbitSvg = document.getElementById("orbit-svg");
    const sunEl = document.getElementById("sun-core");
    const dockHint = document.getElementById("dock-hint");
    const dockItems = document.getElementById("dock-items");
    const dockUtils = document.getElementById("dock-utilities");
    const orbitToggleBtn = document.getElementById("toggle-orbits");
    const orbitToggleLabel = document.getElementById("orbit-toggle-label");

    if (!stage) return null;

    let stageW = Math.max(320, stage.clientWidth || window.innerWidth);
    let stageH = Math.max(320, stage.clientHeight || (window.innerHeight - 52));
    let cx = Math.round(stageW * 0.5);
    let cy = Math.round(stageH * 0.47);
    let topZ = 100;
    let globalPaused = false;
    let reducedMotion = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const openStack = [];
    const windows = Object.create(null);

    /* ======================================================================
       STARFIELD RENDERER
       ====================================================================== */
    const stars = [];
    const rand = seededRandom(20261213);
    const starTintsDark = ["#E8F0FF", "#C6DCFF", "#FFFFFF", "#FFE9C4", "#D8CCFF"];
    for (let i = 0; i < 270; i += 1) {
      const layer = i < 160 ? 0 : i < 245 ? 1 : 2;
      stars.push({
        nx: rand(),
        ny: rand(),
        r: layer === 0 ? 0.55 + rand() * 0.45 : layer === 1 ? 0.95 + rand() * 0.55 : 1.5 + rand() * 0.65,
        baseAlpha: layer === 0 ? 0.25 + rand() * 0.35 : layer === 1 ? 0.45 + rand() * 0.38 : 0.72 + rand() * 0.25,
        phase: rand() * Math.PI * 2,
        freq: 0.4 + rand() * 1.15,
        tint: starTintsDark[Math.floor(rand() * starTintsDark.length)],
        glint: layer === 2 && i % 3 === 0
      });
    }

    function sizeStarCanvas() {
      if (!starCanvas) return;
      const ratio = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      const tw = Math.round(stageW * ratio);
      const th = Math.round(stageH * ratio);
      if (starCanvas.width !== tw) starCanvas.width = tw;
      if (starCanvas.height !== th) starCanvas.height = th;
      const ctx = starCanvas.getContext("2d");
      if (ctx) ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    function drawStarfield(timeSec) {
      if (!starCanvas) return;
      const ctx = starCanvas.getContext("2d");
      if (!ctx) return;
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      ctx.clearRect(0, 0, stageW, stageH);

      // Subtle celestial observatory meridian hairlines
      ctx.save();
      ctx.strokeStyle = isLight ? "rgba(30, 58, 118, 0.055)" : "rgba(154, 184, 236, 0.055)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(cy) + 0.5);
      ctx.lineTo(stageW, Math.round(cy) + 0.5);
      ctx.moveTo(Math.round(cx) + 0.5, 0);
      ctx.lineTo(Math.round(cx) + 0.5, stageH);
      ctx.stroke();
      ctx.restore();

      for (let i = 0; i < stars.length; i += 1) {
        const s = stars[i];
        const twinkle = reducedMotion ? 1 : (0.68 + 0.32 * Math.sin(timeSec * s.freq + s.phase));
        const x = s.nx * stageW;
        const y = s.ny * stageH;
        const alpha = (isLight ? s.baseAlpha * 0.34 : s.baseAlpha) * twinkle;

        ctx.globalAlpha = alpha;
        ctx.fillStyle = isLight ? "#47608E" : s.tint;
        ctx.beginPath();
        ctx.arc(x, y, s.r, 0, Math.PI * 2);
        ctx.fill();

        if (s.glint && !isLight) {
          ctx.globalAlpha = alpha * 0.45;
          ctx.strokeStyle = s.tint;
          ctx.lineWidth = 0.75;
          const arm = s.r * 3.4;
          ctx.beginPath();
          ctx.moveTo(x - arm, y);
          ctx.lineTo(x + arm, y);
          ctx.moveTo(x, y - arm);
          ctx.lineTo(x, y + arm);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    /* ======================================================================
       ELLIPTICAL ORBITS & PLANET POSITIONS
       ====================================================================== */
    const planets = PLANET_SPECS.map(function (spec, idx) {
      const el = document.getElementById("planet-" + spec.id);
      const orbitEl = createSvgEl("ellipse", {
        class: "orbit-track tone-" + spec.tone + (idx === 5 ? " orbit-dashed" : ""),
        cx: cx,
        cy: cy,
        rx: 150 + idx * 70,
        ry: 90 + idx * 38
      });
      if (orbitSvg) orbitSvg.appendChild(orbitEl);

      return {
        id: spec.id,
        title: spec.title,
        tone: spec.tone,
        index: idx,
        el: el,
        orbitEl: orbitEl,
        angle: spec.angle,
        speed: (Math.PI * 2) / spec.periodSec,
        rx: 180 + idx * 65,
        ry: 100 + idx * 36,
        x: cx,
        y: cy,
        hoverPaused: false
      };
    });

    function layoutSolarGeometry() {
      stageW = Math.max(320, stage.clientWidth || window.innerWidth);
      stageH = Math.max(320, stage.clientHeight || (window.innerHeight - 52));

      const topSafe = 66;
      const bottomSafe = 114;
      const sideSafe = Math.min(86, Math.max(54, stageW * 0.08));
      const availW = Math.max(200, stageW - sideSafe * 2);
      const availH = Math.max(160, stageH - topSafe - bottomSafe);

      cx = Math.round(stageW * 0.5);
      cy = Math.round(topSafe + availH * 0.5);

      if (sunEl) {
        sunEl.style.left = cx + "px";
        sunEl.style.top = cy + "px";
      }

      if (orbitSvg) {
        orbitSvg.setAttribute("viewBox", "0 0 " + stageW + " " + stageH);
      }

      const rxMin = clamp(availW * 0.165, 96, 178);
      const rxMax = Math.max(rxMin + 56, Math.min(640, availW * 0.5));
      const ryMin = clamp(availH * 0.205, 68, 108);
      const ryMaxRaw = Math.max(ryMin + 44, Math.min(318, availH * 0.5 - 6));

      planets.forEach(function (p, i) {
        const t = planets.length > 1 ? i / (planets.length - 1) : 0;
        p.rx = rxMin + (rxMax - rxMin) * t;
        p.ry = Math.min(ryMin + (ryMaxRaw - ryMin) * t, p.rx * 0.82);
        if (p.orbitEl) {
          p.orbitEl.setAttribute("cx", cx.toFixed(1));
          p.orbitEl.setAttribute("cy", cy.toFixed(1));
          p.orbitEl.setAttribute("rx", p.rx.toFixed(1));
          p.orbitEl.setAttribute("ry", p.ry.toFixed(1));
        }
      });

      sizeStarCanvas();
      positionPlanets();
      clampAllWindows();
    }

    function positionPlanets() {
      planets.forEach(function (p) {
        const cosA = Math.cos(p.angle);
        const sinA = Math.sin(p.angle);
        p.x = cx + p.rx * cosA;
        p.y = cy + p.ry * sinA;
        if (!p.el) return;
        // Subtle 3D orbital foreshortening: foreground (sin > 0) slightly larger, background slightly softer
        const depth = 0.94 + (sinA + 1) * 0.055;
        const zDepth = sinA >= 0 ? 14 + p.index : 5 + p.index;
        p.el.style.transform = "translate3d(" + p.x.toFixed(2) + "px, " + p.y.toFixed(2) + "px, 0) translate(-50%, -50%) scale(" + depth.toFixed(3) + ")";
        p.el.style.zIndex = String(p.hoverPaused ? 24 : zDepth);
      });
    }

    function bindPlanetHover(p) {
      if (!p.el) return;
      const pauseThis = function () {
        p.hoverPaused = true;
        p.el.classList.add("is-hovered");
        if (p.orbitEl) p.orbitEl.classList.add("is-hovered");
        p.el.style.zIndex = "24";
      };
      const resumeThis = function () {
        p.hoverPaused = false;
        p.el.classList.remove("is-hovered");
        if (p.orbitEl) p.orbitEl.classList.remove("is-hovered");
      };
      p.el.addEventListener("pointerenter", pauseThis);
      p.el.addEventListener("pointerleave", resumeThis);
      p.el.addEventListener("focusin", pauseThis);
      p.el.addEventListener("focusout", resumeThis);
      p.el.addEventListener("click", function () {
        openWindow(p.id, { anchorPlanet: p });
      });
    }

    planets.forEach(bindPlanetHover);

    if (sunEl) {
      sunEl.addEventListener("click", function () {
        openWindow("command");
      });
    }

    /* ======================================================================
       MULTI-WINDOW MANAGEMENT
       ====================================================================== */
    function maxStageBounds() {
      return {
        maxW: Math.max(220, stageW - STAGE_MARGIN * 2),
        maxH: Math.max(160, stageH - DOCK_RESERVE - STAGE_MARGIN)
      };
    }

    function applyWindowRect(win) {
      win.el.style.left = Math.round(win.x) + "px";
      win.el.style.top = Math.round(win.y) + "px";
      win.el.style.width = Math.round(win.w) + "px";
      win.el.style.height = Math.round(win.h) + "px";
    }

    function clampRect(rect, minW, minH) {
      const bounds = maxStageBounds();
      const effMinW = Math.min(minW, bounds.maxW);
      const effMinH = Math.min(minH, bounds.maxH);
      const w = clamp(rect.w, effMinW, bounds.maxW);
      const h = clamp(rect.h, effMinH, bounds.maxH);
      const x = clamp(rect.x, STAGE_MARGIN, Math.max(STAGE_MARGIN, stageW - w - STAGE_MARGIN));
      const y = clamp(rect.y, STAGE_MARGIN, Math.max(STAGE_MARGIN, stageH - DOCK_RESERVE - h));
      return { x: x, y: y, w: w, h: h };
    }

    function clampWindow(win) {
      const spec = WIN_SPECS[win.id];
      const prevW = win.w;
      const prevH = win.h;
      if (win.maximized) {
        const bounds = maxStageBounds();
        win.x = STAGE_MARGIN;
        win.y = STAGE_MARGIN;
        win.w = bounds.maxW;
        win.h = bounds.maxH;
        if (win.restoreRect) {
          win.restoreRect = clampRect(win.restoreRect, spec.minW, spec.minH);
        }
      } else {
        const next = clampRect(win, spec.minW, spec.minH);
        win.x = next.x;
        win.y = next.y;
        win.w = next.w;
        win.h = next.h;
      }
      applyWindowRect(win);
      if (win.state === "open" && (Math.abs(prevW - win.w) > 1 || Math.abs(prevH - win.h) > 1)) {
        if (typeof hooks.onResize === "function") hooks.onResize(win.id);
      }
    }

    function clampAllWindows() {
      Object.keys(windows).forEach(function (id) {
        const win = windows[id];
        if (win.state !== "closed") clampWindow(win);
      });
    }

    function saveWindowScrolls(win) {
      const targets = [win.bodyEl];
      win.el.querySelectorAll(".timeline-list, .queue-list, .drawer-content").forEach(function (node) {
        if (node !== win.bodyEl) targets.push(node);
      });
      win.savedScrolls = targets.filter(Boolean).map(function (node) {
        return { el: node, top: node.scrollTop, left: node.scrollLeft };
      });
    }

    function restoreWindowScrolls(win) {
      if (!win.savedScrolls || !win.savedScrolls.length) return;
      const applyNow = function () {
        win.savedScrolls.forEach(function (entry) {
          if (entry.el && document.contains(entry.el)) {
            entry.el.scrollTop = entry.top;
            entry.el.scrollLeft = entry.left;
          }
        });
      };
      applyNow();
      window.requestAnimationFrame(applyNow);
    }

    function computePlanetAnchorRect(id, anchorPlanet) {
      const spec = WIN_SPECS[id];
      const bounds = maxStageBounds();
      const w = Math.min(spec.prefW, bounds.maxW);
      const h = Math.min(spec.prefH, bounds.maxH);
      let x;
      let y;

      const planet = anchorPlanet || planets.find(function (p) { return p.id === id; });
      if (planet) {
        if (planet.x <= stageW * 0.5) {
          x = planet.x + 48;
        } else {
          x = planet.x - w - 48;
        }
        y = planet.y - Math.round(h * 0.36);
      } else if (id === "event-detail" && windows.timeline && windows.timeline.state === "open") {
        x = windows.timeline.x + 42;
        y = windows.timeline.y + 34;
      } else {
        x = Math.round((stageW - w) * 0.5);
        y = Math.round((stageH - DOCK_RESERVE - h) * 0.5);
      }

      let candidate = clampRect({ x: x, y: y, w: w, h: h }, spec.minW, spec.minH);

      // Cascade offset to avoid complete overlap with any visible non-maximized window
      const visible = openStack.map(function (wid) { return windows[wid]; }).filter(function (wObj) {
        return wObj && wObj.state === "open" && !wObj.maximized && wObj.id !== id;
      });
      const maxX = Math.max(STAGE_MARGIN, stageW - candidate.w - STAGE_MARGIN);
      const maxY = Math.max(STAGE_MARGIN, stageH - DOCK_RESERVE - candidate.h);

      for (let attempt = 0; attempt < 14; attempt += 1) {
        const collides = visible.some(function (other) {
          return Math.abs(other.x - candidate.x) < 28 && Math.abs(other.y - candidate.y) < 28;
        });
        if (!collides) break;
        let nx = candidate.x + 34;
        let ny = candidate.y + 30;
        if (nx > maxX) nx = STAGE_MARGIN + 18 + ((attempt + 1) % 4) * 28;
        if (ny > maxY) ny = STAGE_MARGIN + 18 + ((attempt + 1) % 4) * 24;
        candidate = clampRect({ x: nx, y: ny, w: candidate.w, h: candidate.h }, spec.minW, spec.minH);
      }

      return candidate;
    }

    function syncFocusedClasses() {
      const topId = openStack.length ? openStack[openStack.length - 1] : null;
      Object.keys(windows).forEach(function (id) {
        const win = windows[id];
        win.el.classList.toggle("is-focused", win.state === "open" && id === topId);
      });
      renderDock();
    }

    function syncCelestialBadges() {
      const allIds = ["command"].concat(PLANET_SPECS.map(function (p) { return p.id; }));
      allIds.forEach(function (id) {
        const win = windows[id];
        if (!win) return;
        const isOpen = win.state === "open";
        const isMin = win.state === "minimized";

        const pill = document.getElementById("state-pill-" + id);
        if (pill) {
          pill.classList.toggle("hidden", !isOpen && !isMin);
          pill.classList.toggle("is-minimized", isMin);
          pill.textContent = isMin ? "已打开 · 最小化" : "已打开";
        }

        if (id === "command") {
          if (sunEl) {
            sunEl.classList.toggle("is-open", isOpen || isMin);
            sunEl.classList.toggle("is-minimized", isMin);
          }
          const cmdBtn = document.getElementById("toggle-command");
          if (cmdBtn) cmdBtn.classList.toggle("is-active", isOpen);
        } else {
          const p = planets.find(function (item) { return item.id === id; });
          if (p) {
            if (p.el) {
              p.el.classList.toggle("is-open", isOpen);
              p.el.classList.toggle("is-minimized", isMin);
            }
            if (p.orbitEl) {
              p.orbitEl.classList.toggle("is-open", isOpen || isMin);
            }
          }
          const matrixState = document.getElementById("matrix-state-" + id);
          const matrixTile = matrixState ? matrixState.closest(".matrix-tile") : null;
          if (matrixState) {
            matrixState.textContent = isOpen ? "已打开" : isMin ? "已最小化" : "未打开";
          }
          if (matrixTile) {
            matrixTile.classList.toggle("is-open", isOpen);
            matrixTile.classList.toggle("is-minimized", isMin);
          }
        }
      });
    }

    function renderDock() {
      if (!dockHint || !dockItems || !dockUtils) return;
      const alive = Object.keys(windows).map(function (id) { return windows[id]; }).filter(function (win) {
        return win.state === "open" || win.state === "minimized";
      });
      const hasAny = alive.length > 0;
      dockHint.classList.toggle("hidden", hasAny);
      dockItems.classList.toggle("hidden", !hasAny);
      dockUtils.classList.toggle("hidden", !hasAny);
      if (!hasAny) return;

      const topId = openStack.length ? openStack[openStack.length - 1] : null;
      ACM.clear(dockItems);
      alive.forEach(function (win) {
        const spec = WIN_SPECS[win.id];
        const isMin = win.state === "minimized";
        const isTop = win.state === "open" && win.id === topId;
        const btn = ACM.el("button", {
          type: "button",
          className: "dock-pill" + (isTop ? " is-focused" : "") + (isMin ? " is-minimized" : ""),
          title: isMin ? "点击还原 " + spec.title : isTop ? "点击最小化 " + spec.title : "点击置顶 " + spec.title,
          on: {
            click: function () {
              if (win.state === "minimized") {
                restoreMinimized(win.id);
              } else if (openStack[openStack.length - 1] === win.id) {
                minimizeWindow(win.id);
              } else {
                focusWindow(win.id);
              }
            }
          }
        },
          ACM.el("i", { className: "agent-dot " + spec.dot, "aria-hidden": "true" }),
          ACM.el("span", {}, spec.title),
          isMin ? ACM.el("span", { className: "dock-pill-tag" }, "最小化") : null
        );
        dockItems.appendChild(btn);
      });
    }

    function focusWindow(id) {
      const win = windows[id];
      if (!win || win.state !== "open") return;
      const idx = openStack.indexOf(id);
      if (idx >= 0) openStack.splice(idx, 1);
      openStack.push(id);
      topZ += 1;
      win.zIndex = topZ;
      win.el.style.zIndex = String(topZ);
      syncFocusedClasses();
    }

    function pulseWindow(win) {
      win.el.classList.remove("is-pulsing");
      void win.el.offsetWidth;
      win.el.classList.add("is-pulsing");
      window.setTimeout(function () { win.el.classList.remove("is-pulsing"); }, 380);
    }

    function restoreMinimized(id) {
      const win = windows[id];
      if (!win || win.state !== "minimized") return;
      win.state = "open";
      win.el.classList.remove("hidden");
      clampWindow(win);
      focusWindow(id);
      restoreWindowScrolls(win);
      syncCelestialBadges();
      if (typeof hooks.onShow === "function") hooks.onShow(id);
    }

    function openWindow(id, opts) {
      const win = windows[id];
      if (!win) return;
      const options = opts || {};

      if (win.state === "minimized") {
        restoreMinimized(id);
        return;
      }
      if (win.state === "open") {
        focusWindow(id);
        if (!options.silent) pulseWindow(win);
        return;
      }

      const rect = computePlanetAnchorRect(id, options.anchorPlanet);
      win.x = rect.x;
      win.y = rect.y;
      win.w = rect.w;
      win.h = rect.h;
      win.maximized = false;
      win.restoreRect = null;
      win.el.classList.remove("is-maximized");
      if (win.maxBtn) {
        win.maxBtn.textContent = "□";
        win.maxBtn.title = "最大化";
      }

      win.state = "open";
      applyWindowRect(win);
      win.el.classList.remove("hidden");
      focusWindow(id);
      syncCelestialBadges();
      if (typeof hooks.onShow === "function") hooks.onShow(id);
    }

    function minimizeWindow(id) {
      const win = windows[id];
      if (!win || win.state !== "open") return;
      saveWindowScrolls(win);
      win.state = "minimized";
      win.el.classList.add("hidden");
      const idx = openStack.indexOf(id);
      if (idx >= 0) openStack.splice(idx, 1);
      syncFocusedClasses();
      syncCelestialBadges();
    }

    function toggleMaximize(id) {
      const win = windows[id];
      if (!win || win.state !== "open") return;
      focusWindow(id);
      const spec = WIN_SPECS[id];
      if (!win.maximized) {
        win.restoreRect = { x: win.x, y: win.y, w: win.w, h: win.h };
        win.maximized = true;
        win.el.classList.add("is-maximized");
        if (win.maxBtn) {
          win.maxBtn.textContent = "❐";
          win.maxBtn.title = "还原窗口";
        }
        clampWindow(win);
      } else {
        win.maximized = false;
        win.el.classList.remove("is-maximized");
        if (win.maxBtn) {
          win.maxBtn.textContent = "□";
          win.maxBtn.title = "最大化";
        }
        const restored = win.restoreRect
          ? clampRect(win.restoreRect, spec.minW, spec.minH)
          : computePlanetAnchorRect(id);
        win.x = restored.x;
        win.y = restored.y;
        win.w = restored.w;
        win.h = restored.h;
        win.restoreRect = null;
        applyWindowRect(win);
        if (typeof hooks.onResize === "function") hooks.onResize(id);
      }
    }

    function closeWindow(id) {
      const win = windows[id];
      if (!win || win.state === "closed") return;
      win.state = "closed";
      win.maximized = false;
      win.restoreRect = null;
      win.savedScrolls = [];
      win.el.classList.add("hidden");
      win.el.classList.remove("is-maximized", "is-focused");
      if (win.maxBtn) {
        win.maxBtn.textContent = "□";
        win.maxBtn.title = "最大化";
      }
      const idx = openStack.indexOf(id);
      if (idx >= 0) openStack.splice(idx, 1);
      syncFocusedClasses();
      syncCelestialBadges();
      if (typeof hooks.onClose === "function") hooks.onClose(id);
    }

    function closeTopWindow() {
      if (!openStack.length) return false;
      const topId = openStack[openStack.length - 1];
      closeWindow(topId);
      return true;
    }

    function cascadeVisibleWindows() {
      const visibleIds = openStack.slice();
      visibleIds.forEach(function (id, index) {
        const win = windows[id];
        if (!win) return;
        const spec = WIN_SPECS[id];
        win.maximized = false;
        win.restoreRect = null;
        win.el.classList.remove("is-maximized");
        if (win.maxBtn) {
          win.maxBtn.textContent = "□";
          win.maxBtn.title = "最大化";
        }
        const bounds = maxStageBounds();
        const w = Math.min(spec.prefW, bounds.maxW);
        const h = Math.min(spec.prefH, bounds.maxH);
        const stepX = 28 + (index % 6) * 34;
        const stepY = 22 + (index % 6) * 30;
        const clamped = clampRect({ x: stepX, y: stepY, w: w, h: h }, spec.minW, spec.minH);
        win.x = clamped.x;
        win.y = clamped.y;
        win.w = clamped.w;
        win.h = clamped.h;
        applyWindowRect(win);
        if (typeof hooks.onResize === "function") hooks.onResize(id);
      });
    }

    function minimizeAllWindows() {
      openStack.slice().forEach(function (id) { minimizeWindow(id); });
    }

    function closeAllWindows() {
      Object.keys(windows).forEach(function (id) {
        if (windows[id].state !== "closed") closeWindow(id);
      });
    }

    /* ======================================================================
       DRAG & RESIZE INTERACTION BINDING
       ====================================================================== */
    function bindWindow(id) {
      const el = document.getElementById("win-" + id);
      if (!el) return;
      const titlebar = el.querySelector(".win-titlebar");
      const bodyEl = el.querySelector(".win-body");
      const maxBtn = el.querySelector('[data-win-action="maximize"]');

      const win = {
        id: id,
        el: el,
        titlebarEl: titlebar,
        bodyEl: bodyEl,
        maxBtn: maxBtn,
        state: "closed",
        maximized: false,
        x: 24,
        y: 24,
        w: WIN_SPECS[id].prefW,
        h: WIN_SPECS[id].prefH,
        restoreRect: null,
        savedScrolls: [],
        zIndex: 100
      };
      windows[id] = win;

      // Capture-phase click anywhere inside window brings it to front immediately
      el.addEventListener("pointerdown", function () {
        if (win.state === "open") focusWindow(id);
      }, true);

      // Titlebar controls (minimize / maximize / close)
      el.querySelectorAll("[data-win-action]").forEach(function (btn) {
        btn.addEventListener("click", function (event) {
          event.stopPropagation();
          const action = btn.dataset.winAction;
          if (action === "minimize") minimizeWindow(id);
          else if (action === "maximize") toggleMaximize(id);
          else if (action === "close") closeWindow(id);
        });
      });

      // Titlebar double-click maximize / restore
      if (titlebar) {
        titlebar.addEventListener("dblclick", function (event) {
          if (event.target.closest(".win-controls") || event.target.closest("button")) return;
          toggleMaximize(id);
        });

        // Titlebar pointer drag
        let dragState = null;
        titlebar.addEventListener("pointerdown", function (event) {
          if (event.button !== 0) return;
          if (event.target.closest(".win-controls") || event.target.closest("button")) return;
          focusWindow(id);
          dragState = {
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            origX: win.x,
            origY: win.y,
            wasMaximized: win.maximized,
            moved: false
          };
          try { titlebar.setPointerCapture(event.pointerId); } catch (err) { }
        });

        titlebar.addEventListener("pointermove", function (event) {
          if (!dragState || event.pointerId !== dragState.pointerId) return;
          const dx = event.clientX - dragState.startClientX;
          const dy = event.clientY - dragState.startClientY;

          if (!dragState.moved && Math.hypot(dx, dy) < 4) return;
          if (!dragState.moved) {
            dragState.moved = true;
            win.el.classList.add("is-dragging");
            if (dragState.wasMaximized && win.maximized) {
              const stageRect = stage.getBoundingClientRect();
              const ratio = clamp((event.clientX - stageRect.left) / Math.max(1, stageW), 0.15, 0.85);
              toggleMaximize(id);
              dragState.origX = clamp(event.clientX - stageRect.left - win.w * ratio, STAGE_MARGIN, Math.max(STAGE_MARGIN, stageW - win.w - STAGE_MARGIN));
              dragState.origY = STAGE_MARGIN;
              dragState.startClientX = event.clientX;
              dragState.startClientY = event.clientY;
            }
          }

          const nextX = dragState.origX + (event.clientX - dragState.startClientX);
          const nextY = dragState.origY + (event.clientY - dragState.startClientY);
          const maxX = Math.max(STAGE_MARGIN, stageW - win.w - STAGE_MARGIN);
          const maxY = Math.max(STAGE_MARGIN, stageH - DOCK_RESERVE - win.h);
          win.x = clamp(nextX, STAGE_MARGIN, maxX);
          win.y = clamp(nextY, STAGE_MARGIN, maxY);
          applyWindowRect(win);
        });

        const endDrag = function (event) {
          if (!dragState || event.pointerId !== dragState.pointerId) return;
          try { titlebar.releasePointerCapture(event.pointerId); } catch (err) { }
          win.el.classList.remove("is-dragging");
          dragState = null;
        };
        titlebar.addEventListener("pointerup", endDrag);
        titlebar.addEventListener("pointercancel", endDrag);
      }

      // Edge / corner resize handles
      el.querySelectorAll("[data-resize-handle]").forEach(function (handle) {
        let resState = null;
        const dir = handle.dataset.resizeHandle;
        handle.addEventListener("pointerdown", function (event) {
          if (event.button !== 0 || win.maximized) return;
          event.stopPropagation();
          focusWindow(id);
          resState = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            origW: win.w,
            origH: win.h
          };
          win.el.classList.add("is-resizing");
          try { handle.setPointerCapture(event.pointerId); } catch (err) { }
        });

        handle.addEventListener("pointermove", function (event) {
          if (!resState || event.pointerId !== resState.pointerId) return;
          const spec = WIN_SPECS[id];
          const maxW = Math.max(spec.minW, stageW - win.x - STAGE_MARGIN);
          const maxH = Math.max(spec.minH, stageH - DOCK_RESERVE - win.y);
          if (dir === "e" || dir === "se") {
            win.w = clamp(resState.origW + (event.clientX - resState.startX), Math.min(spec.minW, maxW), maxW);
          }
          if (dir === "s" || dir === "se") {
            win.h = clamp(resState.origH + (event.clientY - resState.startY), Math.min(spec.minH, maxH), maxH);
          }
          applyWindowRect(win);
          if (typeof hooks.onResize === "function") hooks.onResize(id);
        });

        const endResize = function (event) {
          if (!resState || event.pointerId !== resState.pointerId) return;
          try { handle.releasePointerCapture(event.pointerId); } catch (err) { }
          win.el.classList.remove("is-resizing");
          resState = null;
          if (typeof hooks.onResize === "function") hooks.onResize(id);
        };
        handle.addEventListener("pointerup", endResize);
        handle.addEventListener("pointercancel", endResize);
      });
    }

    Object.keys(WIN_SPECS).forEach(bindWindow);

    // Command Center Module Matrix quick openers
    document.querySelectorAll("[data-open-win]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        openWindow(btn.dataset.openWin);
      });
    });

    // Topbar Command Core shortcut & Orbit pause/resume toggle
    const toggleCommandBtn = document.getElementById("toggle-command");
    if (toggleCommandBtn) {
      toggleCommandBtn.addEventListener("click", function () {
        const win = windows.command;
        if (!win) return;
        if (win.state === "open" && openStack[openStack.length - 1] === "command") {
          minimizeWindow("command");
        } else {
          openWindow("command");
        }
      });
    }

    function setGlobalOrbitPaused(paused) {
      globalPaused = Boolean(paused);
      if (orbitToggleBtn) {
        orbitToggleBtn.setAttribute("aria-pressed", String(globalPaused));
        orbitToggleBtn.title = globalPaused ? "恢复行星公转" : "暂停行星公转";
      }
      if (orbitToggleLabel) {
        orbitToggleLabel.textContent = globalPaused ? "已暂停" : "公转中";
      }
    }

    if (orbitToggleBtn) {
      orbitToggleBtn.addEventListener("click", function () {
        setGlobalOrbitPaused(!globalPaused);
      });
    }

    // Dock utility actions
    const cascadeBtn = document.getElementById("dock-cascade");
    const minAllBtn = document.getElementById("dock-min-all");
    const closeAllBtn = document.getElementById("dock-close-all");
    if (cascadeBtn) cascadeBtn.addEventListener("click", cascadeVisibleWindows);
    if (minAllBtn) minAllBtn.addEventListener("click", minimizeAllWindows);
    if (closeAllBtn) closeAllBtn.addEventListener("click", closeAllWindows);

    /* ======================================================================
       MAIN ANIMATION LOOP & RESIZE OBSERVER
       ====================================================================== */
    let lastTs = 0;
    let starTick = 0;
    function frame(ts) {
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;

      if (!document.hidden) {
        if (!globalPaused && !reducedMotion) {
          planets.forEach(function (p) {
            if (!p.hoverPaused) {
              p.angle = (p.angle + p.speed * dt) % (Math.PI * 2);
            }
          });
          positionPlanets();
        }
        // Starfield twinkle at ~24fps to keep CPU whisper-quiet
        starTick += dt;
        if (starTick >= 0.042) {
          starTick = 0;
          drawStarfield(ts / 1000);
        }
      }
      window.requestAnimationFrame(frame);
    }

    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(function () {
        layoutSolarGeometry();
        drawStarfield(performance.now() / 1000);
      });
      ro.observe(stage);
    } else {
      window.addEventListener("resize", function () {
        layoutSolarGeometry();
        drawStarfield(performance.now() / 1000);
      }, { passive: true });
    }

    layoutSolarGeometry();
    drawStarfield(0);
    syncCelestialBadges();
    renderDock();
    window.requestAnimationFrame(frame);

    return {
      open: openWindow,
      close: closeWindow,
      minimize: minimizeWindow,
      restore: restoreMinimized,
      focus: focusWindow,
      toggleMaximize: toggleMaximize,
      closeTop: closeTopWindow,
      cascade: cascadeVisibleWindows,
      isOpen: function (id) { return Boolean(windows[id] && windows[id].state === "open"); },
      getState: function (id) { return windows[id] ? windows[id].state : "closed"; },
      getTopId: function () { return openStack.length ? openStack[openStack.length - 1] : null; },
      redrawStars: function () { drawStarfield(performance.now() / 1000); },
      setPaused: setGlobalOrbitPaused
    };
  }

  ACM.initSolarWM = initSolarWindowManager;
})(window.ACM);
