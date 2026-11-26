// src/services/tts/cosy-models.ts
var COSY_MODELS = ["cosyvoice-v3.5-plus", "cosyvoice-v3.5-flash", "cosyvoice-v3-plus", "cosyvoice-v3-flash", "cosyvoice-v2", "qwen-audio-3.1-tts-flash", "qwen-audio-3.0-tts-plus", "qwen-audio-3.0-tts-flash"];
var cosyModelFromVoiceId = (id) => {
  const v = (id ?? "").trim();
  if (!v) return "";
  for (const m of COSY_MODELS) {
    if (v.startsWith(m + "-")) return m;
  }
  return "";
};
var normalizeCloneVoices = (v) => {
  if (!Array.isArray(v)) return [];
  const byId = /* @__PURE__ */ new Map();
  for (const it of v) {
    let id = "";
    let model = "";
    if (typeof it === "string") {
      id = it.trim();
    } else if (it && typeof it === "object") {
      const o = it;
      id = typeof o.id === "string" ? o.id.trim() : "";
      model = typeof o.model === "string" ? o.model.trim() : "";
    }
    if (!id) continue;
    if (!model) model = cosyModelFromVoiceId(id);
    const prev = byId.get(id);
    if (!prev || !prev.model && model) byId.set(id, { id, model });
  }
  return [...byId.values()];
};

// src/services/live2d/renderScale.ts
var RENDER_SCALE_MIN = 0.5;
var RENDER_SCALE_MAX = 3;
var normalizeRenderScale = (value, fallback = 1) => {
  const safeFallback = Number(fallback);
  const base = Number.isFinite(safeFallback) ? Math.min(RENDER_SCALE_MAX, Math.max(RENDER_SCALE_MIN, safeFallback)) : 1;
  const n = Number(value);
  if (!Number.isFinite(n)) return base;
  return Math.min(RENDER_SCALE_MAX, Math.max(RENDER_SCALE_MIN, n));
};

// src/services/time.ts
var formatLocalTime = (date) => {
  const p = (n) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const zone = `UTC${offset >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(offset) / 60))}:${p(Math.abs(offset) % 60)}`;
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}\uFF08${zone}\uFF09`;
};
var isValidTimestamp = (ts) => typeof ts === "number" && Number.isFinite(ts) && ts > 0 && Number.isFinite(new Date(ts).getTime());
var formatMessageTime = (ts, utcOffsetMinutes) => {
  const known = typeof utcOffsetMinutes === "number" && Number.isInteger(utcOffsetMinutes) && Math.abs(utcOffsetMinutes) <= 840;
  const offset = known ? utcOffsetMinutes : 0;
  const date = new Date(ts + offset * 6e4);
  const p = (n) => String(n).padStart(2, "0");
  const zone = `UTC${offset >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(offset) / 60))}:${p(Math.abs(offset) % 60)}`;
  return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} ${p(date.getUTCHours())}:${p(date.getUTCMinutes())}\uFF08${zone}${known ? "" : "\uFF0C\u539F\u65F6\u533A\u672A\u8BB0\u5F55"}\uFF09`;
};

// src/services/ui-font.ts
var normalizeUiFont = (v) => v === "wenkai" || v === "kuaile" ? v : "system";

