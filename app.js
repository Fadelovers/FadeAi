(function () {
  "use strict";

  var DEFAULT_ENDPOINT = "https://api.commandcode.ai/provider/v1";
  var LS_SETTINGS = "ccgoat.settings";
  var LS_CHATS = "ccgoat.chats";

  var $ = function (id) { return document.getElementById(id); };

  var els = {
    main: $("main"), msgList: $("msgList"), input: $("input"),
    btnSend: $("btnSend"), btnStop: $("btnStop"),
    btnDrawer: $("btnDrawer"), drawer: $("drawer"), btnCloseDrawer: $("btnCloseDrawer"),
    btnNewChat: $("btnNewChat"), chatItems: $("chatItems"),
    btnModel: $("btnModel"), modelSheet: $("modelSheet"),
    btnSettings: $("btnSettings"),
    modelSearch: $("modelSearch"), modelList: $("modelList"),
    modelManual: $("modelManual"), btnModelManual: $("btnModelManual"),
    modelStatus: $("modelStatus"), modelLabel: $("modelLabel"),
    settingsSheet: $("settingsSheet"),
    setEndpoint: $("setEndpoint"), setKey: $("setKey"),
    connStatus: $("connStatus"), btnTest: $("btnTest"), btnSave: $("btnSave"),
    btnWipe: $("btnWipe"), scrim: $("scrim"), composer: $("composer"),
    attachRow: $("attachRow"), fileInput: $("fileInput"), attachStatus: $("attachStatus")
  };

  var state = {
    settings: { endpoint: DEFAULT_ENDPOINT, key: "", model: "" },
    chats: [],
    activeId: null,
    models: [],
    streaming: false,
    abort: null,
    overlay: null
  };

  var pending = [];

  function saveStore() {
    var write = function () {
      localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings));
      localStorage.setItem(LS_CHATS, JSON.stringify(state.chats));
      localStorage.setItem(LS_CHATS + ".active", state.activeId || "");
    };
    try { write(); return; } catch (e) { /* переполнение: чистим вложения */ }
    for (var guard = 0; guard < 30; guard++) {
      var stripped = false;
      for (var ci = state.chats.length - 1; ci >= 0 && !stripped; ci--) {
        var ms = state.chats[ci].messages;
        for (var mi = 0; mi < ms.length && !stripped; mi++) {
          var at = ms[mi].attachments;
          if (!at) continue;
          for (var ai = 0; ai < at.length; ai++) {
            if (at[ai].b64) { at[ai].b64 = ""; stripped = true; break; }
          }
        }
      }
      if (!stripped) break;
      try { write(); return; } catch (e2) { /* продолжаем чистить */ }
    }
  }

  function loadStore() {
    try {
      var s = localStorage.getItem(LS_SETTINGS);
      if (s) {
        var p = JSON.parse(s);
        if (p && typeof p === "object") {
          state.settings.endpoint = typeof p.endpoint === "string" && p.endpoint ? p.endpoint : DEFAULT_ENDPOINT;
          state.settings.key = typeof p.key === "string" ? p.key : "";
          state.settings.model = typeof p.model === "string" ? p.model : "";
        }
      }
      var c = localStorage.getItem(LS_CHATS);
      if (c) {
        var arr = JSON.parse(c);
        if (Array.isArray(arr)) state.chats = arr;
      }
      if (state.chats.length) {
        var saved = localStorage.getItem(LS_CHATS + ".active");
        state.activeId = state.chats.some(function (x) { return x.id === saved; })
          ? saved
          : state.chats[0].id;
      }
      for (var ri = 0; ri < state.chats.length; ri++) {
        var rc = state.chats[ri];
        if (rc.streaming) rc.streaming = false;
        var rms = rc.messages || [];
        for (var rj = 0; rj < rms.length; rj++) {
          if (rms[rj].streaming) {
            rms[rj].streaming = false;
            if (!rms[rj].content) {
              rms[rj] = { role: "assistant", error: "Генерация прервалась при перезагрузке страницы. Нажми Повторить.", ts: rms[rj].ts || Date.now() };
            }
          }
        }
      }
    } catch (e) { /* приватный режим: работаем в памяти */ }
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function activeChat() {
    for (var i = 0; i < state.chats.length; i++) {
      if (state.chats[i].id === state.activeId) return state.chats[i];
    }
    return null;
  }

  function currentModel() {
    var c = activeChat();
    return (c && c.model) || state.settings.model || "";
  }

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function renderMarkdown(text) {
    if (window.marked && window.DOMPurify) {
      try {
        return DOMPurify.sanitize(marked.parse(text, { breaks: true, gfm: true }));
      } catch (e) { /* падаем в обычный текст */ }
    }
    return "<p>" + escapeHtml(text).replace(/\n/g, "<br>") + "</p>";
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  function apiUrl(path) {
    return state.settings.endpoint.replace(/\/+$/, "") + path;
  }

  function apiHeaders() {
    return {
      "Authorization": "Bearer " + state.settings.key,
      "Content-Type": "application/json"
    };
  }

  function friendlyError(status, body) {
    if (status === 401 || status === 403) return "Ключ не принят (" + status + "). Проверь ключ в настройках.";
    if (status === 404) return "Эндпоинт не найден (404). Проверь адрес API в настройках.";
    if (status === 429) return "Лимит или квота исчерпаны (429). Проверь расход в Studio или подожди окно лимита.";
    if (status >= 500) return "Сервер ответил ошибкой (" + status + "). Попробуй ещё раз позже.";
    if (status === 400 && body) return "Запрос отклонён (400): " + body;
    return "Ошибка " + (status || "сети") + (body ? ": " + body : "") + ". Проверь соединение и настройки.";
  }

  function netErrorHint(e) {
    var hint = "Нет сети или сервер недоступен.";
    if (location.protocol === "file:") {
      hint += " Если открыл файл напрямую, браузер может блокировать запрос из-за CORS: размести файл на https-хостинге.";
    }
    return hint + (e && e.message ? " (" + e.message + ")" : "");
  }

  // ---------- вложения ----------

  function flashAttach(text) {
    els.attachStatus.textContent = text;
    setTimeout(function () {
      if (els.attachStatus.textContent === text) els.attachStatus.textContent = "";
    }, 4000);
  }

  function readAsDataURL(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error("Файл не читается.")); };
      r.readAsDataURL(file);
    });
  }

  function readAsText(file, cap) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error("Файл не читается.")); };
      r.readAsText(cap ? file.slice(0, cap) : file);
    });
  }

  function readAsBytes(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(new Uint8Array(r.result)); };
      r.onerror = function () { reject(new Error("Файл не читается.")); };
      r.readAsArrayBuffer(file);
    });
  }

  function looksBinary(bytes) {
    var bad = 0;
    var n = Math.min(bytes.length, 1024);
    for (var i = 0; i < n; i++) {
      var b = bytes[i];
      if (b === 0 || (b < 9) || (b > 13 && b < 32 && b !== 27)) bad++;
    }
    return bad / n > 0.1;
  }

  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error("Картинка не распознана.")); };
      img.src = url;
    });
  }

  function processImage(file) {
    return readAsDataURL(file).then(function (dataUrl) {
      return loadImage(dataUrl).then(function (img) {
        var w = img.naturalWidth, h = img.naturalHeight;
        var mime = file.type || "image/png";
        var b64 = String(dataUrl).split(",")[1];
        if (file.size > 1200000 || Math.max(w, h) > 2200) {
          var s = Math.min(1568 / Math.max(w, h), 1);
          var c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(w * s));
          c.height = Math.max(1, Math.round(h * s));
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          var small = c.toDataURL("image/jpeg", 0.85);
          b64 = small.split(",")[1];
          mime = "image/jpeg";
          w = c.width;
          h = c.height;
        }
        return { kind: "image", name: file.name, mime: mime, b64: b64, w: w, h: h };
      });
    });
  }

  function handleFiles(files) {
    var queue = [];
    for (var i = 0; i < files.length; i++) queue.push(files[i]);
    return queue.reduce(function (chain, file) {
      return chain.then(function () {
        if (file.type && file.type.indexOf("image/") === 0) {
          return processImage(file).then(function (a) {
            pending.push(a);
            renderAttach();
          }).catch(function (e) {
            flashAttach(e.message || "Картинку не удалось обработать.");
          });
        }
        return readAsBytes(file.slice(0, 1024)).then(function (bytes) {
          if (looksBinary(bytes)) {
            flashAttach("«" + file.name + "»: бинарный файл текстом не передать. Возьми фото или текстовый файл.");
            return null;
          }
          var cap = file.size > 400000 ? 400000 : null;
          return readAsText(file, cap).then(function (text) {
            pending.push({ kind: "file", name: file.name, size: file.size, text: text });
            renderAttach();
          });
        }).catch(function (e) {
          flashAttach(e.message || "Файл не удалось прочитать.");
        });
      });
    }, Promise.resolve());
  }

  function dataUrlOf(a) {
    return "data:" + a.mime + ";base64," + a.b64;
  }

  function renderAttach() {
    var row = els.attachRow;
    row.innerHTML = "";
    row.hidden = !pending.length;
    pending.forEach(function (a, idx) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = a.kind === "image" ? "thumb" : "file-chip";
      b.setAttribute("aria-label", "Убрать: " + a.name);
      b.title = "Убрать";
      if (a.kind === "image") {
        var img = document.createElement("img");
        img.src = dataUrlOf(a);
        img.width = a.w;
        img.height = a.h;
        img.alt = "";
        var rm = document.createElement("span");
        rm.className = "rm";
        rm.textContent = "×";
        rm.setAttribute("aria-hidden", "true");
        b.appendChild(img);
        b.appendChild(rm);
      } else {
        var s = document.createElement("span");
        s.textContent = a.name;
        var rm2 = document.createElement("span");
        rm2.className = "rm";
        rm2.textContent = "×";
        rm2.setAttribute("aria-hidden", "true");
        b.appendChild(s);
        b.appendChild(rm2);
      }
      b.addEventListener("click", function () {
        pending.splice(idx, 1);
        renderAttach();
      });
      row.appendChild(b);
    });
    updateSendState();
  }

  // ---------- модели ----------

  function fetchModels() {
    return fetch(apiUrl("/models"), { headers: { "Content-Type": "application/json" } })
      .then(function (res) {
        if (!res.ok) throw new Error(friendlyError(res.status, ""));
        return res.json();
      })
      .then(function (j) {
        var list = (j && j.data) || j || [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
          var m = list[i];
          if (!m || !m.id) continue;
          out.push({ id: m.id, name: m.name || m.display_name || m.id, endpoints: m.supported_endpoints || [] });
        }
        out.sort(function (a, b) { return a.id.localeCompare(b.id); });
        state.models = out;
        return out;
      });
  }

  function renderModelSheet(filter) {
    var wrap = els.modelList;
    wrap.innerHTML = "";
    var f = (filter || "").toLowerCase();
    var shown = 0;
    for (var i = 0; i < state.models.length; i++) {
      var m = state.models[i];
      var hay = (m.id + " " + m.name).toLowerCase();
      if (f && hay.indexOf(f) === -1) continue;
      shown++;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "model-row" + (m.id === currentModel() ? " active" : "");
      b.setAttribute("role", "option");
      b.innerHTML = '<span class="id"></span><span class="name"></span>';
      b.querySelector(".id").textContent = m.id;
      b.querySelector(".name").textContent = m.name;
      b.addEventListener("click", function (id) {
        return function () { pickModel(id); };
      }(m.id));
      wrap.appendChild(b);
    }
    if (!shown) {
      var p = document.createElement("p");
      p.className = "models-loading";
      p.textContent = state.models.length
        ? "Ничего не найдено по запросу."
        : "Список моделей пуст. Проверь соединение в настройках или впиши id вручную ниже.";
      wrap.appendChild(p);
    }
  }

  function pickModel(id) {
    var c = activeChat();
    state.settings.model = id;
    if (c) c.model = id;
    saveStore();
    closeOverlay();
    updateModelChip();
  }

  function updateModelChip() {
    var id = currentModel();
    var missing = id && state.models.length && !findModel(id);
    els.modelLabel.textContent = id ? (missing ? id + " (недоступна)" : id) : "Модель";
  }

  var pendingModelErr = "";

  function loadModelsQuiet() {
    els.modelStatus.textContent = "Загружаю список моделей...";
    els.modelStatus.className = "status";
    fetchModels().then(function (list) {
      if (pendingModelErr) {
        els.modelStatus.textContent = pendingModelErr;
        els.modelStatus.className = "status err";
        pendingModelErr = "";
      } else {
        els.modelStatus.textContent = "Доступно моделей: " + list.length;
        els.modelStatus.className = "status ok";
      }
      renderModelSheet(els.modelSearch.value);
      updateModelChip();
    }).catch(function (e) {
      pendingModelErr = "";
      els.modelStatus.textContent = e.message || "Не удалось загрузить список моделей.";
      els.modelStatus.className = "status err";
      renderModelSheet(els.modelSearch.value);
    });
  }

  // ---------- чаты ----------

  function ensureChat() {
    var c = activeChat();
    if (c) return c;
    c = { id: uid(), title: "Новый чат", model: "", messages: [], createdAt: Date.now() };
    state.chats.unshift(c);
    state.activeId = c.id;
    return c;
  }

  function renderChatItems() {
    var wrap = els.chatItems;
    wrap.innerHTML = "";
    if (!state.chats.length) {
      var p = document.createElement("p");
      p.className = "models-loading";
      p.textContent = "Чатов пока нет. Начни первый.";
      wrap.appendChild(p);
      return;
    }
    for (var i = 0; i < state.chats.length; i++) {
      (function (c) {
        var row = document.createElement("div");
        row.className = "chat-item" + (c.id === state.activeId ? " active" : "");
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
        var t = document.createElement("span");
        t.textContent = c.title || "Новый чат";
        row.appendChild(t);
        var del = document.createElement("button");
        del.className = "icon-btn del";
        del.setAttribute("aria-label", "Удалить чат: " + (c.title || "Новый чат"));
        del.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>';
        del.addEventListener("click", function (e) {
          e.stopPropagation();
          if (confirm("Удалить чат «" + (c.title || "Новый чат") + "»?")) {
            state.chats = state.chats.filter(function (x) { return x.id !== c.id; });
            if (state.activeId === c.id) state.activeId = state.chats.length ? state.chats[0].id : null;
            saveStore();
            renderChatItems();
            renderMessages();
          }
        });
        row.appendChild(del);
        function open() {
          state.activeId = c.id;
          saveStore();
          closeOverlay();
          renderChatItems();
          renderMessages();
          els.input.focus({ preventScroll: true });
        }
        row.addEventListener("click", open);
        row.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
        });
        wrap.appendChild(row);
      })(state.chats[i]);
    }
  }

  function renderMessages() {
    var c = activeChat();
    els.msgList.innerHTML = "";
    if (!c || !c.messages.length) {
      var empty = document.createElement("div");
      empty.className = "chat-empty";
      if (!state.settings.key) {
        empty.innerHTML = '<strong>Нет ключа API</strong><p>Chat GOAT работает с Provider API Command Code. Открой настройки и вставь свой ключ.</p>';
        var b = document.createElement("button");
        b.className = "btn btn-accent";
        b.type = "button";
        b.textContent = "Открыть настройки";
        b.addEventListener("click", function () { openSettings(); });
        empty.appendChild(b);
      } else {
        empty.innerHTML = '<strong>Начни переписку</strong><p>' + (state.models.length ? "Моделей доступно: " + state.models.length : "Модель можно выбрать в шапке") + "</p>";
      }
      els.msgList.appendChild(empty);
      updateModelChip();
      return;
    }
    for (var i = 0; i < c.messages.length; i++) {
      var m = c.messages[i];
      if (m.error) appendErrorNode(m, i === c.messages.length - 1);
      else appendMessageNode(m, !!m.streaming);
    }
    updateModelChip();
    updateStreamUI();
    ensureElapsedTimer();
    scrollBottom(false);
  }

  function scrollBottom(smooth) {
    els.main.scrollTo({ top: els.main.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }

  function appendMessageNode(m, isStreaming) {
    var wrap = document.createElement("div");
    wrap.className = "msg " + m.role;

    var bubble = document.createElement("div");
    bubble.className = "bubble";
    var atts = m.attachments;
    if (atts && atts.length) {
      var box = document.createElement("div");
      box.className = "att-imgs";
      for (var ai = 0; ai < atts.length; ai++) {
        var a = atts[ai];
        if (a.kind === "image" && a.b64) {
          var im = document.createElement("img");
          im.src = dataUrlOf(a);
          im.width = a.w;
          im.height = a.h;
          im.alt = "Прикреплённое фото: " + (a.name || "изображение");
          box.appendChild(im);
        } else if (a.kind === "image") {
          var d = document.createElement("span");
          d.className = "dropped";
          d.textContent = "фото удалено из памяти";
          box.appendChild(d);
        } else {
          var fc = document.createElement("span");
          fc.className = "file-att";
          fc.textContent = a.name;
          box.appendChild(fc);
        }
      }
      bubble.appendChild(box);
    }
    var textHost = document.createElement("div");
    if (isStreaming) {
      textHost.innerHTML = renderMarkdown(m.content) + '<span class="caret" aria-hidden="true"></span>';
    } else {
      textHost.innerHTML = renderMarkdown(m.content);
    }
    bubble.appendChild(textHost);
    wrap.appendChild(bubble);
    decorateCodeBlocks(textHost, m.content);

    var meta = document.createElement("div");
    meta.className = "msg-meta";
    var time = document.createElement("span");
    time.textContent = fmtTime(m.ts || Date.now());
    meta.appendChild(time);
    if (isStreaming) {
      var el = document.createElement("span");
      el.id = "elapsed";
      el.textContent = "генерация: " + fmtElapsed(Date.now() - (m.ts || Date.now()));
      meta.appendChild(el);
    }
    if (!isStreaming) {
      var acts = document.createElement("div");
      acts.className = "msg-actions";
      var copy = document.createElement("button");
      copy.type = "button";
      copy.className = "icon-btn";
      copy.textContent = "Копировать";
      copy.addEventListener("click", function () { copyText(m.content); });
      acts.appendChild(copy);
      var c = activeChat();
      var isLastAssistant = c && c.messages.length && c.messages[c.messages.length - 1] === m && m.role === "assistant";
      if (isLastAssistant) {
        var re = document.createElement("button");
        re.type = "button";
        re.className = "icon-btn";
        re.textContent = "Заново";
        re.addEventListener("click", function () { regenerate(); });
        acts.appendChild(re);
      }
      meta.appendChild(acts);
    }
    wrap.appendChild(meta);
    els.msgList.appendChild(wrap);
    return wrap;
  }

  function appendErrorNode(m, withActions) {
    var wrap = document.createElement("div");
    wrap.className = "msg assistant";
    var box = document.createElement("div");
    box.className = "msg-err";
    var p = document.createElement("p");
    p.textContent = m.error;
    box.appendChild(p);
    var small = document.createElement("small");
    small.textContent = "Запрос не удался: проверь ключ, адрес или сеть.";
    box.appendChild(small);
    if (withActions) {
      var row = document.createElement("div");
      row.className = "err-row";
      var retry = document.createElement("button");
      retry.className = "btn";
      retry.type = "button";
      retry.textContent = "Повторить";
      retry.addEventListener("click", function () { retryLast(); });
      row.appendChild(retry);
      if (/(401|403)/.test(m.error)) {
        var st = document.createElement("button");
        st.className = "btn";
        st.type = "button";
        st.textContent = "Настройки";
        st.addEventListener("click", function () { openSettings(); });
        row.appendChild(st);
      }
      var c = activeChat();
      var mi = c ? c.messages.indexOf(m) : -1;
      var prev = mi > 0 ? c.messages[mi - 1] : null;
      var hasImgs = !!(prev && prev.attachments && prev.attachments.some(function (x) { return x.kind === "image"; }));
      if (hasImgs) {
        var hint = document.createElement("small");
        hint.textContent = "Модель не приняла фото: у выбранной модели, скорее всего, нет зрения. Возьми Gemini, GPT, Claude или модель с Vision в названии.";
        box.appendChild(hint);
        var noImg = document.createElement("button");
        noImg.className = "btn";
        noImg.type = "button";
        noImg.textContent = "Повторить без фото";
        noImg.addEventListener("click", function () { retryWithoutImages(); });
        row.appendChild(noImg);
      }
      box.appendChild(row);
    }
    wrap.appendChild(box);
    els.msgList.appendChild(wrap);
  }

  function decorateCodeBlocks(bubble, raw) {
    var pres = bubble.querySelectorAll("pre");
    for (var i = 0; i < pres.length; i++) {
      (function (pre) {
        if (pre.parentElement && pre.parentElement.classList.contains("code-head")) return;
        var head = document.createElement("div");
        head.className = "code-head";
        var label = document.createElement("span");
        var codeEl = pre.querySelector("code");
        var cls = codeEl ? (codeEl.className || "") : "";
        var lang = (cls.match(/language-([\w-]+)/) || [])[1] || "код";
        label.textContent = lang;
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "icon-btn";
        btn.textContent = "Копировать";
        btn.addEventListener("click", function () { copyText(codeEl ? codeEl.textContent : pre.textContent); });
        head.appendChild(label);
        head.appendChild(btn);
        pre.parentElement.insertBefore(head, pre);
      })(pres[i]);
    }
  }

  function copyText(text) {
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) { /* ничего */ }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(fallback);
    } else {
      fallback();
    }
  }

  // ---------- отправка ----------

  var streamCtx = null;
  var watchdog = null;
  var elapsedTimer = null;

  function updateStreamUI() {
    var on = !!streamCtx;
    els.btnSend.hidden = on;
    els.btnStop.hidden = !on;
    updateSendState();
  }

  function updateSendState() {
    els.btnSend.disabled = !!streamCtx || (!els.input.value.trim() && !pending.length) || !state.settings.key;
  }

  function startWatchdog() {
    stopWatchdog();
    watchdog = setInterval(function () {
      if (!streamCtx) return;
      if (Date.now() - streamCtx.lastDataAt > 90000) {
        if (state.abort) state.abort.abort();
        finishStream(streamCtx, new Error("Сервер молчал 90 секунд, я остановил запрос по таймауту. Попробуй ещё раз или возьми модель побыстрее."));
      }
    }, 5000);
  }

  function stopWatchdog() {
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
  }

  function fmtElapsed(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return s >= 60 ? Math.floor(s / 60) + " мин " + (s % 60) + " с" : s + " с";
  }

  function ensureElapsedTimer() {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
    if (!streamCtx) return;
    elapsedTimer = setInterval(function () {
      var el = document.getElementById("elapsed");
      if (!el || !streamCtx) {
        if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
        return;
      }
      el.textContent = "генерация: " + fmtElapsed(Date.now() - streamCtx.msg.ts);
    }, 1000);
  }

  var IMAGE_CONTEXT_LIMIT = 6;

  function contentFor(m, wire, seen, total) {
    var atts = m.attachments;
    if (!atts || !atts.length) return m.content;
    var parts = [];
    if (m.content) parts.push({ type: "text", text: m.content });
    for (var i = 0; i < atts.length; i++) {
      var a = atts[i];
      if (a.kind === "image" && a.b64) {
        seen.n++;
        if (seen.n <= total - IMAGE_CONTEXT_LIMIT) {
          parts.push({ type: "text", text: "[фото из более ранней истории, опущено для скорости]" });
          continue;
        }
        if (wire === "anthropic") {
          parts.push({ type: "image", source: { type: "base64", media_type: a.mime, data: a.b64 } });
        } else {
          parts.push({ type: "image_url", image_url: { url: dataUrlOf(a) } });
        }
      } else if (a.kind === "image") {
        parts.push({ type: "text", text: "[фото удалено из локальной памяти]" });
      } else if (a.text != null) {
        parts.push({ type: "text", text: "[Файл " + a.name + "]\n" + a.text });
      }
    }
    return parts;
  }

  function buildPayloadMessages(chat, wire) {
    var msgs = [];
    var sys = chat.system || "";
    if (sys) msgs.push({ role: "system", content: sys });
    var total = 0;
    for (var t = 0; t < chat.messages.length; t++) {
      var tm = chat.messages[t];
      if (tm.error || !tm.attachments) continue;
      for (var ta = 0; ta < tm.attachments.length; ta++) {
        if (tm.attachments[ta].kind === "image" && tm.attachments[ta].b64) total++;
      }
    }
    var seen = { n: 0 };
    for (var i = 0; i < chat.messages.length; i++) {
      var m = chat.messages[i];
      if (m.error) continue;
      msgs.push({ role: m.role, content: contentFor(m, wire, seen, total) });
    }
    return msgs;
  }

  function findModel(id) {
    for (var i = 0; i < state.models.length; i++) {
      if (state.models[i].id === id) return state.models[i];
    }
    return null;
  }

  function wireFor(modelId) {
    var m = findModel(modelId);
    if (m && m.endpoints && m.endpoints.length) {
      if (m.endpoints.indexOf("/chat/completions") !== -1) return "openai";
      if (m.endpoints.indexOf("/messages") !== -1) return "anthropic";
    }
    return "openai";
  }

  function requestCompletion(chat, onDelta) {
    var controller = new AbortController();
    state.abort = controller;
    var modelId = currentModel();
    var wire = wireFor(modelId);
    var url, headers, body;
    if (wire === "anthropic") {
      var sys = [], msgs = [];
      var base = buildPayloadMessages(chat, wire);
      for (var i = 0; i < base.length; i++) {
        if (base[i].role === "system") sys.push(base[i].content);
        else msgs.push(base[i]);
      }
      headers = apiHeaders();
      headers["x-api-key"] = state.settings.key;
      headers["anthropic-version"] = "2023-06-01";
      body = { model: modelId, max_tokens: 8192, messages: msgs, stream: true };
      if (sys.length) body.system = sys.join("\n");
      url = apiUrl("/messages");
    } else {
      headers = apiHeaders();
      body = { model: modelId || undefined, messages: buildPayloadMessages(chat, wire), stream: true };
      url = apiUrl("/chat/completions");
    }
    return fetch(url, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body),
      signal: controller.signal
    }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return null; }).then(function (j) {
          var body = "";
          if (j) {
            if (j.error && j.error.message) body = j.error.message;
            else if (typeof j.error === "string") body = j.error;
            else body = JSON.stringify(j).slice(0, 300);
          }
          var err = new Error(friendlyError(res.status, body));
          err.status = res.status;
          throw err;
        });
      }
      var ct = res.headers.get("content-type") || "";
      if (ct.indexOf("application/json") !== -1 && ct.indexOf("event-stream") === -1) {
        return res.json().then(function (j) {
          var txt = "";
          if (j.choices && j.choices[0] && j.choices[0].message) txt = j.choices[0].message.content || "";
          else if (j.content && j.content[0] && j.content[0].text) txt = j.content[0].text;
          if (txt) onDelta(txt);
          return;
        });
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          buffer += decoder.decode(r.value, { stream: true });
          var lines = buffer.split("\n");
          buffer = lines.pop();
          for (var i = 0; i < lines.length; i++) {
            var line = lines[i].trim();
            if (line.indexOf("data:") !== 0) continue;
            var payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            var j;
            try { j = JSON.parse(payload); } catch (e) { continue; }
            var piece = "";
            if (j.type === "content_block_delta" && j.delta && j.delta.text) piece = j.delta.text;
            else if (j.choices && j.choices[0]) {
              var d = j.choices[0].delta || j.choices[0].message || {};
              piece = d.content || "";
            }
            if (piece) onDelta(piece);
          }
          return pump();
        });
      }
      return pump();
    });
  }

  function send() {
    var text = els.input.value.trim();
    if ((!text && !pending.length) || streamCtx || !state.settings.key) return;
    if (!currentModel()) {
      openModelSheet("Сначала выбери модель.");
      return;
    }
    if (state.models.length && !findModel(currentModel())) {
      openModelSheet("Модель «" + currentModel() + "» недоступна, её сняли с раздачи. Выбери другую из списка.");
      return;
    }
    var chat = ensureChat();
    if (chat.messages.length === 0) {
      var title = text || (pending[0] && pending[0].name) || "Новый чат";
      chat.title = title.length > 34 ? title.slice(0, 34) + "…" : title;
    }
    var atts = pending.slice();
    pending = [];
    els.input.value = "";
    autosize();
    renderAttach();
    chat.messages.push({ role: "user", content: text, attachments: atts.length ? atts : null, ts: Date.now() });
    saveStore();
    var empty = els.msgList.querySelector(".chat-empty");
    if (empty) empty.remove();
    appendMessageNode(chat.messages[chat.messages.length - 1], false);
    scrollBottom(true);
    renderChatItems();
    streamAssistant(chat);
  }

  function streamAssistant(chat) {
    if (streamCtx) return;
    var a = { role: "assistant", content: "", ts: Date.now(), streaming: true };
    chat.messages.push(a);
    chat.streaming = true;
    saveStore();
    streamCtx = { chat: chat, msg: a, lastSaveAt: Date.now(), lastDataAt: Date.now() };
    state.abort = null;
    updateStreamUI();
    ensureElapsedTimer();
    startWatchdog();
    if (activeChat() === chat) renderMessages();
    else renderChatItems();
    var dirty = false, raf = 0;
    function tick() {
      raf = 0;
      if (!dirty) return;
      dirty = false;
      if (!streamCtx || activeChat() !== chat) return;
      var nodes = els.msgList.querySelectorAll(".msg.assistant");
      var n = nodes.length ? nodes[nodes.length - 1] : null;
      if (!n) return;
      var bubble = n.querySelector(".bubble");
      if (!bubble) return;
      bubble.innerHTML = renderMarkdown(a.content) + '<span class="caret" aria-hidden="true"></span>';
      decorateCodeBlocks(bubble, a.content);
      var nearBottom = els.main.scrollHeight - els.main.scrollTop - els.main.clientHeight < 140;
      if (nearBottom) scrollBottom(false);
    }
    function scheduleSave() {
      var now = Date.now();
      if (now - streamCtx.lastSaveAt > 2500) {
        streamCtx.lastSaveAt = now;
        saveStore();
      }
    }
    requestCompletion(chat, function (piece) {
      streamCtx.lastDataAt = Date.now();
      a.content += piece;
      dirty = true;
      if (!raf) raf = requestAnimationFrame(tick);
      scheduleSave();
    }).then(function () {
      finishStream(streamCtx, null);
    }).catch(function (e) {
      finishStream(streamCtx, e);
    });
  }

  function finishStream(ctx, e) {
    if (!ctx || streamCtx !== ctx) return;
    streamCtx = null;
    stopWatchdog();
    ensureElapsedTimer();
    var chat = ctx.chat, a = ctx.msg;
    chat.streaming = false;
    a.streaming = false;
    state.abort = null;
    if (e) {
      if (e.name === "AbortError" && a.content) {
        // стоп пользователем: частичный ответ остаётся как обычное сообщение
      } else {
        chat.messages.pop();
        chat.messages.push({
          role: "assistant",
          error: (e.name === "AbortError") ? "Генерация остановлена." : (e.message || netErrorHint(e)),
          ts: Date.now()
        });
      }
    } else if (!a.content) {
      a.content = "(пустой ответ модели)";
    }
    saveStore();
    updateStreamUI();
    renderChatItems();
    if (activeChat() === chat) renderMessages();
  }

  function stop() {
    if (state.abort) state.abort.abort();
  }

  function regenerate() {
    var chat = activeChat();
    if (!chat || streamCtx) return;
    var last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== "assistant") return;
    chat.messages.pop();
    renderMessages();
    saveStore();
    streamAssistant(chat);
  }

  function retryWithoutImages() {
    var chat = activeChat();
    if (!chat || streamCtx) return;
    var last = chat.messages[chat.messages.length - 1];
    if (!last || !last.error) return;
    chat.messages.pop();
    var prev = chat.messages[chat.messages.length - 1];
    if (prev && prev.attachments) {
      var kept = prev.attachments.filter(function (x) { return x.kind !== "image"; });
      prev.attachments = kept.length ? kept : null;
      saveStore();
    }
    renderMessages();
    streamAssistant(chat);
  }

  function retryLast() {
    var chat = activeChat();
    if (!chat || streamCtx) return;
    var last = chat.messages[chat.messages.length - 1];
    if (!last || !last.error) return;
    chat.messages.pop();
    renderMessages();
    saveStore();
    streamAssistant(chat);
  }

  // ---------- оверлеи ----------

  function openOverlay(panel, opener) {
    if (panel._hideTimer) { clearTimeout(panel._hideTimer); panel._hideTimer = null; }
    closeOverlay(true);
    panel.hidden = false;
    requestAnimationFrame(function () { panel.classList.add("show"); });
    els.scrim.classList.add("show");
    state.overlay = { panel: panel, opener: opener || document.activeElement };
    var focusable = panel.querySelector("input, textarea, button");
    if (focusable) focusable.focus({ preventScroll: true });
  }

  function closeOverlay(silent) {
    if (!state.overlay) return;
    var o = state.overlay;
    state.overlay = null;
    o.panel.classList.remove("show");
    els.scrim.classList.remove("show");
    o.panel._hideTimer = setTimeout(function () {
      if (!(state.overlay && state.overlay.panel === o.panel)) o.panel.hidden = true;
      o.panel._hideTimer = null;
    }, 220);
    if (!silent && o.opener && o.opener.focus) o.opener.focus({ preventScroll: true });
  }

  function openDrawer() { renderChatItems(); openOverlay(els.drawer, els.btnDrawer); }
  function openModelSheet(errText) {
    pendingModelErr = errText || "";
    renderModelSheet(els.modelSearch.value);
    loadModelsQuiet();
    openOverlay(els.modelSheet, els.btnModel);
    if (pendingModelErr) {
      els.modelStatus.textContent = pendingModelErr;
      els.modelStatus.className = "status err";
    }
  }
  function openSettings() {
    els.setEndpoint.value = state.settings.endpoint;
    els.setKey.value = state.settings.key;
    els.connStatus.textContent = "";
    els.connStatus.className = "status";
    openOverlay(els.settingsSheet, null);
  }

  // ---------- события ----------

  function autosize() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 150) + "px";
  }

  els.input.addEventListener("input", function () { autosize(); updateSendState(); });
  els.input.addEventListener("keydown", function (e) {
    var touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (e.key === "Enter" && !e.shiftKey && !touch) {
      e.preventDefault();
      send();
    }
  });
  els.composer.addEventListener("submit", function (e) { e.preventDefault(); send(); });
  els.btnStop.addEventListener("click", stop);

  els.fileInput.addEventListener("change", function () {
    if (els.fileInput.files && els.fileInput.files.length) {
      handleFiles(els.fileInput.files);
      els.fileInput.value = "";
    }
  });

  els.btnDrawer.addEventListener("click", openDrawer);
  els.btnCloseDrawer.addEventListener("click", function () { closeOverlay(); });
  els.btnNewChat.addEventListener("click", function () {
    var c = { id: uid(), title: "Новый чат", model: "", messages: [], createdAt: Date.now() };
    state.chats.unshift(c);
    state.activeId = c.id;
    saveStore();
    closeOverlay();
    renderChatItems();
    renderMessages();
    els.input.focus({ preventScroll: true });
  });

  els.btnModel.addEventListener("click", openModelSheet);
  els.btnSettings.addEventListener("click", openSettings);
  els.modelSearch.addEventListener("input", function () { renderModelSheet(els.modelSearch.value); });
  els.btnModelManual.addEventListener("click", function () {
    var id = els.modelManual.value.trim();
    if (!id) return;
    pickModel(id);
    els.modelManual.value = "";
  });

  els.btnTest.addEventListener("click", function () {
    var ep = els.setEndpoint.value.trim() || DEFAULT_ENDPOINT;
    if (!els.setKey.value.trim()) {
      els.connStatus.textContent = "Вставь ключ, затем проверь соединение.";
      els.connStatus.className = "status err";
      return;
    }
    var prev = { endpoint: state.settings.endpoint, key: state.settings.key };
    state.settings.endpoint = ep;
    state.settings.key = els.setKey.value.trim();
    els.connStatus.textContent = "Проверяю...";
    els.connStatus.className = "status";
    fetchModels().then(function (list) {
      els.connStatus.textContent = "Соединение работает. Моделей: " + list.length;
      els.connStatus.className = "status ok";
    }).catch(function (e) {
      state.settings.endpoint = prev.endpoint;
      state.settings.key = prev.key;
      els.connStatus.textContent = e && e.message ? e.message : netErrorHint(e);
      els.connStatus.className = "status err";
    });
  });

  els.btnSave.addEventListener("click", function () {
    state.settings.endpoint = els.setEndpoint.value.trim() || DEFAULT_ENDPOINT;
    state.settings.key = els.setKey.value.trim();
    state.settings.model = currentModel();
    saveStore();
    els.connStatus.textContent = "Сохранено.";
    els.connStatus.className = "status ok";
    updateSendState();
    loadModelsQuiet();
    renderMessages();
  });

  els.btnWipe.addEventListener("click", function () {
    if (!confirm("Удалить все чаты без возможности восстановления?")) return;
    state.chats = [];
    state.activeId = null;
    saveStore();
    renderChatItems();
    renderMessages();
    els.connStatus.textContent = "История удалена.";
    els.connStatus.className = "status ok";
  });

  els.scrim.addEventListener("click", function () { closeOverlay(); });

  var closeBtns = document.querySelectorAll("[data-close]");
  for (var ci = 0; ci < closeBtns.length; ci++) {
    (function (btn) {
      btn.addEventListener("click", function () { closeOverlay(); });
    })(closeBtns[ci]);
  }

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state.overlay) {
      closeOverlay();
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Tab" || !state.overlay) return;
    var f = state.overlay.panel.querySelectorAll('button, input, textarea, [role="button"]');
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // ---------- старт ----------

  loadStore();
  renderChatItems();
  renderMessages();
  updateSendState();
  loadModelsQuiet();
  if (!state.settings.key) openSettings();
})();
