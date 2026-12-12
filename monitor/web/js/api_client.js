(function (ACM) {
  "use strict";
  const api = { token: null, live: false, controller: null, pollTimer: null, onSnapshot: null, onStatus: null, stopped: false, query: "", streamGen: 0 };
  function bootstrapToken() {
    let fromHash = "";
    const hash = window.location.hash || "";
    if (hash.slice(0, 7) === "#token=") {
      try { fromHash = decodeURIComponent(hash.slice(7)); } catch (error) { fromHash = hash.slice(7); }
    }
    try {
      if (fromHash) window.sessionStorage.setItem("acm.session.token", fromHash);
      api.token = fromHash || window.sessionStorage.getItem("acm.session.token") || "";
    } catch (error) { api.token = fromHash || ""; }
    if (fromHash) {
      try { window.history.replaceState(null, document.title, window.location.pathname + window.location.search); } catch (error) { window.location.hash = ""; }
    }
    ACM.state.token = api.token;
  }
  bootstrapToken();
  ACM.api = {
    get token() { return api.token; },
    get live() { return api.live; },
    setToken(nextToken) {
      const cleaned = typeof nextToken === "string" ? nextToken.trim() : "";
      api.token = cleaned;
      ACM.state.token = cleaned;
      try {
        if (cleaned) window.sessionStorage.setItem("acm.session.token", cleaned);
        else window.sessionStorage.removeItem("acm.session.token");
      } catch (error) { }
    },
    async request(path, options) {
      if (!api.token) throw new Error("需要本地会话令牌");
      const settings = Object.assign({ method: "GET", cache: "no-store", headers: {} }, options || {});
      settings.headers = Object.assign({}, settings.headers, { "X-ACM-Token": api.token });
      if (settings.body !== undefined) {
        settings.headers["Content-Type"] = "application/json";
        settings.body = typeof settings.body === "string" ? settings.body : JSON.stringify(settings.body);
      }
      const response = await fetch(path, settings);
      let payload = {};
      try { payload = await response.json(); } catch (error) { payload = {}; }
      if (!response.ok) throw new Error(payload.error || ("HTTP " + response.status));
      return ACM.cleanObject(payload);
    },
    async post(path, body) { return this.request(path, { method: "POST", body: body }); },
    async connect(onSnapshot, onStatus) {
      api.onSnapshot = onSnapshot;
      api.onStatus = onStatus;
      api.stopped = false;
      if (window.location.protocol === "file:") {
        api.live = false;
        if (onStatus) onStatus("demo");
        return false;
      }
      if (!/^https?:$/.test(window.location.protocol)) return false;
      if (!api.token) {
        api.live = false;
        if (onStatus) onStatus("locked");
        return false;
      }
      try {
        const health = await this.request("/api/health");
        ACM.state.health = health;
        api.live = true;
        if (onStatus) onStatus("connected");
        const snapshot = await this.request("/api/snapshot" + api.query);
        if (onSnapshot) onSnapshot(snapshot);
        ACM.state.shimSyncEnabled = health.shim_sync_enabled === true;
        ACM.api.restartStream();
        return true;
      } catch (error) {
        api.live = false;
        if (onStatus) onStatus("locked");
        if (onStatus) onStatus("error", error.message);
        return false;
      }
    },
    setQuery(query) { api.query = query || ""; },
    restartStream() {
      api.streamGen += 1;
      api.stopped = false;
      if (api.controller) {
        try { api.controller.abort(); } catch (error) { }
        api.controller = null;
      }
      if (api.pollTimer) {
        window.clearInterval(api.pollTimer);
        api.pollTimer = null;
      }
      if (api.token) ACM.api.runStream(api.streamGen);
    },
    async runStream(generation) {
      const myGen = generation === undefined ? (api.streamGen += 1) : generation;
      let failures = 0, backoff = 1000;
      api.stopped = false;
      while (!api.stopped && api.streamGen === myGen) {
        try {
          const controller = new AbortController();
          api.controller = controller;
          const response = await fetch("/api/stream" + api.query, {
            method: "GET", headers: { "X-ACM-Token": api.token, "Accept": "text/event-stream" },
            cache: "no-store", signal: controller.signal
          });
          if (!response.ok || !response.body || typeof response.body.getReader !== "function") throw new Error("stream unavailable");
          if (api.stopped || api.streamGen !== myGen) break;
          failures = 0; backoff = 1000;
          api.live = true;
          if (api.onStatus) api.onStatus("connected");
          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";
          while (!api.stopped && api.streamGen === myGen) {
            const part = await reader.read();
            if (part.done) break;
            buffer += decoder.decode(part.value, { stream: true });
            let boundary = buffer.indexOf("\n\n");
            while (boundary >= 0) {
              const frame = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              ACM.api.readFrame(frame);
              boundary = buffer.indexOf("\n\n");
            }
          }
          try { reader.releaseLock(); } catch (error) { }
          if (!api.stopped && api.streamGen === myGen) throw new Error("stream closed");
        } catch (error) {
          if (api.stopped || api.streamGen !== myGen) break;
          failures += 1;
          if (failures >= 3) ACM.api.beginPolling();
          api.live = false;
          if (api.onStatus) api.onStatus(failures >= 3 ? "polling" : "reconnecting");
          const wait = Math.min(15000, backoff) + Math.floor(Math.random() * 180);
          await new Promise(function (resolve) { window.setTimeout(resolve, wait); });
          backoff = Math.min(15000, backoff * 2);
        }
      }
    },
    readFrame(frame) {
      let eventName = "message", data = [];
      frame.split("\n").forEach(function (line) {
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.slice(0, 6) === "event:") eventName = line.slice(6).trim();
        else if (line.slice(0, 5) === "data:") data.push(line.slice(5).replace(/^ /, ""));
      });
      if (eventName !== "snapshot" || !data.length) return;
      try {
        const snapshot = ACM.cleanObject(JSON.parse(data.join("\n")));
        if (api.onSnapshot) api.onSnapshot(snapshot);
        if (api.pollTimer) { window.clearInterval(api.pollTimer); api.pollTimer = null; }
        api.live = true;
        if (api.onStatus) api.onStatus("connected");
      } catch (error) {
        if (api.onStatus) api.onStatus("error", "实时快照解析失败");
      }
    },
    beginPolling() {
      if (api.pollTimer) return;
      const poll = async function () {
        if (api.stopped || !api.token) return;
        try {
          const snapshot = await ACM.api.request("/api/snapshot" + api.query);
          if (api.onSnapshot) api.onSnapshot(snapshot);
          if (api.onStatus) api.onStatus("polling");
        } catch (error) {
          if (api.onStatus) api.onStatus("error", error.message);
        }
      };
      poll();
      api.pollTimer = window.setInterval(poll, 4000);
    },
    stop() {
      api.streamGen += 1;
      api.stopped = true;
      if (api.controller) api.controller.abort();
      api.controller = null;
      if (api.pollTimer) window.clearInterval(api.pollTimer);
      api.pollTimer = null;
    }
  };
})(window.ACM);