// src/services/chat/history.ts
var messageSequence = 0;
var instanceId = Math.random().toString(36).slice(2);
var createChatMessage = (role, content, ts = Date.now()) => ({
  role,
  content,
  ts,
  origin: "input",
  id: globalThis.crypto?.randomUUID?.() ?? `${instanceId}:${Date.now().toString(36)}:${++messageSequence}`,
  utcOffsetMinutes: -new Date(ts).getTimezoneOffset()
});
var legacyId = (m) => {
  if (typeof m.ts === "number" && Number.isFinite(m.ts) && m.ts > 0) return `legacy:${m.ts}:${m.role}`;
  let hash = 2166136261;
  for (const character of m.content) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return `legacy:unknown:${m.role}:${(hash >>> 0).toString(36)}`;
};
var identityOf = (m) => typeof m.id === "string" && m.id ? m.id : legacyId(m);
var isPlaceholder = (m) => m.role === "system" && (m.placeholder === true || m.content.startsWith("\uFF08\u66F4\u65E9\u7684\u5BF9\u8BDD\u5DF2\u538B\u7F29"));
var filterMessages = (arr) => {
  let placeholderKept = false;
  return arr.filter((value) => {
    if (!value || typeof value !== "object") return false;
    const m = value;
    if (typeof m.content !== "string" || m.error || m.role === "assistant" && m.content.startsWith("\u26A0 ")) return false;
    if (m.role === "system") {
      if (!isPlaceholder(m) || placeholderKept) return false;
      placeholderKept = true;
      return true;
    }
    return m.role === "user" || m.role === "assistant";
  }).map((m) => ({ ...m, id: identityOf(m) }));
};
var parseFile = (raw) => {
  if (!raw) return { cutoff: 0, msgs: [] };
  const data = JSON.parse(raw);
  if (Array.isArray(data)) return { cutoff: 0, msgs: filterMessages(data) };
  if (!data || data.v !== void 0 && data.v !== 1 || !Array.isArray(data.msgs)) {
    throw new Error("\u804A\u5929\u8BB0\u5F55\u683C\u5F0F\u65E0\u6CD5\u8BC6\u522B\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6");
  }
  return {
    v: 1,
    cutoff: Number.isFinite(data.cutoff) ? data.cutoff : 0,
    msgs: filterMessages(data.msgs),
    trimmedIds: Array.isArray(data.trimmedIds) ? data.trimmedIds.filter((id) => typeof id === "string") : []
  };
};
var snapshot = (messages) => messages.map((m) => {
  const copy = { ...m, id: identityOf(m) };
  delete copy.parts;
  return copy;
});
var wasTrimmed = (m, cutoff, trimmedIds) => !isPlaceholder(m) && (trimmedIds.has(identityOf(m)) || identityOf(m).startsWith("legacy:") && m.ts > 0 && m.ts < cutoff);
var merge = (disk, local, cutoff, trimmedIds) => {
  const byId = /* @__PURE__ */ new Map();
  let placeholderKept = false;
  for (const m of [...local.filter(isPlaceholder), ...disk, ...local.filter((m2) => !isPlaceholder(m2))]) {
    if (wasTrimmed(m, cutoff, trimmedIds)) continue;
    if (isPlaceholder(m)) {
      if (placeholderKept) continue;
      placeholderKept = true;
    }
    const id = identityOf(m);
    const previous = byId.get(id);
    if (!previous || m.content.length > previous.content.length || m.content === previous.content && m.replyStatus && !previous.replyStatus) byId.set(id, m);
  }
  return [...byId.values()].sort((a, b) => isPlaceholder(a) ? -1 : isPlaceholder(b) ? 1 : a.ts - b.ts);
};
var createChatHistory = (storage) => {
  let cutoff = 0;
  const trimmedIds = /* @__PURE__ */ new Set();
  let timer = null;
  let pending = null;
  let persistError = "";
  let lastLoaded = [];
  const loadChat2 = (allowCached = true) => {
    try {
      const state = storage.read();
      if (state.status === "error") throw new Error(state.message);
      const file = parseFile(state.content);
      cutoff = Math.max(cutoff, file.cutoff);
      for (const id of file.trimmedIds ?? []) trimmedIds.add(id);
      lastLoaded = file.msgs.filter((m) => !wasTrimmed(m, cutoff, trimmedIds));
      return snapshot(lastLoaded);
    } catch (e) {
      persistError = e instanceof Error ? e.message : "\u804A\u5929\u8BB0\u5F55\u8BFB\u53D6\u5931\u8D25";
      if (!allowCached) throw e;
      return snapshot(lastLoaded);
    }
  };
  const commit = (messages, discarded = []) => {
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const state = storage.read();
        if (state.status === "error") throw new Error(state.message);
        const disk = parseFile(state.content);
        cutoff = Math.max(cutoff, disk.cutoff);
        for (const id of disk.trimmedIds ?? []) trimmedIds.add(id);
        const excluded = /* @__PURE__ */ new Set([...trimmedIds, ...discarded]);
        const msgs = merge(disk.msgs, filterMessages(messages), cutoff, excluded);
        const result = storage.compareAndWrite(state.content, JSON.stringify({ v: 1, cutoff, msgs, trimmedIds: [...excluded] }));
        if (result.status === "conflict") continue;
        if (result.status !== "ok") throw new Error(result.reason || "\u804A\u5929\u8BB0\u5F55\u5199\u5165\u5931\u8D25");
        for (const id of discarded) trimmedIds.add(id);
        lastLoaded = msgs;
        persistError = "";
        return true;
      }
      throw new Error("\u804A\u5929\u8BB0\u5F55\u6B63\u5728\u66F4\u65B0\uFF0C\u8BF7\u91CD\u8BD5");
    } catch (e) {
      persistError = e instanceof Error ? e.message : "\u804A\u5929\u8BB0\u5F55\u5199\u5165\u5931\u8D25";
      console.error("[chat] journal commit failed");
      return false;
    }
  };
  const flushChatPersist2 = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return true;
    if (commit(pending)) {
      pending = null;
      return true;
    }
    timer = setTimeout(() => {
      timer = null;
      flushChatPersist2();
    }, 1e3);
    return false;
  };
  const persistChat2 = (messages) => {
    pending = snapshot(messages);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flushChatPersist2();
    }, 3e3);
  };
  const acceptChatMessage2 = (message, visible = []) => commit(snapshot([...pending ?? [], ...visible, message]));
  return {
    loadChat: loadChat2,
    persistChat: persistChat2,
    flushChatPersist: flushChatPersist2,
    acceptChatMessage: acceptChatMessage2,
    discardChatMessages: (ids, visible) => commit(snapshot([...pending ?? [], ...visible]), ids),
    getChatPersistError: () => persistError,
    setChatTrimCutoff: (ts, removed = []) => {
      if (ts > cutoff) cutoff = ts;
      for (const m of removed) if (!isPlaceholder(m)) trimmedIds.add(identityOf(m));
    },
    __resetChatCutoffForTest: () => {
      cutoff = 0;
      trimmedIds.clear();
    }
  };
};

