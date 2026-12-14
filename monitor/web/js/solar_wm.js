(function (ACM) {
  "use strict";

  const DOCK_RESERVE = 64;
  const STAGE_MARGIN = 10;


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
    const stageOverlay = stage ? stage.querySelector(".stage-overlay-top") : null;
    const starCanvas = document.getElementById("starfield-canvas");
    const backCanvas = document.getElementById("cosmos-back-canvas");
    const frontCanvas = document.getElementById("cosmos-front-canvas");
    const coreCanvas = document.getElementById("core-3d-canvas");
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
    const pitch = 0.48;
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    let fov = clamp(stageW * 0.78, 720, 1140);
    let camDist = fov * 1.32;
    let maxOrbitZ = 1;
    let gatePaused = false;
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
    for (let i = 0; i < 240; i += 1) {
      const layer = i < 140 ? 0 : i < 220 ? 1 : 2;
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
       SHARED 3D CAMERA, ORBITS, PLANETS & CELESTIAL CANVAS RENDERERS
       ====================================================================== */
    const backCtx = backCanvas ? backCanvas.getContext("2d") : null;
    const frontCtx = frontCanvas ? frontCanvas.getContext("2d") : null;
    const coreCtx = coreCanvas ? coreCanvas.getContext("2d") : null;
    const PLANET_COLORS = {
      sky: [88, 180, 245],
      blue: [104, 152, 248],
      green: [62, 207, 142],
      violet: [167, 139, 250],
      amber: [245, 185, 66],
      silver: [169, 184, 208]
    };
    const PLANET_SPECS = [
      { id: "models", title: "模型额度", tone: "sky", angle: 215 * Math.PI / 180, periodSec: 72 },
      { id: "topology", title: "协作路径", tone: "blue", angle: 335 * Math.PI / 180, periodSec: 88 },
      { id: "trends", title: "用量趋势", tone: "green", angle: 148 * Math.PI / 180, periodSec: 108 },
      { id: "timeline", title: "协作时间线", tone: "violet", angle: 30 * Math.PI / 180, periodSec: 128 },
      { id: "directives", title: "指令队列", tone: "amber", angle: 296 * Math.PI / 180, periodSec: 150 },
      { id: "settings", title: "运行设置", tone: "silver", angle: 112 * Math.PI / 180, periodSec: 176 }
    ];
    const planets = PLANET_SPECS.map(function (spec, idx) {
      const el = document.getElementById("planet-" + spec.id);
      return {
        id: spec.id,
        title: spec.title,
        tone: spec.tone,
        index: idx,
        el: el,
        orbAnchor: el ? el.querySelector(".planet-orb-anchor") : null,
        cardEl: el ? el.querySelector(".planet-card-float") : null,
        angle: spec.angle,
        speed: (Math.PI * 2) / spec.periodSec,
        rx3d: 120 + idx * 60,
        rz3d: (120 + idx * 60) * 0.86,
        x: cx,
        y: cy,
        depth: 0.5,
        hoverPaused: false,
        motionLevel: 1,
        orbitMotion: 1,
        cometAngle: rand() * Math.PI * 2,
        particles: Array.from({ length: 15 }, function () {
          return { angle: rand() * Math.PI * 2, speed: 0.035 + rand() * 0.045, phase: rand() * Math.PI * 2 };
        })
      };
    });

    function project3D(X, Y, Z) {
      // Camera looks DOWN onto the Y=0 orbital disk: +Z is near/foreground (bottom of screen, wider & brighter), -Z is far/background (top of screen, narrower & dimmer).
      const yRot = Y * cosPitch + Z * sinPitch;
      const zRot = -Y * sinPitch + Z * cosPitch;
      const scale = fov / Math.max(120, camDist - zRot);
      const depth = clamp((zRot + maxOrbitZ) / (2 * maxOrbitZ), 0, 1);
      return { sx: cx + X * scale, sy: cy + yRot * scale, zRot: zRot, scale: scale, depth: depth };
    }

    function sizeCanvas(canvas, width, height) {
      if (!canvas) return;
      const ratio = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      const pixelW = Math.round(width * ratio);
      const pixelH = Math.round(height * ratio);
      if (canvas.width !== pixelW) canvas.width = pixelW;
      if (canvas.height !== pixelH) canvas.height = pixelH;
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    function canvasDimensions() {
      sizeCanvas(backCanvas, stageW, stageH);
      sizeCanvas(frontCanvas, stageW, stageH);
      sizeCanvas(coreCanvas, 260, 260);
    }

    function orbitPoint(planet, angle) {
      return project3D(planet.rx3d * Math.cos(angle), 0, planet.rz3d * Math.sin(angle));
    }

    function fitsOrbitRadius(radius, topSafe, bottomSafe, sideSafe) {
      const outerRx = radius;
      const outerRz = radius * 0.78;
      const halfCard = stageW < 520 ? 66 : 82;
      const lowerCard = stageW < 520 ? 65 : 74;
      for (let i = 0; i < 144; i += 1) {
        const angle = Math.PI * 2 * i / 144;
        const point = project3D(outerRx * Math.cos(angle), 0, outerRz * Math.sin(angle));
        if (point.sx - halfCard < sideSafe || point.sx + halfCard > stageW - sideSafe) return false;
        if (point.sy - 29 < topSafe || point.sy + lowerCard > stageH - bottomSafe) return false;
      }
      return true;
    }

    function positionPlanets(timeSec) {
      const baseScale = fov / camDist;
      planets.forEach(function (p) {
        const point = orbitPoint(p, p.angle);
        p.x = point.sx;
        p.y = point.sy;
        p.depth = point.depth;
        if (!p.el) return;

        const depthScale = clamp(point.scale / baseScale, 0.76, 1.18);
        const hoverScale = p.hoverPaused ? 1.14 : 1;
        p.el.style.transform = "translate3d(" + point.sx.toFixed(2) + "px, " + point.sy.toFixed(2) + "px, 0)";
        p.el.setAttribute("data-orbit-x", point.sx.toFixed(2));
        p.el.setAttribute("data-orbit-y", point.sy.toFixed(2));
        p.el.setAttribute("data-depth", point.depth.toFixed(4));
        const front = point.zRot >= 0;
        const depthBand = front ? clamp((point.depth - 0.5) * 2, 0, 1) : clamp(point.depth * 2, 0, 1);
        const bodyZ = front ? 16 + Math.round(depthBand * 6) : 4 + Math.round(depthBand * 5);
        p.el.style.zIndex = String(p.hoverPaused ? 26 : bodyZ);
        if (p.orbAnchor) {
          p.orbAnchor.style.transform = "translate(-50%, -50%) scale(" + (depthScale * hoverScale).toFixed(3) + ")";
        }
        if (p.cardEl) {
          const active = p.hoverPaused || p.el.classList.contains("is-open") || p.el.classList.contains("is-minimized");
          const phase = timeSec * (reducedMotion ? 0 : 0.55) + p.index * 1.13;
          const motionTarget = active || reducedMotion ? 0 : 1;
          p.motionLevel += (motionTarget - p.motionLevel) * (reducedMotion ? 1 : 0.12);
          if (Math.abs(motionTarget - p.motionLevel) < 0.005) p.motionLevel = motionTarget;
          const bobTarget = Math.sin(phase) * 4 * p.motionLevel;
          const swayTarget = Math.cos(p.angle + phase * 0.22) * 10 * p.motionLevel;
          const cardScale = active ? Math.max(depthScale, 0.92) : depthScale;
          p.cardEl.style.transform = "perspective(520px) translate(-50%, 0) translateY(" + bobTarget.toFixed(2) + "px) rotateY(" + swayTarget.toFixed(2) + "deg) rotateX(" + (active ? 0 : 6) + "deg) scale(" + cardScale.toFixed(3) + ")";
          p.cardEl.style.opacity = active ? "1" : (0.68 + point.depth * 0.32).toFixed(3);
          p.cardEl.style.filter = "brightness(" + (active ? 1 : 0.82 + point.depth * 0.26).toFixed(3) + ")";
        }
      });
    }

    function bindPlanetHover(planet) {
      if (!planet.el) return;
      const pauseThis = function () {
        planet.hoverPaused = true;
        planet.el.classList.add("is-hovered");
        planet.el.style.zIndex = "26";
      };
      const resumeThis = function () {
        planet.hoverPaused = false;
        planet.el.classList.remove("is-hovered");
      };
      planet.el.addEventListener("pointerenter", pauseThis);
      planet.el.addEventListener("pointerleave", resumeThis);
      planet.el.addEventListener("focusin", pauseThis);
      planet.el.addEventListener("focusout", resumeThis);
      planet.el.addEventListener("click", function () {
        openWindow(planet.id, { anchorPlanet: planet });
      });
    }

    planets.forEach(bindPlanetHover);

    if (sunEl) {
      sunEl.addEventListener("click", function () {
        openWindow("command");
      });
    }

    function rgba(rgb, alpha) {
      return "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", " + clamp(alpha, 0, 1).toFixed(3) + ")";
    }

    function mixRgb(a, b, amount) {
      return [
        Math.round(a[0] + (b[0] - a[0]) * amount),
        Math.round(a[1] + (b[1] - a[1]) * amount),
        Math.round(a[2] + (b[2] - a[2]) * amount)
      ];
    }

    function drawOrbitSegment(ctx, planet, a, b, depth, isLight) {
      const near = Math.pow(clamp(depth, 0, 1), 1.45);
      const opened = planet.el && (planet.el.classList.contains("is-open") || planet.el.classList.contains("is-minimized"));
      const hovered = planet.hoverPaused;
      const accent = PLANET_COLORS[planet.tone];
      const base = [74, 166, 255];
      const color = hovered ? accent : opened ? mixRgb(base, accent, 0.50) : base;
      const brightness = opened ? 1.24 : 1;
      const dimmer = isLight ? 0.56 : 1;
      const hoverBoost = hovered ? 1.45 : 1;
      ctx.lineCap = "round";

      // Layer A: Wide volumetric energy halo ribbon (near-wide, far-narrow; zero expensive shadowBlur)
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.lineWidth = (2.2 + 11.4 * near) * (hovered ? 1.32 : 1);
      ctx.strokeStyle = rgba(color, (0.028 + 0.165 * near) * brightness * dimmer * hoverBoost);
      ctx.stroke();

      // Layer B: Luminous glass/energy body band
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.lineWidth = (0.85 + 3.45 * near) * (hovered ? 1.32 : 1);
      ctx.strokeStyle = rgba(color, Math.min(0.95, (0.12 + 0.58 * near) * brightness * dimmer * (hovered ? 1.32 : 1)));
      ctx.stroke();

      // Layer C: Crisp specular top filament
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.lineWidth = (0.4 + 1.15 * near) * (hovered ? 1.2 : 1);
      ctx.strokeStyle = rgba(hovered ? [238, 250, 255] : [196, 234, 255], (0.14 + 0.78 * near) * dimmer);
      ctx.stroke();
    }

    function drawAtmosphere(ctx, timeSec, isLight) {
      const shimmer = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 0.13);
      const fogs = [
        { x: stageW * 0.22, y: stageH * 0.18, r: stageW * 0.42, c: isLight ? "rgba(70, 123, 226, 0.045)" : "rgba(42, 92, 207, 0.12)" },
        { x: stageW * 0.78, y: stageH * 0.78, r: stageW * 0.38, c: isLight ? "rgba(134, 102, 222, 0.035)" : "rgba(81, 48, 171, 0.10)" },
        { x: cx, y: cy, r: stageW * 0.28, c: isLight ? "rgba(51, 133, 191, 0.035)" : "rgba(22, 115, 197, 0.085)" }
      ];
      fogs.forEach(function (fog) {
        const grad = ctx.createRadialGradient(fog.x, fog.y, 0, fog.x, fog.y, fog.r);
        grad.addColorStop(0, fog.c);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = grad;
        ctx.fillRect(fog.x - fog.r, fog.y - fog.r, fog.r * 2, fog.r * 2);
      });
      if (!isLight) {
        for (let i = 0; i < 7; i += 1) {
          const spread = (i - 3) * 0.13;
          const width = 80 + i * 19;
          const topX = cx + Math.sin(spread) * stageH * 0.72;
          const grad = ctx.createLinearGradient(topX, 0, cx, cy);
          grad.addColorStop(0, "rgba(79, 168, 255, 0)");
          grad.addColorStop(0.68, "rgba(68, 139, 255, " + (0.012 + shimmer * 0.009).toFixed(3) + ")");
          grad.addColorStop(1, "rgba(87, 197, 255, 0.035)");
          ctx.beginPath();
          ctx.moveTo(topX - width, 0);
          ctx.lineTo(topX + width, 0);
          ctx.lineTo(cx + 20, cy);
          ctx.lineTo(cx - 20, cy);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();
        }
      }
    }

    function drawParticles(ctx, planet, timeSec, isFront, isLight) {
      planet.particles.forEach(function (particle) {
        const a = particle.angle;
        const point = orbitPoint(planet, a);
        if ((point.zRot >= 0) !== isFront) return;
        const near = Math.pow(point.depth, 1.35);
        const radius = 0.55 + near * 1.35;
        const alpha = (0.12 + near * 0.64) * (isLight ? 0.60 : 1);
        const trailAngle = a - 0.025;
        const tail = orbitPoint(planet, trailAngle);
        ctx.beginPath();
        ctx.moveTo(tail.sx, tail.sy);
        ctx.lineTo(point.sx, point.sy);
        ctx.lineWidth = Math.max(0.45, radius * 0.8);
        ctx.strokeStyle = rgba([104, 198, 255], alpha * 0.55);
        ctx.shadowColor = rgba([93, 180, 255], alpha * 0.5);
        ctx.shadowBlur = 5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(point.sx, point.sy, radius, 0, Math.PI * 2);
        ctx.fillStyle = rgba([206, 239, 255], alpha);
        ctx.shadowColor = rgba([82, 185, 255], alpha);
        ctx.shadowBlur = 8;
        ctx.fill();
      });
      ctx.shadowBlur = 0;
    }

    function drawComet(ctx, planet, timeSec, isFront, isLight) {
      const angle = planet.cometAngle;
      const head = orbitPoint(planet, angle);
      if ((head.zRot >= 0) !== isFront) return;
      const tail = orbitPoint(planet, angle - 0.032);
      const color = PLANET_COLORS[planet.tone];
      const gradient = ctx.createLinearGradient(tail.sx, tail.sy, head.sx, head.sy);
      gradient.addColorStop(0, rgba(color, 0));
      gradient.addColorStop(0.55, rgba(color, isLight ? 0.18 : 0.38));
      gradient.addColorStop(1, rgba([226, 247, 255], isLight ? 0.48 : 0.94));
      ctx.beginPath();
      ctx.moveTo(tail.sx, tail.sy);
      ctx.lineTo(head.sx, head.sy);
      ctx.lineWidth = 1.2 + head.depth * 1.4;
      ctx.strokeStyle = gradient;
      ctx.shadowColor = rgba(color, 0.88);
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(head.sx, head.sy, 1.5 + head.depth * 1.3, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(235, 250, 255, " + (isLight ? "0.72" : "0.96") + ")";
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    function drawOrbitLayer(ctx, timeSec, isFront, isLight) {
      if (!ctx) return;
      ctx.clearRect(0, 0, stageW, stageH);
      if (!isFront) drawAtmosphere(ctx, timeSec, isLight);
      const segs = 96;
      planets.forEach(function (planet) {
        let prev = orbitPoint(planet, 0);
        for (let i = 1; i <= segs; i += 1) {
          const next = orbitPoint(planet, Math.PI * 2 * i / segs);
          const midZ = (prev.zRot + next.zRot) * 0.5;
          if ((midZ >= 0) === isFront) {
            drawOrbitSegment(ctx, planet, prev, next, (prev.depth + next.depth) * 0.5, isLight);
          }
          prev = next;
        }
        drawParticles(ctx, planet, timeSec, isFront, isLight);
        drawComet(ctx, planet, timeSec, isFront, isLight);
      });
    }

    function coreProject(x, y, z) {
      const point = project3D(x, y, z);
      const localDepth = clamp((point.zRot + 145) / 290, 0, 1);
      return { x: 130 + point.sx - cx, y: 130 + point.sy - cy, zRot: point.zRot, depth: localDepth };
    }

    function coreCurve(ctx, sampler, segments, front, color, width, alpha, glow) {
      let prev = sampler(0);
      for (let i = 1; i <= segments; i += 1) {
        const next = sampler(Math.PI * 2 * i / segments);
        const midZ = (prev.zRot + next.zRot) * 0.5;
        if ((midZ >= 0) === front) {
          const midDepth = (prev.depth + next.depth) * 0.5;
          const depthLight = 0.22 + 0.78 * Math.pow(clamp(midDepth, 0, 1), 1.25);
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(next.x, next.y);
          ctx.lineWidth = width * (0.72 + 0.48 * midDepth);
          ctx.strokeStyle = rgba(color, alpha * depthLight);
          ctx.stroke();
          if (glow) {
            ctx.lineWidth = width * (1.8 + 1.1 * midDepth);
            ctx.strokeStyle = rgba(color, alpha * depthLight * 0.22);
            ctx.stroke();
          }
        }
        prev = next;
      }
    }

    function drawCore(timeSec) {
      if (!coreCtx) return;
      const ctx = coreCtx;
      ctx.clearRect(0, 0, 260, 260);
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      const motionTime = reducedMotion ? 0 : timeSec;
      const blue = gatePaused ? [232, 72, 96] : [14, 165, 233];
      const cyan = gatePaused ? [252, 134, 152] : [56, 189, 248];
      const deepArc = gatePaused ? [190, 56, 80] : [45, 129, 245];
      const brightArc = gatePaused ? [255, 184, 196] : [125, 224, 255];

      const halo = ctx.createRadialGradient(130, 130, 34, 130, 130, 127);
      halo.addColorStop(0, rgba(blue, isLight ? 0.10 : 0.22));
      halo.addColorStop(0.46, rgba(cyan, isLight ? 0.13 : 0.24));
      halo.addColorStop(0.76, rgba(blue, isLight ? 0.055 : 0.12));
      halo.addColorStop(1, rgba(blue, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, 260, 260);

      for (let wave = 0; wave < 3; wave += 1) {
        const phase = reducedMotion ? 0.42 : ((motionTime * 0.19 + wave / 3) % 1);
        const radius = 72 + phase * 82;
        const alpha = (1 - phase) * (0.24 + wave * 0.03);
        coreCurve(ctx, function (angle) {
          return coreProject(radius * Math.cos(angle), 0, radius * Math.sin(angle));
        }, 64, false, blue, 1.1, alpha * 0.32, false);
        coreCurve(ctx, function (angle) {
          return coreProject(radius * Math.cos(angle), 0, radius * Math.sin(angle));
        }, 64, true, cyan, 1.8, alpha, true);
      }

      function gyroSampler(radius, tilt, spin) {
        return function (angle) {
          const x = radius * Math.cos(angle);
          const y = radius * Math.sin(angle) * Math.sin(tilt);
          const z = radius * Math.sin(angle) * Math.cos(tilt);
          const sx = x * Math.cos(spin) - z * Math.sin(spin);
          const sz = x * Math.sin(spin) + z * Math.cos(spin);
          return coreProject(sx, y, sz);
        };
      }
      const gyroA = gyroSampler(122, 0.50, motionTime * 0.26);
      const gyroB = gyroSampler(140, 0.74, -motionTime * 0.19 + 0.7);
      coreCurve(ctx, gyroA, 72, false, deepArc, 2.2, 0.34, true);
      coreCurve(ctx, gyroB, 72, false, cyan, 1.7, 0.28, true);

      const sphereRadius = 83;
      const spin = motionTime * 0.20;
      function spherePoint(latitude, longitude) {
        const lon = longitude + spin;
        return coreProject(
          sphereRadius * Math.cos(latitude) * Math.cos(lon),
          sphereRadius * Math.sin(latitude),
          sphereRadius * Math.cos(latitude) * Math.sin(lon)
        );
      }
      for (let latIndex = -2; latIndex <= 2; latIndex += 1) {
        const latitude = latIndex * 0.33;
        coreCurve(ctx, function (a) { return spherePoint(latitude, a); }, 64, false, deepArc, 0.75, 0.22, false);
      }
      for (let meridian = 0; meridian < 5; meridian += 1) {
        const longitude = meridian * Math.PI / 5;
        coreCurve(ctx, function (a) { return spherePoint(a - Math.PI / 2, longitude); }, 64, false, blue, 0.65, 0.18, false);
      }

      const sphere = ctx.createRadialGradient(104, 95, 5, 132, 136, 74);
      sphere.addColorStop(0, isLight ? "rgba(35, 116, 174, 0.84)" : gatePaused ? "rgba(76, 18, 34, 0.90)" : "rgba(18, 56, 98, 0.90)");
      sphere.addColorStop(0.48, isLight ? "rgba(7, 40, 75, 0.91)" : gatePaused ? "rgba(38, 10, 20, 0.94)" : "rgba(5, 22, 48, 0.94)");
      sphere.addColorStop(0.80, isLight ? "rgba(4, 20, 44, 0.94)" : "rgba(2, 9, 24, 0.97)");
      sphere.addColorStop(1, "rgba(2, 7, 17, 0.98)");
      ctx.beginPath();
      ctx.arc(130, 130, 66, 0, Math.PI * 2);
      ctx.fillStyle = sphere;
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = rgba(cyan, 0.86);
      ctx.shadowColor = rgba(cyan, 0.92);
      ctx.shadowBlur = 18;
      ctx.stroke();
      ctx.shadowBlur = 0;

      const plasma = ctx.createRadialGradient(130 + Math.sin(spin * 2) * 12, 127 + Math.cos(spin) * 9, 2, 130, 130, 44);
      plasma.addColorStop(0, rgba([230, 252, 255], 0.94));
      plasma.addColorStop(0.14, rgba(cyan, 0.80));
      plasma.addColorStop(0.44, rgba(blue, 0.30));
      plasma.addColorStop(1, rgba(blue, 0));
      ctx.beginPath();
      ctx.arc(130, 130, 44, 0, Math.PI * 2);
      ctx.fillStyle = plasma;
      ctx.fill();

      for (let latIndex = -2; latIndex <= 2; latIndex += 1) {
        const latitude = latIndex * 0.33;
        coreCurve(ctx, function (a) { return spherePoint(latitude, a); }, 64, true, cyan, 1.0, 0.68, true);
      }
      for (let meridian = 0; meridian < 5; meridian += 1) {
        const longitude = meridian * Math.PI / 5;
        coreCurve(ctx, function (a) { return spherePoint(a - Math.PI / 2, longitude); }, 64, true, brightArc, 0.9, 0.64, true);
      }

      coreCurve(ctx, gyroA, 72, true, deepArc, 2.8, 0.86, true);
      coreCurve(ctx, gyroB, 72, true, cyan, 2.4, 0.94, true);
      ctx.beginPath();
      ctx.ellipse(111, 99, 35, 12, -0.68, Math.PI * 1.06, Math.PI * 1.83);
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = "rgba(228, 250, 255, 0.86)";
      ctx.shadowColor = rgba(cyan, 0.82);
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    function advanceScene(dt) {
      planets.forEach(function (planet) {
        const target = globalPaused || planet.hoverPaused || reducedMotion ? 0 : 1;
        planet.orbitMotion += (target - planet.orbitMotion) * 0.075;
        if (Math.abs(target - planet.orbitMotion) < 0.004) planet.orbitMotion = target;
        planet.particles.forEach(function (particle) {
          particle.angle = (particle.angle + particle.speed * dt * planet.orbitMotion) % (Math.PI * 2);
        });
        planet.cometAngle = (planet.cometAngle + (0.13 + planet.index * 0.009) * dt * planet.orbitMotion) % (Math.PI * 2);
      });
    }

    function renderScene(timeSec) {
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      drawOrbitLayer(backCtx, timeSec, false, isLight);
      drawOrbitLayer(frontCtx, timeSec, true, isLight);
      drawCore(timeSec);
    }

    function layoutSolarGeometry() {
      stageW = Math.max(320, stage.clientWidth || window.innerWidth);
      stageH = Math.max(320, stage.clientHeight || (window.innerHeight - 52));
      fov = clamp(stageW * 0.78, 720, 1140);
      camDist = fov * 1.32;

      const overlayHeight = stageOverlay ? stageOverlay.getBoundingClientRect().height : 38;
      const topSafe = Math.max(62, Math.ceil(overlayHeight + 22));
      const bottomSafe = 96;
      const sideSafe = stageW < 520 ? 8 : 22;
      cx = stageW * 0.5;
      cy = (topSafe + stageH - bottomSafe) * 0.5;
      if (sunEl) {
        sunEl.style.left = cx + "px";
        sunEl.style.top = cy + "px";
      }

      let low = 24;
      let high = Math.max(24, Math.max(stageW, stageH) * 0.85);
      for (let i = 0; i < 24; i += 1) {
        const mid = (low + high) * 0.5;
        if (fitsOrbitRadius(mid, topSafe, bottomSafe, sideSafe)) low = mid;
        else high = mid;
      }
      const outerRadius = Math.max(24, low * 0.985);
      planets.forEach(function (p, i) {
        p.rx3d = outerRadius * (0.31 + i * 0.138);
        p.rz3d = p.rx3d * 0.78;
      });
      maxOrbitZ = Math.max(1, planets[planets.length - 1].rz3d * cosPitch);
      sizeStarCanvas();
      canvasDimensions();
      positionPlanets(0);
      clampAllWindows();
      renderScene(0);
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
        }
        const timeSec = ts / 1000;
        advanceScene(dt);
        positionPlanets(timeSec);
        renderScene(timeSec);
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
      if (stageOverlay) ro.observe(stageOverlay);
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
      setPaused: setGlobalOrbitPaused,
      setGatePaused: function (paused) {
        gatePaused = Boolean(paused);
        renderScene(performance.now() / 1000);
      }
    };
  }

  ACM.initSolarWM = initSolarWindowManager;
})(window.ACM);
