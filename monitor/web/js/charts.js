(function (ACM) {
  "use strict";
  const instances = new WeakMap();

  function readThemePalette() {
    const css = window.getComputedStyle(document.documentElement);
    function pick(name, fallback) {
      const value = css.getPropertyValue(name);
      return value && value.trim() ? value.trim() : fallback;
    }
    return {
      surface: pick("--surface", "#101217"),
      input: pick("--chart-input", "#475569"),
      cache_read: pick("--chart-cache", "#3898EC"),
      output: pick("--chart-output", "#34C487"),
      reasoning: pick("--chart-reasoning", "#9D7CF8"),
      line: pick("--chart-line", "#F5B942"),
      lineArea: pick("--chart-line-area", "rgba(245, 185, 66, 0.14)"),
      lineHalo: pick("--chart-line-halo", "rgba(245, 185, 66, 0.22)"),
      grid: pick("--chart-grid", "rgba(255, 255, 255, 0.075)"),
      axis: pick("--chart-axis", "rgba(255, 255, 255, 0.13)"),
      crosshair: pick("--chart-crosshair", "rgba(255, 255, 255, 0.24)"),
      text: pick("--chart-text", "#8D96A6"),
      hover: pick("--chart-hover", "rgba(255, 255, 255, 0.035)")
    };
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(180, rect.width || canvas.clientWidth || 320);
    const height = Math.max(80, rect.height || canvas.clientHeight || 164);
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const targetW = Math.round(width * ratio);
    const targetH = Math.round(height * ratio);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { ctx: ctx, width: width, height: height };
  }

  function niceScale(rawMax, steps) {
    const count = steps || 3;
    const safeMax = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : count;
    const rough = safeMax / count;
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    const norm = rough / mag;
    const multiples = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    let mult = 10;
    for (let i = 0; i < multiples.length; i += 1) {
      if (multiples[i] >= norm - 1e-9) {
        mult = multiples[i];
        break;
      }
    }
    const step = Math.max(1, mult * mag);
    return { step: step, max: step * count };
  }

  function roundedTopPath(ctx, x, y, w, h, radius) {
    const r = Math.max(0, Math.min(radius, w / 2, h));
    ctx.beginPath();
    if (r <= 0.5) {
      ctx.rect(x, y, w, h);
      return;
    }
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  function traceMonotoneCurve(ctx, coords) {
    const n = coords.length;
    if (!n) return;
    ctx.moveTo(coords[0].x, coords[0].y);
    if (n === 1) return;
    if (n === 2) {
      ctx.lineTo(coords[1].x, coords[1].y);
      return;
    }

    const dx = [];
    const dy = [];
    const slopes = [];
    for (let i = 0; i < n - 1; i += 1) {
      const deltaX = Math.max(1e-6, coords[i + 1].x - coords[i].x);
      const deltaY = coords[i + 1].y - coords[i].y;
      dx.push(deltaX);
      dy.push(deltaY);
      slopes.push(deltaY / deltaX);
    }

    const tangents = [slopes[0]];
    for (let i = 1; i < n - 1; i += 1) {
      if (slopes[i - 1] * slopes[i] <= 0) {
        tangents.push(0);
      } else {
        tangents.push((slopes[i - 1] + slopes[i]) / 2);
      }
    }
    tangents.push(slopes[n - 2]);

    for (let i = 0; i < n - 1; i += 1) {
      if (Math.abs(slopes[i]) < 1e-9) {
        tangents[i] = 0;
        tangents[i + 1] = 0;
      } else {
        const a = tangents[i] / slopes[i];
        const b = tangents[i + 1] / slopes[i];
        const hypot = Math.hypot(a, b);
        if (hypot > 3) {
          const scale = 3 / hypot;
          tangents[i] = scale * a * slopes[i];
          tangents[i + 1] = scale * b * slopes[i];
        }
      }
    }

    for (let i = 0; i < n - 1; i += 1) {
      const seg = dx[i] / 3;
      ctx.bezierCurveTo(
        coords[i].x + seg,
        coords[i].y + tangents[i] * seg,
        coords[i + 1].x - seg,
        coords[i + 1].y - tangents[i + 1] * seg,
        coords[i + 1].x,
        coords[i + 1].y
      );
    }
  }

  function createChartInstance(canvas) {
    const inst = {
      points: [],
      options: {},
      geometry: null,
      hoveredIndex: -1,
      observer: null,
      draw: null
    };

    inst.draw = function () {
      const points = inst.points;
      const palette = readThemePalette();
      const setup = setupCanvas(canvas);
      const ctx = setup.ctx;
      const width = setup.width;
      const height = setup.height;
      ctx.clearRect(0, 0, width, height);

      const pad = { left: 46, right: 50, top: 14, bottom: 24 };
      const plotW = Math.max(1, width - pad.left - pad.right);
      const plotH = Math.max(1, height - pad.top - pad.bottom);

      let rawMaxStack = 0;
      let rawMaxTotal = 0;
      points.forEach(function (p) {
        const stack = (Number(p.input) || 0) + (Number(p.cache_read) || 0) + (Number(p.output) || 0) + (Number(p.reasoning) || 0);
        const total = Number(p.cumulative_total === undefined ? p.total : p.cumulative_total) || 0;
        if (stack > rawMaxStack) rawMaxStack = stack;
        if (total > rawMaxTotal) rawMaxTotal = total;
      });

      const stackScale = niceScale(rawMaxStack || 3000, 3);
      const totalScale = niceScale(rawMaxTotal || stackScale.max, 3);

      ctx.font = '500 11px "JetBrains Mono", "Cascadia Mono", "Consolas", monospace';
      ctx.textBaseline = "middle";

      for (let grid = 0; grid <= 3; grid += 1) {
        const rawY = pad.top + plotH * (grid / 3);
        const alignedY = Math.round(rawY) + 0.5;
        ctx.save();
        ctx.beginPath();
        if (grid < 3) {
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = palette.grid;
        } else {
          ctx.setLineDash([]);
          ctx.strokeStyle = palette.axis;
        }
        ctx.lineWidth = 1;
        ctx.moveTo(pad.left, alignedY);
        ctx.lineTo(width - pad.right, alignedY);
        ctx.stroke();
        ctx.restore();

        const leftVal = grid === 3 ? 0 : stackScale.max * (1 - grid / 3);
        ctx.fillStyle = palette.text;
        ctx.textAlign = "right";
        ctx.fillText(grid === 3 ? "0" : ACM.fmtCompact(leftVal), pad.left - 8, rawY);

        if (points.length && (grid === 0 || grid === 1 || grid === 2)) {
          const rightVal = totalScale.max * (1 - grid / 3);
          ctx.fillStyle = grid === 0 ? palette.line : palette.text;
          ctx.textAlign = "left";
          ctx.fillText(ACM.fmtCompact(rightVal), width - pad.right + 8, rawY);
        }
      }

      inst.geometry = { points: points, pad: pad, plotW: plotW, plotH: plotH, width: width, height: height };
      if (!points.length) return;

      const step = plotW / points.length;
      const barWidth = Math.max(4, Math.min(20, step * 0.48));

      if (inst.hoveredIndex >= 0 && inst.hoveredIndex < points.length) {
        ctx.fillStyle = palette.hover;
        ctx.fillRect(pad.left + step * inst.hoveredIndex, pad.top, step, plotH);
      }

      const curveCoords = points.map(function (point, index) {
        const cx = pad.left + step * index + step / 2;
        const val = Math.max(0, Number(point.cumulative_total === undefined ? point.total : point.cumulative_total) || 0);
        const cy = pad.top + plotH - Math.min(1, val / totalScale.max) * plotH;
        return { x: cx, y: cy, value: val };
      });

      if (curveCoords.length >= 2) {
        const areaGrad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
        areaGrad.addColorStop(0, palette.lineArea);
        areaGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.save();
        ctx.beginPath();
        traceMonotoneCurve(ctx, curveCoords);
        ctx.lineTo(curveCoords[curveCoords.length - 1].x, pad.top + plotH);
        ctx.lineTo(curveCoords[0].x, pad.top + plotH);
        ctx.closePath();
        ctx.fillStyle = areaGrad;
        ctx.fill();
        ctx.restore();
      }

      const parts = [
        ["input", palette.input],
        ["cache_read", palette.cache_read],
        ["output", palette.output],
        ["reasoning", palette.reasoning]
      ];

      points.forEach(function (point, index) {
        const x = pad.left + step * index + (step - barWidth) / 2;
        const activeParts = [];
        let stackSum = 0;
        parts.forEach(function (part) {
          const amount = Math.max(0, Number(point[part[0]]) || 0);
          if (amount > 0) {
            activeParts.push({ color: part[1], amount: amount });
            stackSum += amount;
          }
        });

        if (stackSum > 0) {
          const totalBarH = Math.min(plotH, Math.max(1.5, (stackSum / stackScale.max) * plotH));
          const topY = pad.top + plotH - totalBarH;
          ctx.save();
          roundedTopPath(ctx, x, topY, barWidth, totalBarH, 3.5);
          ctx.clip();

          let cursorY = pad.top + plotH;
          activeParts.forEach(function (seg, segIdx) {
            const segH = (seg.amount / stackSum) * totalBarH;
            cursorY -= segH;
            ctx.fillStyle = seg.color;
            ctx.fillRect(x, cursorY, barWidth, segH + 0.4);
            if (segIdx < activeParts.length - 1 && segH >= 3) {
              ctx.fillStyle = palette.surface;
              ctx.fillRect(x, cursorY - 0.4, barWidth, 0.8);
            }
          });
          ctx.restore();
        }

        const showLabel = index === 0
          || index === points.length - 1
          || points.length <= 6
          || (points.length > 6 && index === Math.floor(points.length / 2));
        if (showLabel) {
          ctx.fillStyle = palette.text;
          ctx.textAlign = "center";
          const time = point.timestamp ? ACM.fmtTime(point.timestamp, false).slice(0, 5) : String(index + 1);
          ctx.fillText(time, pad.left + step * index + step / 2, height - 9);
        }
      });

      ctx.save();
      ctx.beginPath();
      traceMonotoneCurve(ctx, curveCoords);
      ctx.strokeStyle = palette.line;
      ctx.lineWidth = 1.75;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();

      const focusIdx = (inst.hoveredIndex >= 0 && inst.hoveredIndex < curveCoords.length)
        ? inst.hoveredIndex
        : (curveCoords.length === 1 ? 0 : -1);

      if (focusIdx >= 0) {
        const focus = curveCoords[focusIdx];
        if (inst.hoveredIndex >= 0) {
          const crossX = Math.round(focus.x) + 0.5;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = palette.crosshair;
          ctx.lineWidth = 1;
          ctx.moveTo(crossX, pad.top);
          ctx.lineTo(crossX, pad.top + plotH);
          ctx.stroke();
          ctx.restore();
        }

        ctx.beginPath();
        ctx.arc(focus.x, focus.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = palette.lineHalo;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(focus.x, focus.y, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = palette.surface;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = palette.line;
        ctx.stroke();
      }
    };

    const emitHover = function () {
      const cb = inst.options && inst.options.onHover;
      if (typeof cb !== "function") return;
      if (!inst.geometry || !inst.points.length || inst.hoveredIndex < 0 || inst.hoveredIndex >= inst.points.length) {
        cb(null, null);
        return;
      }
      const step = inst.geometry.plotW / inst.points.length;
      cb(inst.points[inst.hoveredIndex], {
        index: inst.hoveredIndex,
        barCenterX: inst.geometry.pad.left + step * inst.hoveredIndex + step / 2,
        width: inst.geometry.width
      });
    };

    const onPointerMove = function (event) {
      if (!inst.geometry || !inst.points.length) return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      if (x < inst.geometry.pad.left || x > inst.geometry.width - inst.geometry.pad.right) {
        if (inst.hoveredIndex !== -1) {
          inst.hoveredIndex = -1;
          inst.draw();
          emitHover();
        }
        return;
      }
      const step = inst.geometry.plotW / inst.points.length;
      const nextIdx = Math.max(0, Math.min(inst.points.length - 1, Math.floor((x - inst.geometry.pad.left) / step)));
      if (nextIdx !== inst.hoveredIndex) {
        inst.hoveredIndex = nextIdx;
        inst.draw();
        emitHover();
      }
    };

    const onPointerLeave = function () {
      if (inst.hoveredIndex !== -1) {
        inst.hoveredIndex = -1;
        inst.draw();
      }
      emitHover();
    };

    if (typeof ResizeObserver === "function") {
      inst.observer = new ResizeObserver(function () { inst.draw(); });
      inst.observer.observe(canvas);
    } else {
      window.addEventListener("resize", inst.draw, { passive: true });
    }

    canvas.addEventListener("pointermove", onPointerMove, { passive: true });
    canvas.addEventListener("pointerleave", onPointerLeave, { passive: true });
    inst.syncHover = emitHover;
    return inst;
  }

  ACM.renderTokenChart = function (canvas, series, opts) {
    if (!canvas) return { redraw: function () {} };
    let inst = instances.get(canvas);
    if (!inst) {
      inst = createChartInstance(canvas);
      instances.set(canvas, inst);
    }
    inst.points = Array.isArray(series) ? series.slice(-24) : [];
    inst.options = opts || {};
    if (inst.hoveredIndex >= inst.points.length) {
      inst.hoveredIndex = -1;
    }
    inst.draw();
    if (inst.hoveredIndex >= 0) {
      inst.syncHover();
    } else if (inst.options && typeof inst.options.onHover === "function" && !inst.points.length) {
      inst.options.onHover(null, null);
    }
    return { redraw: inst.draw };
  };
})(window.ACM);
