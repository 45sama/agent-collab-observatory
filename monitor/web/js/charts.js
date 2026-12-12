(function (ACM) {
  "use strict";
  const observers = new WeakMap();
  const pointerHandlers = new WeakMap();

  function readThemePalette() {
    const css = window.getComputedStyle(document.documentElement);
    function pick(name, fallback) {
      const value = css.getPropertyValue(name);
      return value && value.trim() ? value.trim() : fallback;
    }
    return {
      input: pick("--chart-input", "#4f7fa6"),
      cache_read: pick("--chart-cache", "#38bdf8"),
      output: pick("--chart-output", "#34d399"),
      reasoning: pick("--chart-reasoning", "#a78bfa"),
      line: pick("--chart-line", "#fbbf24"),
      grid: pick("--chart-grid", "rgba(148,163,184,.12)"),
      text: pick("--chart-text", "#8394ad"),
      hover: pick("--chart-hover", "rgba(148,163,184,.09)")
    };
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(160, rect.width || canvas.clientWidth || 320);
    const height = Math.max(60, rect.height || canvas.clientHeight || 158);
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { ctx: ctx, width: width, height: height };
  }

  function observe(canvas, draw) {
    const old = observers.get(canvas);
    if (old && old.disconnect) old.disconnect();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(draw);
      observer.observe(canvas);
      observers.set(canvas, observer);
    } else {
      window.addEventListener("resize", draw, { passive: true });
      observers.set(canvas, { disconnect: function () { window.removeEventListener("resize", draw); } });
    }
  }

  function drawRoundedTopRect(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h);
    if (r <= 0.5) {
      ctx.fillRect(x, y, w, h);
      return;
    }
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
  }

  ACM.renderTokenChart = function (canvas, series, opts) {
    if (!canvas) return { redraw: function () {} };
    const points = Array.isArray(series) ? series.slice(-24) : [];
    const options = opts || {};
    let geometry = null;
    let hoveredIndex = -1;

    function draw() {
      const palette = readThemePalette();
      const setup = setupCanvas(canvas);
      const ctx = setup.ctx, width = setup.width, height = setup.height;
      ctx.clearRect(0, 0, width, height);
      const pad = { left: 48, right: 12, top: 12, bottom: 24 };
      const plotW = Math.max(1, width - pad.left - pad.right);
      const plotH = Math.max(1, height - pad.top - pad.bottom);
      const maxStack = Math.max(1, ...points.map(function (p) {
        return (Number(p.input) || 0) + (Number(p.cache_read) || 0) + (Number(p.output) || 0) + (Number(p.reasoning) || 0);
      }));
      const maxTotal = Math.max(1, ...points.map(function (p) {
        return Number(p.cumulative_total === undefined ? p.total : p.cumulative_total) || 0;
      }));

      ctx.font = "11px Cascadia Mono, Consolas, monospace";
      ctx.textBaseline = "middle";
      for (let grid = 0; grid <= 3; grid += 1) {
        const y = pad.top + plotH * grid / 3;
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(width - pad.right, y);
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = palette.text;
        ctx.textAlign = "right";
        ctx.fillText(ACM.fmtCompact(maxStack * (1 - grid / 3)), pad.left - 8, y);
      }

      geometry = { points: points, pad: pad, plotW: plotW, plotH: plotH, width: width, height: height };
      if (!points.length) return;

      const step = plotW / points.length;
      const barWidth = Math.max(4, Math.min(22, step * 0.52));

      if (hoveredIndex >= 0 && hoveredIndex < points.length) {
        ctx.fillStyle = palette.hover;
        ctx.fillRect(pad.left + step * hoveredIndex, pad.top, step, plotH);
      }

      const parts = [
        ["input", palette.input],
        ["cache_read", palette.cache_read],
        ["output", palette.output],
        ["reasoning", palette.reasoning]
      ];

      points.forEach(function (point, index) {
        const x = pad.left + step * index + (step - barWidth) / 2;
        const activeParts = parts.filter(function (part) { return Math.max(0, Number(point[part[0]]) || 0) > 0; });
        let y = pad.top + plotH;
        activeParts.forEach(function (part, partIdx) {
          const amount = Math.max(0, Number(point[part[0]]) || 0);
          const barHeight = amount / maxStack * plotH;
          y -= barHeight;
          ctx.fillStyle = part[1];
          if (partIdx === activeParts.length - 1) drawRoundedTopRect(ctx, x, y, barWidth, barHeight, 3);
          else ctx.fillRect(x, y, barWidth, barHeight);
        });

        const showLabel = index === 0 || index === points.length - 1 || points.length <= 7 || (points.length > 7 && index === Math.floor(points.length / 2));
        if (showLabel) {
          ctx.fillStyle = palette.text;
          ctx.textAlign = "center";
          const time = point.timestamp ? ACM.fmtTime(point.timestamp, false).slice(0, 5) : String(index + 1);
          ctx.fillText(time, x + barWidth / 2, height - 9);
        }
      });

      ctx.beginPath();
      points.forEach(function (point, index) {
        const x = pad.left + step * index + step / 2;
        const value = Math.max(0, Number(point.cumulative_total === undefined ? point.total : point.cumulative_total) || 0);
        const y = pad.top + plotH - Math.min(1, value / maxTotal) * plotH;
        if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = palette.line;
      ctx.lineWidth = 1.75;
      ctx.stroke();

      points.forEach(function (point, index) {
        const x = pad.left + step * index + step / 2;
        const value = Math.max(0, Number(point.cumulative_total === undefined ? point.total : point.cumulative_total) || 0);
        const y = pad.top + plotH - Math.min(1, value / maxTotal) * plotH;
        const r = index === hoveredIndex ? 3.5 : 2.1;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = palette.line;
        ctx.fill();
      });
    }

    observe(canvas, draw);
    draw();

    const prior = pointerHandlers.get(canvas);
    if (prior) {
      canvas.removeEventListener("pointermove", prior.move);
      canvas.removeEventListener("pointerleave", prior.leave);
    }

    const move = function (event) {
      if (!geometry || !geometry.points.length || typeof options.onHover !== "function") return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      if (x < geometry.pad.left || x > geometry.width - geometry.pad.right) {
        if (hoveredIndex !== -1) { hoveredIndex = -1; draw(); }
        options.onHover(null, null);
        return;
      }
      const step = geometry.plotW / geometry.points.length;
      const index = Math.max(0, Math.min(geometry.points.length - 1, Math.floor((x - geometry.pad.left) / step)));
      if (index !== hoveredIndex) { hoveredIndex = index; draw(); }
      options.onHover(geometry.points[index], {
        index: index,
        barCenterX: geometry.pad.left + step * index + step / 2,
        width: geometry.width
      });
    };

    const leave = function () {
      if (hoveredIndex !== -1) { hoveredIndex = -1; draw(); }
      if (typeof options.onHover === "function") options.onHover(null, null);
    };

    canvas.addEventListener("pointermove", move, { passive: true });
    canvas.addEventListener("pointerleave", leave, { passive: true });
    pointerHandlers.set(canvas, { move: move, leave: leave });
    return { redraw: draw };
  };

  ACM.renderGauge = function (canvas, valuePct, opts) {
    if (!canvas) return { redraw: function () {} };
    const options = opts || {};
    function draw() {
      const setup = setupCanvas(canvas), ctx = setup.ctx, width = setup.width, height = setup.height;
      ctx.clearRect(0, 0, width, height);
      const cx = width / 2, cy = height * 0.79, radius = Math.min(width * 0.37, height * 0.7);
      const start = Math.PI, end = Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx, cy, radius, start, end); ctx.strokeStyle = "rgba(148,163,184,.17)"; ctx.lineWidth = 7; ctx.lineCap = "round"; ctx.stroke();
      const hasValue = valuePct !== null && valuePct !== undefined && valuePct !== "" && typeof valuePct !== "boolean";
      const value = hasValue ? Number(valuePct) : NaN;
      if (Number.isFinite(value)) {
        const clamped = Math.max(0, Math.min(100, value));
        const color = clamped >= 90 ? "#fb7185" : clamped >= 75 ? "#fbbf24" : options.color || "#38bdf8";
        ctx.beginPath(); ctx.arc(cx, cy, radius, start, start + (end - start) * clamped / 100); ctx.strokeStyle = color; ctx.lineWidth = 7; ctx.lineCap = "round"; ctx.stroke();
      } else {
        ctx.beginPath(); ctx.arc(cx, cy, radius, start, end); ctx.strokeStyle = "rgba(148,163,184,.28)"; ctx.lineWidth = 2; ctx.setLineDash([3, 4]); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.beginPath(); ctx.arc(cx, cy, 2.5, 0, Math.PI * 2); ctx.fillStyle = "#8292a8"; ctx.fill();
    }
    observe(canvas, draw);
    draw();
    return { redraw: draw };
  };
})(window.ACM);