// src/services/chat/index.ts
var normalizeDeepseaQuality = (value) => value === "fine" ? "fine" : "balanced";
var normalizeBackgroundMode = (mode, legacyDataseaBg) => {
  if (mode === "off" || mode === "datasea" || mode === "deep-sea") return mode;
  return legacyDataseaBg === false ? "off" : "datasea";
};
var localTimeBlock = (now = /* @__PURE__ */ new Date(), gapMs = 0) => {
  const week = ["\u661F\u671F\u65E5", "\u661F\u671F\u4E00", "\u661F\u671F\u4E8C", "\u661F\u671F\u4E09", "\u661F\u671F\u56DB", "\u661F\u671F\u4E94", "\u661F\u671F\u516D"][now.getDay()];
  const hour = now.getHours();
  const period = hour < 5 ? "\u51CC\u6668" : hour < 8 ? "\u6E05\u6668" : hour < 12 ? "\u4E0A\u5348" : hour < 14 ? "\u4E2D\u5348" : hour < 18 ? "\u4E0B\u5348" : "\u665A\u4E0A";
  const gapHint = gapMs >= 5 * 60 * 1e3 ? `\u8DDD\u79BB\u4E0A\u4E00\u6761\u5386\u53F2\u6D88\u606F\u7EA6 ${formatElapsed(gapMs)}\uFF0C\u8BF7\u4EE5\u5F53\u524D\u65F6\u95F4\u4E3A\u51C6\uFF0C\u4E0D\u8981\u628A\u5386\u53F2\u6D88\u606F\u4E2D\u7684\u201C\u73B0\u5728\u3001\u4ECA\u5929\u3001\u6628\u665A\u201D\u5F53\u4F5C\u5F53\u524D\u4E8B\u5B9E\u3002
` : "";
  return `\u3010\u5F53\u524D\u65F6\u95F4\u3011${formatLocalTime(now)} ${week}
\u5F53\u524D\u65F6\u6BB5\uFF1A${period}\u3002
${gapHint}\u8FD9\u662F\u672C\u8F6E\u8BF7\u6C42\u53D1\u51FA\u65F6\u7684\u8BBE\u5907\u672C\u5730\u65F6\u95F4\uFF0C\u662F\u5224\u65AD\u300C\u73B0\u5728\u3001\u4ECA\u5929\u3001\u660E\u5929\u3001\u4E0B\u5468\u4E09\u300D\u7684\u4F9D\u636E\u3002\u5373\u4F7F\u7528\u6237\u6CA1\u95EE\u65F6\u95F4\uFF0C\u95EE\u5019\u3001\u4F5C\u606F\u5EFA\u8BAE\u548C\u6D89\u53CA\u300C\u73B0\u5728\u300D\u7684\u8868\u8FBE\u4E5F\u8981\u4E0E\u672C\u8F6E\u65F6\u95F4\u4E00\u81F4\uFF1B\u81EA\u7136\u804A\u5929\uFF0C\u4E0D\u5FC5\u6BCF\u53E5\u8BDD\u62A5\u65F6\u3002\u5386\u53F2\u6D88\u606F\u7684\u53D1\u9001\u65F6\u95F4\u548C\u6458\u8981\u7684\u539F\u5BF9\u8BDD\u65F6\u95F4\u53EA\u4EE3\u8868\u5F53\u65F6\uFF0C\u5176\u4E2D\u7684\u300C\u4ECA\u5929\u3001\u6628\u665A\u3001\u665A\u5B89\u300D\u4E0D\u80FD\u5F53\u4F5C\u73B0\u5728\uFF1B\u53D1\u9001\u65F6\u95F4\u4E5F\u4E0D\u7B49\u4E8E\u6587\u4E2D\u4E8B\u4EF6\u53D1\u751F\u65F6\u95F4\u3002\u4E0D\u8981\u987A\u7740\u65E7\u7684\u591C\u95F4\u5BF9\u8BDD\u8BA4\u5B9A\u73B0\u5728\u8FD8\u662F\u665A\u4E0A\uFF0C\u4E5F\u4E0D\u8981\u4EC5\u56E0\u7528\u6237\u8BF4\u300C\u56F0\u4E86\u3001\u7D2F\u4E86\u300D\u5C31\u8BA4\u5B9A\u5DF2\u5230\u6DF1\u591C\u3002\u65B9\u62EC\u53F7\u4E2D\u7684\u65F6\u95F4\u6807\u7B7E\u662F\u5185\u90E8\u63D0\u793A\uFF0C\u7EDD\u5BF9\u4E0D\u8981\u5728\u56DE\u590D\u4E2D\u590D\u8FF0\u3001\u5F15\u7528\u6216\u8F93\u51FA\u3002`;
};
var formatElapsed = (ms) => {
  const totalMinutes = Math.max(1, Math.round(ms / 6e4));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} \u5206\u949F`;
  if (minutes <= 0) return `${hours} \u5C0F\u65F6`;
  return `${hours} \u5C0F\u65F6 ${minutes} \u5206\u949F`;
};
var DEFAULT_SETTINGS = {
  apiKey: "",
  baseUrl: "https://api.openai.com/v1",
  model: "",
  live2dModel: "",
  bubbleScale: 1,
  bubbleWidth: 82,
  renderScale: 1,
  ttsEnabled: false,
  petTouchEnabled: true,
  petTouchEffects: true,
  petTouchSound: true,
  petTouchSpeech: true,
  lipSyncEnabled: false,
  ttsProvider: "fish",
  ttsApiKey: "",
  ttsBaseUrl: "https://api.fish.audio",
  ttsReferenceId: "",
  ttsModel: "s2.1-pro",
  ttsFormat: "mp3",
  ttsChunkLength: 120,
  ttsLatency: "balanced",
  ttsVolume: 1,
  bgmEnabled: false,
  bgmTrack: "random",
  bgmVolume: 0.35,
  sfxVolume: 0.5,
  dataseaBg: true,
  backgroundMode: "datasea",
  deepseaQuality: "balanced",
  uiFont: "system",
  timeAware: true,
  ambientEnabled: true,
  quietMode: "off",
  quietOn: false,
  cosyApiKey: "",
  cosyBaseUrl: "https://dashscope.aliyuncs.com",
  cosyModel: "cosyvoice-v3.5-flash",
  cosyVoice: "",
  cosyRate: 1,
  cosyCloneVoices: [],
  trimHistory: true,
  memoryLlmExtract: true,
  memoryRealtimeExtract: false,
  memoryAutoTuneExamples: false,
  memoryDiagnostics: false,
  memoryProfileInChat: false,
  smartRecall: true,
  emotionLlm: true,
  deepseekThinking: true,
  lookFlipX: false,
  lookFlipY: false,
  lookSens: 0.2,
  floatEnabled: false,
  floatBubbleW: 82,
  floatRenderScale: 2,
  /** 在线人数（匿名心跳）默认开：关掉后关于页不显示人数，也不发任何请求 */
  presenceEnabled: true
};
var bridge = () => {
  if (!window.NoriChat) throw new Error("NoriChat \u672A\u6CE8\u5165");
  return window.NoriChat;
};
var loadSettings = () => {
  try {
    const raw = bridge().readFile("settings.json");
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    merged.backgroundMode = normalizeBackgroundMode(parsed?.backgroundMode, parsed?.dataseaBg);
    merged.dataseaBg = merged.backgroundMode !== "off";
    merged.deepseaQuality = normalizeDeepseaQuality(parsed?.deepseaQuality);
    merged.renderScale = normalizeRenderScale(parsed?.renderScale, DEFAULT_SETTINGS.renderScale);
    merged.floatRenderScale = normalizeRenderScale(parsed?.floatRenderScale, DEFAULT_SETTINGS.floatRenderScale);
    merged.cosyCloneVoices = normalizeCloneVoices(parsed?.cosyCloneVoices);
    merged.uiFont = normalizeUiFont(parsed?.uiFont);
    merged.memoryProfileInChat = parsed?.memoryProfileInChat === true;
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
};
var readFile = (name) => {
  try {
    return bridge().readFile(name);
  } catch {
    return "";
  }
};
var readFileState = (name) => {
  try {
    const nori = bridge();
    if (!nori.readFileState) {
      const content = nori.readFile(name);
      if (typeof content !== "string") return { status: "error", message: "\u6587\u4EF6\u6865\u8FD4\u56DE\u65E0\u6548\u5185\u5BB9" };
      return { status: content ? "ok" : "missing", content };
    }
    const state = JSON.parse(nori.readFileState(name));
    if (["ok", "missing"].includes(state?.status) && typeof state.content === "string") return state;
    return { status: "error", message: state?.message || "\u6587\u4EF6\u8BFB\u53D6\u5931\u8D25" };
  } catch {
    return { status: "error", message: "\u6587\u4EF6\u8BFB\u53D6\u5931\u8D25" };
  }
};
var writeFile = (name, content) => {
  try {
    const raw = bridge().writeFile(name, content);
    if (raw !== "ok") console.error(`[writeFile] ${name} \u5199\u76D8\u5931\u8D25: ${raw}`);
    return raw === "ok";
  } catch (e) {
    console.error(`[writeFile] ${name} \u5199\u76D8\u5F02\u5E38:`, e);
    return false;
  }
};
var compareAndWriteFileDetailed = (name, expected, content) => {
  try {
    const nori = bridge();
    if (nori.writeFileIfUnchanged) {
      const result = nori.writeFileIfUnchanged(name, expected, content);
      if (result === "ok" || result === "conflict") return { status: result };
      console.error(`[compareAndWriteFile] ${name}: ${result}`);
      return { status: "error", reason: typeof result === "string" ? result : "err:bridge" };
    }
    const state = readFileState(name);
    if (state.status === "error") return { status: "error", reason: "err:read" };
    if (state.content !== expected) return { status: "conflict" };
    const raw = nori.writeFile(name, content);
    return raw === "ok" ? { status: "ok" } : { status: "error", reason: raw };
  } catch (e) {
    console.error(`[compareAndWriteFile] ${name}:`, e);
    return { status: "error", reason: "err:bridge" };
  }
};
var compareAndWriteFile = (name, expected, content) => compareAndWriteFileDetailed(name, expected, content).status;
var PERSONA_FILE = "persona.md";
var pickPersonaFile = () => new Promise((resolve) => {
  const W = window;
  W.__noriPersonaPickedRes = (json) => {
    delete W.__noriPersonaPickedRes;
    try {
      resolve(JSON.parse(json));
    } catch {
      resolve({ ok: false, message: "\u9009\u62E9\u7ED3\u679C\u89E3\u6790\u5931\u8D25" });
    }
  };
  const nori = window.NoriChat;
  if (!nori || typeof nori.pickPersonaFile !== "function") {
    resolve({ ok: false, message: "\u539F\u751F\u6865\u4E0D\u652F\u6301\u6587\u4EF6\u9009\u62E9 (\u8BF7\u5347\u7EA7\u5E94\u7528)" });
    return;
  }
  try {
    nori.pickPersonaFile();
  } catch (e) {
    resolve({ ok: false, message: `\u53D1\u8D77\u9009\u62E9\u5931\u8D25: ${String(e)}` });
  }
});
var imagePickBusy = false;
var imagePickSeq = 0;
var pickImageViaBridge = (method) => new Promise((resolve) => {
  if (imagePickBusy) {
    resolve({ ok: false, message: "\u6B63\u5728\u7B49\u5F85\u4E0A\u4E00\u5F20\u56FE\u7247" });
    return;
  }
  imagePickBusy = true;
  const requestId = ++imagePickSeq;
  const W = window;
  let settled = false;
  let timeout = null;
  const done = (result) => {
    if (settled) return;
    settled = true;
    if (timeout) clearTimeout(timeout);
    imagePickBusy = false;
    delete W.__noriImagePickedRes;
    resolve(result);
  };
  W.__noriImagePickedRes = (json) => {
    try {
      const result = JSON.parse(json);
      if (!result || result.requestId !== requestId) return;
      if (result.ok && (typeof result.dataUrl !== "string" || result.dataUrl.length > 2000100 || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.dataUrl))) {
        done({ ok: false, message: "\u56FE\u7247\u683C\u5F0F\u65E0\u6548\u6216\u8FC7\u5927\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9" });
        return;
      }
      done(result);
    } catch {
      done({ ok: false, message: "\u56FE\u7247\u7ED3\u679C\u89E3\u6790\u5931\u8D25" });
    }
  };
  const nori = window.NoriChat;
  if (!nori || typeof nori[method] !== "function") {
    done({ ok: false, message: "\u539F\u751F\u6865\u4E0D\u652F\u6301\u56FE\u7247\u9009\u62E9 (\u8BF7\u5347\u7EA7\u5E94\u7528)" });
    return;
  }
  timeout = setTimeout(() => done({ ok: false, message: "\u56FE\u7247\u9009\u62E9\u8D85\u65F6\uFF0C\u8BF7\u8FD4\u56DE\u540E\u91CD\u65B0\u9009\u62E9" }), W.__noriImagePickTimeoutMs ?? 3e5);
  try {
    nori[method](requestId);
  } catch (e) {
    done({ ok: false, message: `\u53D1\u8D77\u56FE\u7247\u9009\u62E9\u5931\u8D25: ${String(e)}` });
  }
});
var pickImageFile = () => pickImageViaBridge("pickImageFile");
var captureImage = () => pickImageViaBridge("captureImage");
var customPersonaCache = null;
var loadCustomPersona = () => {
  if (customPersonaCache !== null) return customPersonaCache;
  customPersonaCache = readFile(PERSONA_FILE).trim();
  return customPersonaCache;
};
var saveCustomPersona = (text) => {
  customPersonaCache = text.trim();
  writeFile(PERSONA_FILE, text);
};
var personaPrompt = () => loadCustomPersona();
var PERSONA_DOWNLOAD_URL = "https://c8b197e2.pinme.dev";
var PERSONA_DOWNLOAD_HOST = (() => {
  try {
    return new URL(PERSONA_DOWNLOAD_URL).host;
  } catch {
    return PERSONA_DOWNLOAD_URL;
  }
})();
var PERSONA_MAX_BYTES = 200 * 1024;
var PERSONA_DOWNLOAD_TIMEOUT_MS = 3e4;
var downloadOfficialPersona = async () => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PERSONA_DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(PERSONA_DOWNLOAD_URL, { signal: ctl.signal, cache: "no-store" });
    if (!res.ok) return { ok: false, message: `\u4E0B\u8F7D\u5931\u8D25: HTTP ${res.status}` };
    const text = (await res.text()).trim();
    if (!text) return { ok: false, message: "\u4E0B\u8F7D\u5230\u7684\u6587\u4EF6\u662F\u7A7A\u7684, \u6CA1\u6709\u53EF\u5F53\u4EBA\u8BBE\u7684\u5185\u5BB9" };
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > PERSONA_MAX_BYTES) return { ok: false, message: `\u6587\u4EF6\u592A\u5927\uFF08${Math.round(bytes / 1024)}KB, \u4E0A\u9650 200KB\uFF09` };
    if (text.startsWith("<") || /<html[\s>]/i.test(text.slice(0, 2e3))) {
      return { ok: false, message: "\u4E0B\u8F7D\u5230\u7684\u662F\u7F51\u9875\u800C\u4E0D\u662F\u4EBA\u8BBE\u6587\u6848\uFF08\u6E90\u7AD9\u53EF\u80FD\u8FD4\u56DE\u4E86\u9519\u8BEF\u9875\uFF09" };
    }
    if (!text.includes("Nori")) return { ok: false, message: "\u4E0B\u8F7D\u5230\u7684\u5185\u5BB9\u4E0D\u50CF Nori \u7684\u4EBA\u8BBE\u6587\u6848, \u5DF2\u653E\u5F03\uFF08\u6CA1\u6709\u5199\u5165\uFF09" };
    return { ok: true, text, bytes };
  } catch (e) {
    const err = e;
    const msg = err?.name === "AbortError" ? `\u4E0B\u8F7D\u8D85\u65F6\uFF08${PERSONA_DOWNLOAD_HOST} \u8FDE\u4E0D\u4E0A\uFF1F\u56FD\u5185\u53EF\u80FD\u9700\u8981\u9B54\u6CD5\uFF09` : err instanceof TypeError ? `\u8FDE\u4E0D\u4E0A\u4E0B\u8F7D\u6E90 ${PERSONA_DOWNLOAD_HOST}\uFF08\u7F51\u7EDC\u88AB\u62E6\u6216\u9700\u8981\u9B54\u6CD5\uFF1B\u53EF\u5148\u7528\u6D4F\u89C8\u5668\u6253\u5F00\u8FD9\u4E2A\u5730\u5740\u8BD5\u8BD5\uFF09` : err?.message ?? String(e);
    return { ok: false, message: `\u4E0B\u8F7D\u5931\u8D25: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
};
var saveSettingsRaw = (s) => {
  try {
    return String(bridge().writeFile("settings.json", JSON.stringify(s)));
  } catch (e) {
    return `err:throw:${e?.message ?? String(e)}`;
  }
};
var saveSettings = (s) => saveSettingsRaw(s) === "ok";
var {
  loadChat,
  persistChat,
  flushChatPersist,
  acceptChatMessage,
  discardChatMessages,
  getChatPersistError,
  setChatTrimCutoff,
  __resetChatCutoffForTest
} = createChatHistory({
  read: () => readFileState("chat.json"),
  compareAndWrite: (expected, content) => compareAndWriteFileDetailed("chat.json", expected, content)
});
var toApiMessage = (message) => ({
  role: message.role,
  content: message.parts?.length ? message.parts : message.content
});
var apiTextChars = (messages) => messages.reduce((n, m) => n + 80 + (typeof m.content === "string" ? m.content.length : m.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0)), 0);
var budgetChatMessages = (messages, budget, timeAware = false, prioritySystemMessage, optionalSystemMessage) => {
  const out = [...messages];
  const chars = () => apiTextChars(buildApiMessages(out, { timeAware }));
  while (chars() > budget) {
    const lastUser = out.map((m, i) => m.role === "user" ? i : -1).filter((i) => i >= 0).pop() ?? -1;
    let idx = out.findIndex((m) => optionalSystemMessage?.(m));
    if (idx < 0) idx = out.findIndex((m, i) => m.role !== "system" && i < lastUser);
    if (idx < 0) idx = out.findIndex((m, i) => m.role === "system" && i > 0 && !prioritySystemMessage?.(m));
    if (idx < 0) idx = out.findIndex((m, i) => m.role === "system" && i > 0);
    if (idx < 0) throw new Error("\u672C\u6B21\u6D88\u606F\u8D85\u8FC7\u4E0A\u4E0B\u6587\u9884\u7B97\uFF0C\u8BF7\u5206\u6BB5\u53D1\u9001");
    out.splice(idx, 1);
  }
  return out;
};
var prepareChatMessages = async (messages, options) => {
  const signal = options?.signal;
  const fresh = await new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => finish(void 0, new Error("\u5DF2\u505C\u6B62"));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(
      () => finish(void 0, new Error("\u51C6\u5907\u6D88\u606F\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5")),
      window.__noriPrepareTimeoutMs ?? 3e4
    );
    Promise.resolve().then(() => {
      if (settled) return messages;
      return options?.prepareMessages?.() ?? messages;
    }).then((value) => finish(value), (error) => finish(void 0, error instanceof Error ? error : new Error(String(error))));
  });
  return options?.inputCharBudget ? budgetChatMessages(
    fresh,
    options.inputCharBudget,
    options.timeAware,
    options.prioritySystemMessage,
    options.optionalSystemMessage
  ) : fresh;
};
var buildApiMessages = (messages, options) => {
  if (!options?.timeAware) return messages.map(toApiMessage);
  const result = messages.map((message) => {
    const api = toApiMessage(message);
    if (message.role === "system") return api;
    const label = isValidTimestamp(message.ts) ? `\u3010\u6D88\u606F\u53D1\u9001\u65F6\u95F4\u3011${formatMessageTime(message.ts, message.utcOffsetMinutes)}
` : "\u3010\u6D88\u606F\u53D1\u9001\u65F6\u95F4\u672A\u8BB0\u5F55\u3011\n";
    if (typeof api.content === "string") return { ...api, content: label + api.content };
    const firstText = api.content.findIndex((part) => part.type === "text");
    const parts = api.content.map((part, i) => part.type === "text" && i === firstText ? { ...part, text: label + part.text } : part);
    if (firstText < 0) parts.unshift({ type: "text", text: label.trimEnd() });
    return { ...api, content: parts };
  });
  const latestUser = messages.map((m, i) => m.role === "user" ? i : -1).filter((i) => i >= 0).pop() ?? -1;
  const previousConversation = latestUser > 0 ? [...messages.slice(0, latestUser)].reverse().find((m) => m.role !== "system") : void 0;
  const now = /* @__PURE__ */ new Date();
  const gapMs = previousConversation && isValidTimestamp(previousConversation.ts) && isValidTimestamp(messages[latestUser]?.ts) ? Math.max(0, messages[latestUser].ts - previousConversation.ts) : 0;
  const firstConversation = result.findIndex((m) => m.role !== "system");
  result.splice(firstConversation < 0 ? result.length : firstConversation, 0, { role: "system", content: localTimeBlock(now, gapMs) });
  return result;
};
var readMemory = () => {
  try {
    return bridge().readMemory();
  } catch {
    return "";
  }
};
var appendMemory = (text) => {
  try {
    if (text.trim()) bridge().appendMemory(text.trim());
  } catch {
  }
};
var isStorageReady = () => {
  try {
    return !!bridge().isStorageReady();
  } catch {
    return false;
  }
};
var requestStoragePermission = () => {
  try {
    bridge().requestStoragePermission();
  } catch {
  }
};
var getStorageDir = () => {
  try {
    return bridge().getStorageDir();
  } catch {
    return "Download/DeepEr";
  }
};
var probePublicFiles = (name) => {
  try {
    return bridge().probePublicFiles(name);
  } catch (e) {
    return `err:${String(e)}`;
  }
};
var hasAllFilesAccess = () => {
  try {
    return !!bridge().hasAllFilesAccessJs();
  } catch {
    return false;
  }
};
var requestAllFilesAccess = () => {
  try {
    bridge().requestAllFilesAccess();
  } catch {
  }
};
var bridgeTimeoutMs = () => window.__noriBridgeTimeoutMs ?? 12e3;
var fetchModels = (baseUrl, apiKey) => new Promise((resolve) => {
  if (window.__noriModelsRes) {
    resolve({ ok: false, message: "\u6B63\u5728\u8BFB\u53D6\u6A21\u578B\u5217\u8868\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5" });
    return;
  }
  let settled = false;
  const done = (r) => {
    if (settled) return;
    settled = true;
    delete window.__noriModelsRes;
    resolve(r);
  };
  window.__noriModelsRes = (json) => {
    try {
      done(JSON.parse(json));
    } catch {
      done({ ok: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
    }
  };
  setTimeout(() => done({ ok: false, message: "\u8BF7\u6C42\u8D85\u65F6, \u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5" }), bridgeTimeoutMs());
  try {
    bridge().fetchModels(baseUrl, apiKey);
  } catch {
    done({ ok: false, message: "NoriChat \u672A\u6CE8\u5165" });
  }
});
var checkFishBalance = (baseUrl, apiKey) => new Promise((resolve) => {
  let settled = false;
  const done = (r) => {
    if (settled) return;
    settled = true;
    delete window.__noriFishBalanceRes;
    resolve(r);
  };
  window.__noriFishBalanceRes = (json) => {
    try {
      done(JSON.parse(json));
    } catch {
      done({ ok: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
    }
  };
  setTimeout(() => done({ ok: false, message: "\u8BF7\u6C42\u8D85\u65F6, \u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5" }), bridgeTimeoutMs());
  try {
    bridge().checkFishBalance(apiKey, baseUrl);
  } catch {
    done({ ok: false, message: "NoriChat \u672A\u6CE8\u5165" });
  }
});
var checkDeepSeekBalance = (baseUrl, apiKey) => new Promise((resolve) => {
  let settled = false;
  const done = (r) => {
    if (settled) return;
    settled = true;
    delete window.__noriDeepseekBalanceRes;
    resolve(r);
  };
  window.__noriDeepseekBalanceRes = (json) => {
    try {
      done(JSON.parse(json));
    } catch {
      done({ ok: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
    }
  };
  setTimeout(() => done({ ok: false, message: "\u8BF7\u6C42\u8D85\u65F6, \u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5" }), bridgeTimeoutMs());
  try {
    bridge().checkDeepSeekBalance(apiKey, baseUrl);
  } catch {
    done({ ok: false, message: "NoriChat \u672A\u6CE8\u5165" });
  }
});
var checkCosyBalance = (baseUrl, apiKey) => new Promise((resolve) => {
  let settled = false;
  const done = (r) => {
    if (settled) return;
    settled = true;
    delete window.__noriCosyBalanceRes;
    resolve(r);
  };
  window.__noriCosyBalanceRes = (json) => {
    try {
      done(JSON.parse(json));
    } catch {
      done({ ok: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
    }
  };
  setTimeout(() => done({ ok: false, message: "\u8BF7\u6C42\u8D85\u65F6, \u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5" }), bridgeTimeoutMs());
  try {
    bridge().checkCosyBalance(apiKey, baseUrl);
  } catch {
    done({ ok: false, message: "NoriChat \u672A\u6CE8\u5165" });
  }
});
var fetchVoices = (baseUrl, apiKey) => new Promise((resolve) => {
  let settled = false;
  const done = (r) => {
    if (settled) return;
    settled = true;
    delete window.__noriVoicesRes;
    resolve(r);
  };
  window.__noriVoicesRes = (json) => {
    try {
      done(JSON.parse(json));
    } catch {
      done({ ok: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
    }
  };
  setTimeout(() => done({ ok: false, message: "\u8BF7\u6C42\u8D85\u65F6, \u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5" }), bridgeTimeoutMs());
  try {
    bridge().listVoices(apiKey, baseUrl);
  } catch {
    done({ ok: false, message: "NoriChat \u672A\u6CE8\u5165" });
  }
});
var CHAT_TOTAL_TIMEOUT_MS = 9e4;
var sendChat = (baseUrl, apiKey, model, messages, thinking = false, options) => {
  if (!apiKey.trim()) return Promise.resolve({ ok: false, message: "\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u586B\u5199 API Key" });
  if (!model.trim()) return Promise.resolve({ ok: false, message: "\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u9009\u62E9\u6A21\u578B" });
  return enqueueChat(async () => {
    if (options?.signal?.aborted) return Promise.resolve({ ok: false, message: "\u5DF2\u505C\u6B62" });
    let ready;
    let payload;
    let memoryToken;
    try {
      ready = await prepareChatMessages(messages, options);
      payload = JSON.stringify(buildApiMessages(ready, options));
      memoryToken = options?.memoryDispatchToken?.(ready);
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (options?.signal?.aborted) return { ok: false, message: "\u5DF2\u505C\u6B62" };
    return new Promise((resolve) => {
      const nori = bridge();
      const requestId = `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const cancellable = typeof nori.chatRequest === "function";
      let settled = false;
      let timeout = null;
      const done = (result) => {
        if (settled) return;
        settled = true;
        if (timeout) {
          clearTimeout(timeout);
          timeout = null;
        }
        options?.signal?.removeEventListener("abort", onAbort);
        if (window.__noriChatRes === onResult) delete window.__noriChatRes;
        resolve(result);
      };
      const onAbort = () => {
        if (cancellable) {
          done({ ok: false, message: "\u5DF2\u505C\u6B62" });
          try {
            nori.chatRequestStop?.(requestId);
          } catch {
          }
        }
      };
      const onResult = (json) => {
        if (settled) return;
        try {
          const result = JSON.parse(json);
          if (cancellable && result.requestId !== requestId) return;
          done(options?.signal?.aborted ? { ok: false, message: "\u5DF2\u505C\u6B62" } : result);
        } catch {
          done({ ok: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
        }
      };
      window.__noriChatRes = onResult;
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      timeout = setTimeout(() => {
        done({ ok: false, message: "\u8BF7\u6C42\u8D85\u65F6, \u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5" });
        if (cancellable) {
          try {
            nori.chatRequestStop?.(requestId);
          } catch {
          }
        }
      }, CHAT_TOTAL_TIMEOUT_MS);
      try {
        if (memoryToken !== void 0) {
          if (!nori.chatRequestWithMemory || !cancellable) throw new Error("\u8BB0\u5FC6\u53D1\u9001\u6821\u9A8C\u4E0D\u53EF\u7528");
          nori.chatRequestWithMemory(requestId, baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking), memoryToken);
        } else if (cancellable) nori.chatRequest(requestId, baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking));
        else nori.chat(baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking));
        if (memoryToken === void 0) safeUiCallback(() => options?.onDispatched?.(ready));
      } catch {
        done({ ok: false, message: "\u8BF7\u6C42\u5931\u8D25" });
      }
    });
  });
};
var chatQueue = Promise.resolve();
var enqueueChat = (task) => {
  const run = chatQueue.then(task, task);
  chatQueue = run.catch(() => {
  });
  return run;
};
var resolveThinking = (baseUrl, thinking) => /deepseek/i.test(baseUrl) ? thinking ? "enabled" : "disabled" : "";
var safeUiCallback = (fn) => {
  try {
    fn();
  } catch (e) {
    console.error("[chat] UI \u56DE\u8C03\u629B\u9519\uFF08\u5DF2\u9694\u79BB\uFF0C\u4E0D\u5F71\u54CD\u672C\u6B21\u8BF7\u6C42\u5B8C\u6210\uFF09", e);
  }
};
var STREAM_IDLE_TIMEOUT_MS = 3e4;
var streamIdleTimeoutMs = () => window.__noriStreamTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
var streamQueue = Promise.resolve();
var sendChatStream = (baseUrl, apiKey, model, messages, callbacks, thinking = false, signal, options) => {
  signal = signal ?? options?.signal;
  if (!apiKey.trim()) {
    safeUiCallback(() => callbacks.onError("\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u586B\u5199 API Key"));
    return Promise.resolve({ ok: false, content: "", cancelled: false, message: "\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u586B\u5199 API Key" });
  }
  if (!model.trim()) {
    safeUiCallback(() => callbacks.onError("\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u9009\u62E9\u6A21\u578B"));
    return Promise.resolve({ ok: false, content: "", cancelled: false, message: "\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u9009\u62E9\u6A21\u578B" });
  }
  const task = async () => {
    let ready = messages;
    let payload = "";
    let memoryToken;
    if (window.NoriChat && typeof window.NoriChat.chatStream === "function") {
      try {
        if (signal?.aborted) throw new Error("\u5DF2\u505C\u6B62");
        ready = await prepareChatMessages(messages, { ...options, signal });
        payload = JSON.stringify(buildApiMessages(ready, options));
        memoryToken = options?.memoryDispatchToken?.(ready);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        safeUiCallback(() => callbacks.onError(message));
        return { ok: false, content: "", cancelled: !!signal?.aborted, message };
      }
    }
    return new Promise((resolveTask) => {
      let idleTimer = null;
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        resolveTask(outcome);
      };
      const safeCallback = safeUiCallback;
      const nori = window.NoriChat;
      if (signal?.aborted) {
        finish({ ok: false, content: "", cancelled: true, message: "\u5DF2\u505C\u6B62" });
        safeCallback(() => callbacks.onError("\u5DF2\u505C\u6B62"));
        return;
      }
      if (nori && typeof nori.chatStream === "function") {
        const cleanup = () => {
          if (window.__noriChatDelta === onDelta) delete window.__noriChatDelta;
          if (window.__noriChatDone === onDone) delete window.__noriChatDone;
          if (window.__noriChatError === onError) delete window.__noriChatError;
          if (window.__noriChatDispatched === onDispatched) delete window.__noriChatDispatched;
          signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
          if (settled) return;
          finish({ ok: false, content: "", cancelled: true, message: "\u5DF2\u505C\u6B62" });
          cleanup();
          try {
            nori.chatStop?.();
          } catch {
          }
          safeCallback(() => callbacks.onError("\u5DF2\u505C\u6B62"));
        };
        const armIdleWatchdog = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            idleTimer = null;
            cleanup();
            const msg = "\u54CD\u5E94\u8D85\u65F6\uFF08\u957F\u65F6\u95F4\u6CA1\u6709\u6570\u636E\uFF09";
            finish({ ok: false, content: "", cancelled: false, message: msg });
            safeCallback(() => callbacks.onError(msg));
          }, streamIdleTimeoutMs());
        };
        const onDelta = (delta) => {
          if (settled) return;
          armIdleWatchdog();
          safeCallback(() => callbacks.onDelta(delta));
        };
        const onDone = (json) => {
          if (settled) return;
          cleanup();
          let content = "";
          try {
            const r = JSON.parse(json);
            if (r.ok === false || typeof r.content !== "string") throw new Error("\u54CD\u5E94\u89E3\u6790\u5931\u8D25");
            content = r.content;
          } catch {
            finish({ ok: false, content: "", cancelled: false, message: "\u54CD\u5E94\u89E3\u6790\u5931\u8D25" });
            safeCallback(() => callbacks.onError("\u54CD\u5E94\u89E3\u6790\u5931\u8D25"));
            return;
          }
          finish({ ok: true, content, cancelled: false });
          safeCallback(() => callbacks.onDone(content));
        };
        const onError = (json) => {
          if (settled) return;
          cleanup();
          let message = "\u8BF7\u6C42\u5931\u8D25";
          try {
            const r = JSON.parse(json);
            message = r.message ?? "\u8BF7\u6C42\u5931\u8D25";
          } catch {
            message = "\u8BF7\u6C42\u5931\u8D25";
          }
          finish({ ok: false, content: "", cancelled: message === "\u5DF2\u505C\u6B62", message });
          safeCallback(() => callbacks.onError(message));
        };
        window.__noriChatDelta = onDelta;
        window.__noriChatDone = onDone;
        window.__noriChatError = onError;
        const onDispatched = () => {
          if (settled || window.__noriChatDispatched !== onDispatched) return;
          delete window.__noriChatDispatched;
          safeCallback(() => options?.onDispatched?.(ready));
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort);
        }
        armIdleWatchdog();
        try {
          if (memoryToken !== void 0) {
            if (!nori.chatStreamWithMemory) throw new Error("\u8BB0\u5FC6\u53D1\u9001\u6821\u9A8C\u4E0D\u53EF\u7528");
            window.__noriChatDispatched = onDispatched;
            nori.chatStreamWithMemory(baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking), memoryToken);
          } else {
            nori.chatStream(baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking));
            safeCallback(() => options?.onDispatched?.(ready));
          }
        } catch (e) {
          if (settled) return;
          cleanup();
          const msg = `\u53D1\u8D77\u6D41\u5F0F\u8BF7\u6C42\u5931\u8D25: ${String(e)}`;
          finish({ ok: false, content: "", cancelled: false, message: msg });
          safeCallback(() => callbacks.onError(msg));
        }
        return;
      }
      void sendChat(baseUrl, apiKey, model, messages, thinking, { ...options, signal }).then((r) => {
        if (r.ok) {
          const content = r.content ?? "";
          finish({ ok: true, content, cancelled: false });
          safeCallback(() => callbacks.onDelta(content));
          safeCallback(() => callbacks.onDone(content));
        } else {
          const message = r.message ?? "\u8BF7\u6C42\u5931\u8D25";
          finish({ ok: false, content: "", cancelled: message === "\u5DF2\u505C\u6B62", message });
          safeCallback(() => callbacks.onError(message));
        }
      }).catch((e) => {
        const message = e instanceof Error ? e.message : String(e);
        finish({ ok: false, content: "", cancelled: false, message });
        safeCallback(() => callbacks.onError(message));
      });
    });
  };
  const mine = streamQueue.then(task, task);
  streamQueue = mine;
  return mine;
};
var cancelChatStream = () => {
  try {
    window.NoriChat?.chatStop?.();
  } catch {
  }
};
export {
  DEFAULT_SETTINGS,
  PERSONA_DOWNLOAD_HOST,
  PERSONA_DOWNLOAD_URL,
  PERSONA_FILE,
  PERSONA_MAX_BYTES,
  __resetChatCutoffForTest,
  acceptChatMessage,
  appendMemory,
  budgetChatMessages,
  cancelChatStream,
  captureImage,
  checkCosyBalance,
  checkDeepSeekBalance,
  checkFishBalance,
  compareAndWriteFile,
  compareAndWriteFileDetailed,
  createChatMessage,
  discardChatMessages,
  downloadOfficialPersona,
  fetchModels,
  fetchVoices,
  flushChatPersist,
  getChatPersistError,
  getStorageDir,
  hasAllFilesAccess,
  isStorageReady,
  loadChat,
  loadCustomPersona,
  loadSettings,
  localTimeBlock,
  normalizeBackgroundMode,
  normalizeCloneVoices,
  normalizeDeepseaQuality,
  persistChat,
  personaPrompt,
  pickImageFile,
  pickPersonaFile,
  probePublicFiles,
  readFile,
  readFileState,
  readMemory,
  requestAllFilesAccess,
  requestStoragePermission,
  resolveThinking,
  saveCustomPersona,
  saveSettings,
  saveSettingsRaw,
  sendChat,
  sendChatStream,
  setChatTrimCutoff,
  writeFile
};
