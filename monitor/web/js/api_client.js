(function (ACM) {
  "use strict";
  const api = {
    token: "",
    pendingCode: "",
    live: false,
    controller: null,
    pollTimer: null,
    onSnapshot: null,
    onStatus: null,
    stopped: false,
    query: "",
    streamGen: 0
  };

  function clearUrlHash() {
    try {
      window.history.replaceState(null, document.title, window.location.pathname + window.location.search);
    } catch (error) {
      window.location.hash = "";
    }
  }

  function decodeHashValue(raw) {
    try {
      return decodeURIComponent(raw).trim();
    } catch (error) {
      return String(raw || "").trim();
    }
  }

  function bootstrapAuth() {
    const hash = window.location.hash || "";
    let fromTokenHash = "";
    let fromCodeHash = "";

    if (hash.slice(0, 6) === "#code=") {
      fromCodeHash = decodeHashValue(hash.slice(6).split("&")[0]);
      clearUrlHash();
    } else if (hash.slice(0, 7) === "#token=") {
      fromTokenHash = decodeHashValue(hash.slice(7).split("&")[0]);
      clearUrlHash();
    }

    api.pendingCode = fromCodeHash;
    try {
      if (fromTokenHash) window.sessionStorage.setItem("acm.session.token", fromTokenHash);
      api.token = fromTokenHash || window.sessionStorage.getItem("acm.session.token") || "";
    } catch (error) {
      api.token = fromTokenHash || "";
    }
    ACM.state.token = api.token;
  }

  function isAuthStatus(status) {
    return status === 401 || status === 403;
  }

  function lockOut() {
    ACM.api.stop();
    api.live = false;
    ACM.api.setToken("");
    if (api.onStatus) api.onStatus("locked");
  }

  bootstrapAuth();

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

    async exchangeCode(rawCode) {
      const cleaned = typeof rawCode === "string" ? rawCode.trim() : "";
      if (!cleaned) throw new Error("缺少一次性引导码");
      const response = await fetch("/api/auth/exchange", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cleaned })
      });
      let payload = {};
      try { payload = await response.json(); } catch (error) { payload = {}; }
      if (!response.ok || typeof payload.token !== "string" || !payload.token.trim()) {
        const err = new Error(payload.error || ("HTTP " + response.status));
        err.status = response.status;
        throw err;
      }
      this.setToken(payload.token);
      return true;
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
      if (isAuthStatus(response.status) && payload.error !== "shim_sync_disabled") {
        lockOut();
        const authErr = new Error(payload.error || "会话令牌已失效，请重新连接");
        authErr.status = response.status;
        authErr.authLocked = true;
        throw authErr;
      }
      if (!response.ok) {
        const err = new Error(payload.error || ("HTTP " + response.status));
        err.status = response.status;
        throw err;
      }
      return ACM.cleanObject(payload);
    },

    async post(path, body) {
      return this.request(path, { method: "POST", body: body });
    },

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

      if (api.pendingCode) {
        const code = api.pendingCode;
        api.pendingCode = "";
        try {
          await this.exchangeCode(code);
        } catch (error) {
          if (!api.token) {
            api.live = false;
            if (onStatus) onStatus("locked");
            return false;
          }
        }
      }

      if (!api.token) {
        api.live = false;
        if (onStatus) onStatus("locked");
        return false;
      }

      api.streamGen += 1;
      const gen = api.streamGen;
      if (api.controller) {
        try { api.controller.abort(); } catch (error) { }
        api.controller = null;
      }
      if (api.pollTimer) {
        window.clearInterval(api.pollTimer);
        api.pollTimer = null;
      }

      return new Promise(function (resolve) {
        let settled = false;
        const finish = function (ok) {
          if (!settled) {
            settled = true;
            resolve(ok);
          }
        };
        ACM.api.runStream(gen, finish);
      });
    },

    setQuery(query) {
      api.query = query || "";
    },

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

    async runStream(generation, onInitialResult) {
      const myGen = generation === undefined ? (api.streamGen += 1) : generation;
      let failures = 0;
      let backoff = 1000;
      let initialPending = typeof onInitialResult === "function";
      api.stopped = false;

      while (!api.stopped && api.streamGen === myGen) {
        try {
          if (!api.token) {
            if (initialPending) { initialPending = false; onInitialResult(false); }
            break;
          }
          const controller = new AbortController();
          api.controller = controller;
          const response = await fetch("/api/stream" + api.query, {
            method: "GET",
            headers: { "X-ACM-Token": api.token, "Accept": "text/event-stream" },
            cache: "no-store",
            signal: controller.signal
          });

          if (isAuthStatus(response.status)) {
            lockOut();
            if (initialPending) { initialPending = false; onInitialResult(false); }
            return;
          }

          if (!response.ok || !response.body || typeof response.body.getReader !== "function") {
            throw new Error("stream unavailable");
          }
          if (api.stopped || api.streamGen !== myGen) {
            if (initialPending) { initialPending = false; onInitialResult(false); }
            break;
          }

          failures = 0;
          backoff = 1000;
          api.live = true;
          if (api.onStatus) api.onStatus("connected");
          if (initialPending) { initialPending = false; onInitialResult(true); }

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
          if (api.stopped || api.streamGen !== myGen) {
            if (initialPending) { initialPending = false; onInitialResult(false); }
            break;
          }
          failures += 1;
          api.live = false;

          if (initialPending) {
            initialPending = false;
            const pollOk = await ACM.api.beginPolling();
            onInitialResult(pollOk);
            if (!pollOk || api.stopped || !api.token) return;
          } else if (failures >= 2) {
            ACM.api.beginPolling();
          }

          if (api.stopped || !api.token) return;
          if (api.onStatus) api.onStatus(api.pollTimer ? "polling" : "reconnecting");
          const wait = Math.min(15000, backoff) + Math.floor(Math.random() * 180);
          await new Promise(function (resolve) { window.setTimeout(resolve, wait); });
          backoff = Math.min(15000, backoff * 2);
        }
      }
    },

    readFrame(frame) {
      let eventName = "message";
      const data = [];
      frame.split("\n").forEach(function (line) {
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.slice(0, 6) === "event:") eventName = line.slice(6).trim();
        else if (line.slice(0, 5) === "data:") data.push(line.slice(5).replace(/^ /, ""));
      });
      if (eventName !== "snapshot" || !data.length) return;
      try {
        const snapshot = ACM.cleanObject(JSON.parse(data.join("\n")));
        if (typeof snapshot.shim_sync_enabled === "boolean") {
          ACM.state.shimSyncEnabled = snapshot.shim_sync_enabled;
          ACM.state.health = Object.assign({}, ACM.state.health || {}, { shim_sync_enabled: snapshot.shim_sync_enabled });
        }
        if (api.pollTimer) {
          window.clearInterval(api.pollTimer);
          api.pollTimer = null;
        }
        api.live = true;
        if (api.onStatus) api.onStatus("connected");
        if (api.onSnapshot) api.onSnapshot(snapshot);
      } catch (error) {
        if (api.onStatus) api.onStatus("error", "实时快照解析失败");
      }
    },

    async beginPolling() {
      if (api.pollTimer) return true;
      const pollOnce = async function () {
        if (api.stopped || !api.token) return false;
        try {
          const snapshot = await ACM.api.request("/api/snapshot" + api.query);
          if (typeof snapshot.shim_sync_enabled === "boolean") {
            ACM.state.shimSyncEnabled = snapshot.shim_sync_enabled;
            ACM.state.health = Object.assign({}, ACM.state.health || {}, { shim_sync_enabled: snapshot.shim_sync_enabled });
          }
          if (api.onStatus) api.onStatus("polling");
          if (api.onSnapshot) api.onSnapshot(snapshot);
          return true;
        } catch (error) {
          if (error && error.authLocked) return false;
          if (api.onStatus) api.onStatus("error", error.message);
          return false;
        }
      };
      const firstOk = await pollOnce();
      if (!api.stopped && api.token && !api.pollTimer) {
        api.pollTimer = window.setInterval(pollOnce, 4000);
      }
      return firstOk;
    },

    stop() {
      api.streamGen += 1;
      api.stopped = true;
      if (api.controller) {
        try { api.controller.abort(); } catch (error) { }
      }
      api.controller = null;
      if (api.pollTimer) window.clearInterval(api.pollTimer);
      api.pollTimer = null;
    }
  };
})(window.ACM);
