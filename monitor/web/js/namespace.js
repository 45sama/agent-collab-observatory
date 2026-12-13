(function () {
  "use strict";
  const ACM = window.ACM = window.ACM || {};
  ACM.state = ACM.state || {};

  ACM.parseDate = function (value) {
    if (value === null || value === undefined || value === "") return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === "number" && Number.isFinite(value)) {
      const ms = value > 0 && value < 1e12 ? value * 1000 : value;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    let raw = String(value).trim();
    if (!raw) return null;
    if (/^\d+(\.\d+)?$/.test(raw)) {
      const numVal = Number(raw);
      const ms = numVal > 0 && numVal < 1e12 ? numVal * 1000 : numVal;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    raw = raw.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, "$1T$2").replace(/,(\d{3})/, ".$1");
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  };

  ACM.fmtInt = function (value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n).toLocaleString("zh-CN") : "—";
  };

  ACM.fmtCompact = function (value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "—";
    if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    return Math.round(n).toLocaleString("zh-CN");
  };

  ACM.fmtPct = function (value, digits) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(digits === undefined ? 0 : digits) + "%" : "—";
  };

  ACM.fmtTime = function (value, withDate) {
    if (!value) return "时间未知";
    const date = ACM.parseDate(value);
    if (!date) return String(value);
    const opts = withDate
      ? { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }
      : { hour: "2-digit", minute: "2-digit", second: "2-digit" };
    return new Intl.DateTimeFormat("zh-CN", opts).format(date);
  };

  ACM.fmtDuration = function (value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return "—";
    if (n < 1000) return Math.round(n) + " ms";
    if (n < 60000) return (n / 1000).toFixed(1) + " s";
    return Math.floor(n / 60000) + "m " + Math.floor((n % 60000) / 1000) + "s";
  };

  ACM.fmtCountdown = function (value) {
    const date = ACM.parseDate(value);
    if (!date) return "重置时间未知";
    const ms = date.getTime();
    if (ms <= Date.now()) return "已到期 · 待新采样";
    const mins = Math.max(1, Math.round((ms - Date.now()) / 60000));
    if (mins < 60) return mins + " 分钟后重置";
    const hours = Math.floor(mins / 60);
    if (hours < 48) return hours + " 小时后重置";
    return Math.floor(hours / 24) + " 天 " + (hours % 24) + " 小时后重置";
  };

  ACM.modelName = function (id) {
    const names = {
      "gemini-4-neon-xhigh": "Gemini 4 Neon · XHigh",
      "gemini-4-neon-high": "Gemini 4 Neon · High",
      "gemini-4-hydrogen-tiered-high": "Gemini 4 Hydrogen",
      "gemini-4-hydrogen-tiered-medium": "Gemini 4 Hydrogen",
      "gpt-6-luna": "GPT-6 Luna",
      "gpt-5.6-luna": "GPT-5.6 Luna",
      "gpt-5.6-terra": "GPT-5.6 Terra",
      "gpt-reserve": "GPT Reserve",
      "deepseek-flash": "DeepSeek Flash",
      "deepseek-v4-pro": "DeepSeek V4 Pro",
      "deepseek-chat": "DeepSeek Chat",
      "deepseek-reasoner": "DeepSeek Reasoner"
    };
    return names[id] || id || "未知模型";
  };

  ACM.isPlainObject = function (value) {
    if (!value || Object.prototype.toString.call(value) !== "[object Object]") return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  };

  ACM.cleanObject = function (value, depth) {
    const level = depth || 0;
    if (level > 24) return null;
    if (Array.isArray(value)) return value.map(function (item) { return ACM.cleanObject(item, level + 1); });
    if (!ACM.isPlainObject(value)) return value;
    const clean = Object.create(null);
    Object.keys(value).forEach(function (key) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return;
      clean[key] = ACM.cleanObject(value[key], level + 1);
    });
    return clean;
  };

  const blockedMarkupKeys = ["inner" + "html", "outer" + "html", "srcdoc"];

  ACM.el = function (tag, attrs) {
    const node = document.createElement(tag);
    const props = attrs && ACM.isPlainObject(attrs) ? attrs : {};
    Object.keys(props).forEach(function (key) {
      const value = props[key];
      if (key === "on") {
        if (value && ACM.isPlainObject(value)) Object.keys(value).forEach(function (eventName) {
          if (typeof value[eventName] === "function") node.addEventListener(eventName, value[eventName]);
        });
        return;
      }
      const lowerKey = key.toLowerCase();
      if (lowerKey.slice(0, 2) === "on" || lowerKey === "style" || blockedMarkupKeys.indexOf(lowerKey) >= 0) {
        throw new TypeError("Unsafe DOM attribute");
      }
      if ((lowerKey === "href" || lowerKey === "src" || lowerKey === "action" || lowerKey === "formaction") && /^\s*(javascript|data|vbscript):/i.test(String(value))) {
        throw new TypeError("Unsafe URL attribute");
      }
      if (value === null || value === undefined || value === false) return;
      if (key === "className") node.className = String(value);
      else if (key === "textContent") node.textContent = String(value);
      else if (key in node && ["value", "checked", "disabled", "selected", "hidden", "open", "tabIndex"].indexOf(key) >= 0) node[key] = value;
      else node.setAttribute(key, value === true ? "" : String(value));
    });
    for (let i = 2; i < arguments.length; i += 1) {
      const child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        child.forEach(function (entry) {
          if (entry !== null && entry !== undefined && entry !== false) {
            node.append(entry instanceof Node ? entry : document.createTextNode(String(entry)));
          }
        });
      } else {
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
      }
    }
    return node;
  };

  ACM.clear = function (node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  };
})();
