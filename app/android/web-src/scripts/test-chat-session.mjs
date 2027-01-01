// Real Vue + production chat transport; native stream completion stays under test control.
// --baseline replaces only App.vue with the local snapshot frozen before stage7.
import {requireEdgeBinary} from "./testing/edge-path.mjs"
import {verifyBubbleLook} from "./testing/bubble-look.mjs"
import {verifySharedDeletion} from "./testing/shared-deletion.mjs"
import {verifyChatCoordination} from "./testing/chat-coordination.mjs"
import assert from "node:assert/strict"
import {spawn} from "node:child_process"
import {mkdtempSync, readFileSync} from "node:fs"
import {tmpdir} from "node:os"
import path from "node:path"
import {createServer} from "vite"

const root = path.resolve(import.meta.dirname, "..")
const baseline = process.argv.includes("--baseline")
const appBefore = baseline ? readFileSync(path.join(root, "tmp-memcheck/_mock/App-stage7-before.vue"), "utf8") : null
const webPort = 5197, debugPort = 9497
const profile = mkdtempSync(path.join(tmpdir(), "nori-session-ui-"))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const seed = {apiKey: "fake-session-key", baseUrl: "https://api.session.test", model: "fake-session", ambientEnabled: false, backgroundMode: "off", dataseaBg: false, memoryLlmExtract: false, memoryRealtimeExtract: false, smartRecall: false, emotionLlm: false, petTouchSpeech: false}
const shim = `
localStorage.setItem("intro_seen_v1","1"); localStorage.setItem("storage_asked","1");
window.NoriBridge={listInstalled:()=>JSON.stringify([{id:"ARGNori",entryBase:"ARGNori"}])};
window.__files=JSON.parse(localStorage.getItem("__session_files")||"{}");
window.__files["settings.json"]??=${JSON.stringify(JSON.stringify(seed))};
window.__requests=[]; window.__stops=0; window.__pickCancel=false;
window.NoriChat={
 readFile:n=>window.__files[n]||"",
 writeFile:(n,v)=>{if(n==="chat.json"&&window.__chatSaveFail)return "err:storage";window.__files[n]=v;localStorage.setItem("__session_files",JSON.stringify(window.__files));return "ok"},
 isStorageReady:()=>true,hasAllFilesAccess:()=>true,getStorageDir:()=>"test",
 chat:()=>setTimeout(()=>window.__noriChatRes?.(JSON.stringify({ok:true,content:"{}"})),5),
 chatStream:(_url,_key,_model,json)=>window.__requests.push(JSON.parse(json)),
 memoryDispatchToken:()=>"browser",
 memoryProfileDispatchToken:()=>JSON.parse(window.__files["settings.json"]).memoryProfileInChat===true ? "profile:browser" : "",
 chatStreamWithMemory:(_url,_key,_model,json,_thinking,token)=>{
  if(token==="profile:browser"&&!window.NoriChat.memoryProfileDispatchToken())throw new Error("mock profile disabled");
  window.__requests.push(JSON.parse(json));window.__noriChatDispatched?.();
 },
 chatStop:()=>window.__stops++,ttsStop:()=>{},cosyTtsStop:()=>{},
	closeFloatBubble:()=>window.__bubbleClosed=true,
 pickImageFile:requestId=>setTimeout(()=>window.__noriImagePickedRes?.(JSON.stringify(window.__pickCancel
  ? {ok:false,requestId,message:"未选择图片"}
  : {ok:true,requestId,dataUrl:window.__imageData,mime:"image/png",width:20,height:40,size:100})),20),
};
window.__noriHitTest=()=>({hit:true});
if (new URL(location.href).searchParams.has("shared-proof")) {
 const key=n=>"dual:"+n
 const native=window.NoriChat
 native.readFile=n=>localStorage.getItem(key(n))||""
 native.writeFile=(n,v)=>{localStorage.setItem(key(n),v);return "ok"}
 native.writeFileIfUnchanged=(n,old,v)=>native.readFile(n)===old?native.writeFile(n,v):"conflict"
 native.memoryDispatchToken=()=>"snapshot:"+JSON.parse(native.readFile("memory.json")||"{}").revision
 native.memoryProfileDispatchToken=()=>""
 if (!native.readFile("settings.json")) native.writeFile("settings.json",JSON.stringify(${JSON.stringify(seed)}))
}
window.__emit=delta=>window.__noriChatDelta?.(delta);
window.__done=content=>window.__noriChatDone?.(JSON.stringify({ok:true,content}));
window.__fail=message=>window.__noriChatError?.(JSON.stringify({message}));
if (new URL(location.href).searchParams.has("ambient-proof")) {
 let time=Date.now(); Date.now=()=>time;
 const setInterval=window.setInterval.bind(window);
 window.setInterval=(callback, delay, ...args)=>{
  if (delay===30000) window.__ambientTick=callback;
  return setInterval(callback, delay, ...args);
 };
 window.__advanceAmbient=ms=>{time+=ms;window.__ambientTick()};
}
const image=document.createElement("canvas");image.width=20;image.height=40;image.getContext("2d").fillRect(0,0,20,40);window.__imageData=image.toDataURL("image/png");
const realFetch=window.fetch.bind(window);
window.fetch=(input,options)=>{
 const url=new URL(typeof input==="string"?input:input.url,location.href);
 if(url.pathname.endsWith(".model3.json"))return Promise.resolve(new Response(JSON.stringify({FileReferences:{Motions:{},Expressions:[]}})));
 if(url.origin!==location.origin)return Promise.resolve(new Response(JSON.stringify({list:[],data:[]})));
 return realFetch(input,options);
};
`
const fakeRenderer = `
export {readModelConfig,writeModelConfig} from "/src/services/live2d/config.ts";
export {L2D_FPS_OPTIONS,normalizeFps} from "/src/services/live2d/frameCap.ts";
export {normalizeRenderScale} from "/src/services/live2d/renderScale.ts";
export const createLive2D=()=>{let cv;const noop=()=>{};return {
 mount:async(_spec,options)=>{cv=document.createElement("canvas");cv.width=innerWidth;cv.height=innerHeight;options.host.appendChild(cv)},
 canvas:()=>cv,destroy:async()=>cv?.remove(),getMotions:async()=>[],
 lookAt:noop,resetLook:noop,playExpression:noop,stopExpression:noop,playMotionByIndex:noop,playMotionByName:noop,
 pauseRender:noop,applyFrameCap:noop,setRenderScale:noop
}};`
let server, edge, ws, seq = 0, passed = 0
const pending = new Map(), errors = []
const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
	const id = ++seq
	const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 15000)
	pending.set(id, {resolve, reject, timer})
	ws.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}))
})
const until = async (fn, label) => {
	const end = Date.now() + 20000
	while (Date.now() < end) { if (await fn()) return; await sleep(80) }
	throw new Error(`Timeout: ${label}`)
}
const check = (name, value) => { assert.ok(value, name); passed++; console.log(`PASS ${name}`) }
const body = text => typeof text === "string" ? text.replace(/^【消息发送时间】[^\n]+\n/, "") : text
try {
	server = await createServer({root, configFile: path.join(root, "vite.config.ts"), server: {host: "127.0.0.1", port: webPort, strictPort: true}, plugins: [{
		name: "session-ui-fakes", enforce: "pre",
		resolveId(source, importer) { if (source === "./services/live2d" && importer?.includes("App.vue")) return "\0session-ui-renderer" },
		load(id) { if (id === "\0session-ui-renderer") return fakeRenderer; if (appBefore && id.replaceAll("\\", "/").endsWith("/src/App.vue")) return appBefore },
		transformIndexHtml() { return [{tag: "script", children: shim, injectTo: "head-prepend"}] },
	}]})
	await server.listen()
	edge = spawn(requireEdgeBinary(), ["--headless=new", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "about:blank"], {stdio: "ignore", windowsHide: true})
	let debugUrl
	await until(async () => { try { debugUrl = (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()).webSocketDebuggerUrl; return !!debugUrl } catch { return false } }, "Edge")
	ws = new WebSocket(debugUrl)
	await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
	ws.onmessage = event => {
		const message = JSON.parse(event.data)
		if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
		const item = pending.get(message.id)
		if (!item) return
		clearTimeout(item.timer); pending.delete(message.id)
		message.error ? item.reject(new Error(JSON.stringify(message.error))) : item.resolve(message.result)
	}
	const {targetId} = await cdp("Target.createTarget", {url: "about:blank"})
	const {sessionId} = await cdp("Target.attachToTarget", {targetId, flatten: true})
	await cdp("Runtime.enable", {}, sessionId); await cdp("Page.enable", {}, sessionId)
	await cdp("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 1, mobile: true}, sessionId)
	const js = async expression => {
		const result = await cdp("Runtime.evaluate", {expression, returnByValue: true, awaitPromise: true}, sessionId)
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
		return result.result.value
	}
	const requests = () => js("window.__requests")
	const last = async () => (await requests()).at(-1)
	const assistant = () => js('[...document.querySelectorAll(".bubble-wrap.assistant")].filter(e=>!e.querySelector(".typing")).map(e=>{const copy=e.cloneNode(true);copy.querySelector(".chat-tool-hint")?.remove();return copy.textContent})')
	const sendText = async (text, options = {}) => js(`(async () => {const input=document.querySelector(".chat-input textarea");input.value=${JSON.stringify(text)};input.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,...${JSON.stringify(options)}}))})()`)
	const finish = async content => { await js(`window.__done(${JSON.stringify(content)})`); await sleep(120) }
	const idle = () => until(() => js('!window.__noriDiagChat().typing && !window.__noriDiagChat().chatStreaming && !document.querySelector(".send.stop, .chat-head .stop")'), "session idle")
	const count = n => until(() => js(`window.__requests.length===${n}`), `request ${n}`)
	const poke = async () => {
		if (!baseline) await js('document.querySelector(".image-entry > button").click()')
		await js('document.querySelector(".poke").click()')
	}
	const stop = () => js('document.querySelector(".send.stop, .chat-head .stop").click()')
	const stored = () => js('(() => {const v=JSON.parse(window.NoriChat.readFile("chat.json")||"[]");return Array.isArray(v)?v:v.msgs})()')
	const flush = async () => {
		await js('window.__noriAppPaused=true;window.dispatchEvent(new Event("nori-app-pause"))')
		await js('window.__noriAppPaused=false;window.dispatchEvent(new Event("nori-app-resume"))')
		await sleep(100)
	}
	await cdp("Page.navigate", {url: `http://127.0.0.1:${webPort}`}, sessionId)
	await until(() => js('!!window.__noriDiagChat && !!document.querySelector(".l2d-host canvas") && !!document.querySelector(".chat-input textarea")'), "App mounted")
	await js('document.querySelector(".history-toggle").click()'); await sleep(250)
	check("mount starts no chat request", (await requests()).length === 0)
	await sendText("first"); await count(1)
	check("typed request marks both typing and streaming busy", await js("window.__noriDiagChat().typing && window.__noriDiagChat().chatStreaming"))
	await sendText("composition", {isComposing: true}); await sleep(100)
	check("IME Enter leaves composition draft and does not queue", await js('document.querySelector(".chat-input textarea").value==="composition" && !document.querySelector(".queue-hint")'))
	await sendText("second"); await sendText("third")
	check("busy Enter queues two requests without dispatching early", (await requests()).length === 1 && await js('document.querySelector(".queue-hint").textContent.includes("2")'))
	check("accepted queued drafts clear the input", await js('document.querySelector(".chat-input textarea").value===""'))
	check("submitted and queued messages are already durable before the first reply", (await stored()).filter(m => ["first", "second", "third"].includes(m.content)).length === 3)
	await js('window.__emit("First【表");window.__emit("情:开心】 line。");window.__emit("\\nNext【动作:wave】")')
	let replies
	await until(async () => {
		replies = await assistant()
		assert.ok(replies.every(reply => !reply.includes("表情") && !reply.includes("动作")), "split markers must stay hidden during reveal")
		return replies.length === 1 && replies[0].includes("First line") && replies[0].includes("Next")
	}, "streamed reply revealed")
	check("split markers stay hidden across stream deltas", replies.length === 1 && replies[0].includes("First line") && replies[0].includes("Next") && !replies[0].includes("表情") && !replies[0].includes("动作"))
	await finish("ignored final fallback"); await count(2)
	check("FIFO dispatch sends the second draft before the third", body((await last()).at(-1).content) === "second")
	check("each stream owns one assistant history record", (await assistant()).filter(s => s.includes("First line")).length === 1)
	await finish("Second【表情:害羞】 response。"); await count(3)
	check("done-only fallback strips markers before rendering", (await assistant()).some(s => s.includes("Second response") && !s.includes("表情")))
	check("third draft dispatches only after second finishes", body((await last()).at(-1).content) === "third")
	await finish("Third response。"); await idle()
	check("completed queue removes its UI hint", await js('!document.querySelector(".queue-hint")'))

	await sendText("failure-empty"); await count(4); await sendText("after-failure")
	await js('window.__fail("mock-network")'); await count(5)
	check("empty failure displays one warning and releases the queue", (await assistant()).filter(s => s.includes("mock-network")).length === 1 && body((await last()).at(-1).content) === "after-failure")
	await js('window.__emit("Partial survives。");window.__fail("mock-late-failure")'); await idle()
	check("failure after content preserves partial reply without another warning", (await assistant()).some(s => s.includes("Partial survives")) && !(await assistant()).some(s => s.includes("mock-late-failure")))
	check("partial failure displays a connection status", await js('[...document.querySelectorAll(".bubble-wrap .chat-tool-hint")].some(e=>e.textContent==="连接中断")'))
	await flush()
	check("interrupted reply keeps its status in history", (await stored()).some(m => m.content.includes("Partial survives") && m.replyStatus === "interrupted"))
	check("error warning never enters persisted history", !(await stored()).some(m => m.error || m.content.includes("mock-network")))
	check("failed generation keeps its accepted user submission", (await stored()).some(m => m.role === "user" && m.content === "failure-empty"))

	await sendText("stop-typed"); await count(6); await js('window.__emit("Stopped partial。")')
	const stopsBefore = await js("window.__stops")
	await stop(); await idle()
	check("typed stop reaches native cancellation and releases busy state", await js(`window.__stops>${stopsBefore} && !window.__noriDiagChat().typing && !window.__noriDiagChat().chatStreaming`))
	check("typed stop keeps received text without an error warning", (await assistant()).some(s => s.includes("Stopped partial")) && !(await assistant()).some(s => s.includes("已停止")))
	check("stopped partial reply displays a stop status", await js('[...document.querySelectorAll(".bubble-wrap .chat-tool-hint")].some(e=>e.textContent==="已停止")'))
	await flush()
	check("stopped reply has a separate status in history", (await stored()).some(m => m.content.includes("Stopped partial") && m.replyStatus === "stopped"))
	check("cancelled transport removes singleton stream callbacks", await js('!window.__noriChatDelta && !window.__noriChatDone && !window.__noriChatError'))
	check("cancelled generation keeps its accepted user submission", (await stored()).some(m => m.role === "user" && m.content === "stop-typed"))
	await sendText("after-stop"); await count(7); await finish("After stop response。"); await idle()
	check("a new typed stream can finish after cancellation", (await assistant()).some(s => s.includes("After stop response")))

	await poke(); await count(8)
	check("poke uses the touch stream without typed busy state", await js('!window.__noriDiagChat().typing && !!document.querySelector(".send.stop, .chat-head .stop")'))
	await sendText("queued-behind-touch"); await sleep(100)
	check("typed input waits while a touch reply is streaming", (await requests()).length === 8 && await js('document.querySelector(".queue-hint").textContent.includes("1")'))
	await stop(); await count(9)
	check("touch stop releases a queued typed request", body((await last()).at(-1).content) === "queued-behind-touch")
	await finish("Queued after touch。"); await idle()
	check("touch stop does not add an error message", !(await assistant()).some(s => s.includes("已停止")))
	await poke(); await count(10); await js('window.__emit("Touch clean【表")'); await finish("Touch clean【表"); await idle()
	check("unfinished touch marker is discarded at stream completion", (await assistant()).some(s => s === "Touch clean"))
	await sendText("fresh-buffer"); await count(11); await js('window.__emit("Fresh text。")'); await finish("Fresh text。"); await idle()
	check("new typed reply starts with an independent marker buffer", (await assistant()).some(s => s.includes("Fresh text")) && !(await assistant()).some(s => s.includes("表Fresh")))

	const choose = async cancelled => {
		await js(`window.__pickCancel=${cancelled};document.querySelector(".image-entry > button").click()`)
		if (!baseline) await js('document.querySelector(".image-menu button").click()')
		await js('document.querySelector(".image-menu button").click()')
		await until(() => js('!document.querySelector(".image-menu button") && !document.querySelector(".image-entry > button").disabled'), "image picker")
	}
	await choose(true)
	check("cancelled picker leaves no pending image and permits another selection", await js('!document.querySelector(".image-preview-row") && !document.querySelector(".image-entry > button").disabled'))
	await choose(false)
	check("successful selection shows the pending preview", await js('!!document.querySelector(".image-preview-row .image-preview")'))
	await sendText("look-once"); await count(12)
	let imagePayload = await last()
	check("selected image belongs to the current user payload", Array.isArray(imagePayload.at(-1).content) && imagePayload.at(-1).content.some(p => p.type === "image_url"))
	check("dispatch consumes the pending image while retaining a sent preview", await js('!document.querySelector(".image-preview-row") && document.querySelectorAll(".message-image").length===1'))
	await finish("Image response。"); await idle(); await flush()
	let history = await stored()
	check("persisted image message has a text placeholder and no binary parts", history.some(m => m.role === "user" && m.content === "[图片] look-once") && history.every(m => !m.parts && !JSON.stringify(m).includes("data:image")))
	await sendText("plain-after-image"); await count(13)
	const plainPayload = await last()
	check("later request keeps the earlier image as text-only history", plainPayload.every(m => typeof m.content === "string") && plainPayload.some(m => m.role === "user" && body(m.content) === "[图片] look-once"))
	await finish("Plain response。"); await idle(); await flush()
	check("plain reply and image placeholder both survive persistence", (await stored()).some(m => m.content === "Plain response。") && (await stored()).some(m => m.content === "[图片] look-once"))
	check("new user and assistant records have stable identities and original timezone offsets", (await stored()).filter(m => m.role !== "system").every(m => typeof m.id === "string" && Number.isInteger(m.utcOffsetMinutes)))
	await js('window.__chatSaveFail=true')
	await sendText("unsaved-draft"); await sleep(100)
	check("failed submission retains its draft and starts no transport", await js('document.querySelector(".chat-input textarea").value==="unsaved-draft"') && (await requests()).length === 13 && !(await stored()).some(m => m.content === "unsaved-draft"))
	await js('window.__chatSaveFail=false')
	await cdp("Page.reload", {}, sessionId)
	// Reload can return before the old document is replaced. The fixture resets
	// its request list in the new document, before Vue mounts the history toggle.
	await until(() => js('window.__requests?.length === 0 && !!window.__noriDiagChat && !!document.querySelector(".history-toggle") && !!document.querySelector(".chat-input textarea")'), "reloaded chat mounted")
	await js('document.querySelector(".history-toggle").click()')
	await until(() => js('document.querySelector(".history-toggle")?.getAttribute("aria-expanded") === "true" && !!document.querySelector(".chat-history")?.offsetHeight'), "reloaded chat history opened")
	check("reload restores textual history while transient image previews disappear", await js('document.querySelector(".chat-msgs").textContent.includes("look-once") && document.querySelector(".chat-msgs").textContent.includes("Plain response") && !document.querySelector(".message-image")'))

	const beforeNote = (await requests()).length
	await sendText("hold-for-queue"); await count(beforeNote + 1)
	await sendText("cancel-this-queue-item")
	await js('document.querySelector(".queue-hint summary").click()')
	await js('window.__chatSaveFail=true;document.querySelector(".queue-hint button").click()')
	check("failed cancellation keeps queued work intact", await js('!!document.querySelector(".queue-hint button")') && (await stored()).some(m => m.content === "cancel-this-queue-item"))
	await js('window.__chatSaveFail=false;document.querySelector(".queue-hint button").click()')
	check("cancel returns queued text to an empty draft", await js('document.querySelector(".chat-input textarea").value === "cancel-this-queue-item"'))
	await finish("Queue finished。"); await idle(); await flush()
	check("cancelled pending message is neither sent nor restored by a flush", (await requests()).length === beforeNote + 1 && !(await stored()).some(m => m.content === "cancel-this-queue-item"))
	await sendText("scroll-while-streaming"); await count(beforeNote + 2)
	await js('document.querySelector(".chat-msgs").scrollTop=0')
	const backToBottom = '[...document.querySelectorAll(".chat-head button")].find(b=>b.textContent==="回到底部")'
	await until(() => js(`!!(${backToBottom})`), "scrolled to older chat")
	if (!baseline) {
		check("latest button fits on one line alongside streaming controls", await js(`(() => {
			const button = ${backToBottom}, header = button.parentElement
			const range = document.createRange(); range.selectNodeContents(button)
			const text = range.getBoundingClientRect(), box = button.getBoundingClientRect()
			return range.getClientRects().length === 1 && text.left >= box.left && text.right <= box.right &&
				text.bottom <= box.bottom && header.scrollWidth <= header.clientWidth
		})()`))
		check("sent messages no longer show a continuation shortcut", await js('![...document.querySelectorAll(".chat-msgs button")].some(b=>b.textContent.trim()==="留到下次")'))
	}
	await js('window.__emit("Scroll response。")'); await finish("Scroll response。"); await idle()
	check("stream completion does not scroll away from older messages", await js(`!!(${backToBottom}) && document.querySelector(".chat-msgs").scrollTop<=8`))
	await js(`(${backToBottom}).click()`)
	await until(() => js(`!(${backToBottom}) && document.querySelector(".chat-msgs").scrollTop>0`), "scrolled to latest chat")
	await js('const input=document.querySelector(".chat-input textarea");input.value="draft-before-diary";input.dispatchEvent(new Event("input",{bubbles:true}))')
	await js('window.confirm=()=>true;window.__files["nori-diary.json"]=JSON.stringify({schemaVersion:1,revision:1,suppressed:{},entries:[{date:"2022-05-18",content:"日记引用测试原文",mood:"平静",createdAt:1,msgCount:1,status:"final"}]});document.querySelector(".side-rail-handle").click()')
	if (baseline) await js('[...document.querySelectorAll(".side-action")].find(b=>b.textContent.trim()==="日记").click()')
	else {
		await js('[...document.querySelectorAll(".side-action")].find(b=>b.textContent.trim()==="回忆").click()')
		await js('document.querySelector(".destinations button").click()')
	}
	await until(() => js('!!document.querySelector("[aria-label=更多单篇操作]")'), "diary mounted")
	await js('document.querySelector("[aria-label=更多单篇操作]").click()')
	await js('[...document.querySelectorAll(".entry-menu button")].find(b=>b.textContent==="聊聊这一页").click()')
	await until(() => js('!document.querySelector(".diary-notebook")'), "diary closed")
	check("discuss diary preserves the existing draft", await js('document.querySelector(".queue-hint").textContent.includes("2022-05-18") && document.querySelector(".chat-input textarea").value==="draft-before-diary"'))
	await sendText("recall-that-day"); await count(beforeNote + 3)
	check("diary excerpt is separate from user text", (await last()).some(m => m.role === "system" && m.content.includes("日记引用测试原文")) && body((await last()).at(-1).content) === "recall-that-day")
	await finish("Diary response。"); await idle()
	await sendText("plain-after-diary"); await count(beforeNote + 4)
	check("diary excerpt does not persist or enter subsequent requests", !(await last()).some(m => m.content.includes("日记引用测试原文")) && !(await stored()).some(m => m.content.includes("日记引用测试原文")))
	await finish("Plain response。"); await idle()
	await sendText("给下次的自己留一句：先改第三段，数据已经找好了")
	assert.equal(await js('JSON.parse(window.__files["continuation.json"]).note'), "先改第三段，数据已经找好了")
	assert.equal(await js('document.querySelector(".chat-input textarea").value'), "")
	check("main saves the continuation without sending chat", (await requests()).length === beforeNote + 4)
	const profileText = request => request.find(message => message.role === "system" && message.content.startsWith("【聊天画像】"))?.content ?? ""
	const hasProfile = request => !!profileText(request)
	const enableProfile = enabled => js(`window.NoriChat.writeFile("settings.json",JSON.stringify({...JSON.parse(window.__files["settings.json"]),memoryProfileInChat:${enabled}}))`)
	if (!baseline) {
		await js(`(() => {
			const record = (id, type, content) => ({id,type,sourceKind:"manual",content,
				importance:0.7,confidence:1,createdAt:Date.now(),updatedAt:Date.now(),lastAccessedAt:0,accessCount:0,tags:[],decayDays:null});
			window.NoriChat.writeFile("memory.json",JSON.stringify({schemaVersion:2,revision:100,memories:[
				record("profile-style","preference","我喜欢简洁的说明"),
				record("profile-address","core","我叫青叶"),
				record("profile-home","fact","我住在杭州"),
			],summaries:[]}));
		})()`)
		await enableProfile(true)
		await sendText("profile-demo"); await count(beforeNote + 5)
		const profile = profileText(await last())
		check("main regular text uses the address and style without sending background in the profile",
			profile.includes("青叶") && profile.includes("简洁的说明") && !profile.includes("杭州"))
		await sendText("profile-after-off")
		await enableProfile(false)
		await finish("Profile response。"); await count(beforeNote + 6)
		check("main queued request honors profile being disabled before dispatch", !hasProfile(await last()))
		await finish("No profile response。"); await idle()
		await enableProfile(true)
	}
	await cdp("Page.navigate", {url: `http://127.0.0.1:${webPort}/bubble.html`}, sessionId)
	await until(() => js('!!document.querySelector(".bubble-input")'), "Bubble mounted")
	const bubbleSend = async text => js(`(async () => {const input=document.querySelector(".bubble-input");input.value=${JSON.stringify(text)};input.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))})()`)
	const bubbleIdle = () => until(() => js('document.querySelector(".bubble-panel")?.getAttribute("aria-busy")==="false"'), "Bubble idle")
	if (!baseline) await verifyBubbleLook({js, check, until})
	await bubbleSend("继续")
	check("Bubble restores the main note into draft without a model call", await js('document.querySelector(".bubble-input").value === "先改第三段，数据已经找好了" && !window.__requests.length'))
	await bubbleSend("已经改完")
	await bubbleSend("接着上次")
	check("completed continuation does not resurface", await js('JSON.parse(window.__files["continuation.json"]).note === null && document.querySelector(".bubble-input").value === "" && !window.__requests.length'))
	await bubbleSend("bubble-failure"); await count(1)
	if (!baseline) check("fresh Bubble page reads the shared enabled profile setting", profileText(await last()).includes("青叶"))
	check("Bubble commits user submission before generation completes", (await stored()).some(m => m.role === "user" && m.content === "bubble-failure"))
	await js('window.__fail("bubble-network")'); await bubbleIdle()
	check("Bubble failure keeps the accepted submission", (await stored()).some(m => m.content === "bubble-failure"))
	if (!baseline) await enableProfile(false)
	await bubbleSend("bubble-stop"); await count(2)
	if (!baseline) check("Bubble honors disabling the shared profile without reopening", !hasProfile(await last()))
	await js('document.querySelector(".bubble-send.stop").click()'); await bubbleIdle()
	check("Bubble cancellation keeps the accepted submission", (await stored()).some(m => m.content === "bubble-stop"))
	await js('window.__chatSaveFail=true')
	await bubbleSend("bubble-unsaved"); await sleep(100)
	check("Bubble save failure retains its draft and starts no request", await js('document.querySelector(".bubble-input").value==="bubble-unsaved"') && (await requests()).length === 2 && !(await stored()).some(m => m.content === "bubble-unsaved"))
	await js('window.__chatSaveFail=false;window.__bubbleSettings=window.__files["settings.json"];window.__files["settings.json"]=JSON.stringify({...JSON.parse(window.__bubbleSettings),apiKey:""})')
	await bubbleSend("bubble-needs-config"); await sleep(100)
	check("Bubble missing configuration retains its draft", await js('document.querySelector(".bubble-input").value==="bubble-needs-config"') && (await requests()).length === 2)
	await js('window.__files["settings.json"]=window.__bubbleSettings')
	await bubbleSend("bubble-close"); await count(3)
	await js('document.querySelector(".bubble-close").click()'); await bubbleIdle()
	check("Bubble close aborts the request after preserving its user message", await js('window.__bubbleClosed && window.__stops>=2') && (await stored()).some(m => m.content === "bubble-close"))
	if (!baseline) {
		await enableProfile(true)
		await js(`(() => {
			const store=JSON.parse(window.NoriChat.readFile("memory.json"));
			const name=store.memories.find(record=>record.id==="profile-address");
			name.content="我叫小雨"; name.updatedAt++; store.revision++;
			store.memories=store.memories.filter(record=>record.id!=="profile-style");
			store.tombstones=[...(store.tombstones??[]),{id:"profile-style",at:Date.now()}];
			window.NoriChat.writeFile("memory.json",JSON.stringify(store));
		})()`)
		await bubbleSend("profile-after-edit"); await count(4)
		const updated = profileText(await last())
		check("Bubble reloads the corrected address and excludes the deleted preference on its next payload",
			updated.includes("小雨") && !/青叶|简洁的说明|杭州/.test(updated))
		await finish("收到。"); await bubbleIdle()

		const query = "我的名字是什么？"
		const recallFixture = () => {
			const now = Date.now()
			const record = (id, content, importance) => ({id, content, type: "core", importance, createdAt: now, updatedAt: now})
			return {schemaVersion: 2, revision: 200, summaries: [], memories: [
				record("exact-name", "我叫青叶", 0.1),
				...Array.from({length: 10}, (_, index) => record(`practice${index}`, `我的名字是什么，这是第${index}份练习题`, 1)),
			]}
		}
		const evidence = request => request.filter(message => message.role === "system" && message.content.startsWith("【长期记忆】"))
		await js('window.NoriChat.writeFile("settings.json",JSON.stringify({...JSON.parse(window.__files["settings.json"]),smartRecall:true,timeAware:false,memoryProfileInChat:false}))')
		for (const [page, selector, send, waitIdle] of [
			["/", ".chat-input textarea", sendText, idle], ["/bubble.html", ".bubble-input", bubbleSend, bubbleIdle],
		]) {
			await js(`window.NoriChat.writeFile("memory.json", ${JSON.stringify(JSON.stringify(recallFixture()))})`)
			await cdp("Page.navigate", {url: `http://127.0.0.1:${webPort}${page}`}, sessionId)
			await until(() => js(`!!document.querySelector(${JSON.stringify(selector)})`), `${page} mounted for recall`)
			await js(`window.__rerankPrompts=[];
				const respond=(requestId,content)=>queueMicrotask(()=>window.__noriChatRes?.(JSON.stringify({requestId,ok:true,content})));
				window.NoriChat.chatRequest=requestId=>respond(requestId,"{}");
				window.NoriChat.chatRequestWithMemory=(requestId,_url,_key,_model,json)=>{
					const prompt=JSON.parse(json)[0].content;
					if(!prompt.startsWith("你是记忆检索助手")) return respond(requestId,"{}");
					window.__rerankPrompts.push(prompt);
					if(window.__rewriteBeforeRerankReply){
						const store=JSON.parse(window.NoriChat.readFile("memory.json"));
						const name=store.memories.find(record=>record.id==="exact-name");
						name.content="我喜欢咖啡"; name.updatedAt++; store.revision++;
						window.NoriChat.writeFile("memory.json",JSON.stringify(store));
					}
					respond(requestId,"[]");
				};`)
			await send(query); await count(1)
			const prompts = await js("window.__rerankPrompts")
			check(`${page} reranks only ordinary candidates`, prompts.length === 1 && /练习题/.test(prompts[0]) && !/青叶/.test(prompts[0]))
			const actual = await last()
			check(`${page} final payload retains only the exact fact after an empty rerank`,
				evidence(actual).length === 1 && /青叶/.test(evidence(actual)[0].content) &&
				!/练习题/.test(evidence(actual)[0].content) && actual.at(-1).content === query)
			await finish("收到。"); await waitIdle()
			if (page === "/") {
				await js('document.querySelector(".history-toggle[aria-expanded=false]")?.click()')
				await js('[...document.querySelectorAll(".chat-msgs .assistant .bubble")].at(-1).dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))')
				await until(() => js('!!document.querySelector(".candidate-card [aria-expanded]")'), "main reply menu")
				await js('document.querySelector(".candidate-card [aria-expanded]").click()')
				await until(() => js('!!document.querySelector(".reply-recall")'), "more reply actions")
				await js('document.querySelector(".reply-recall > summary").click()')
				await until(() => js('!!document.querySelector(".reply-recall .mem-item")'), "accepted reply memories")
				check("main shows only the delivered fact with its correction controls",
					await js('document.querySelectorAll(".reply-recall .mem-item").length===1 && document.querySelector(".reply-recall .mem-text").textContent.includes("我叫青叶") && document.querySelector(".reply-recall #memory-source-exact-name").textContent.includes("记错了")'))
				await js(`import("/src/services/memory/index.ts").then(async memory => {
					await memory.flushMemoryPersist();
					const store=JSON.parse(window.NoriChat.readFile("memory.json"));
					const name=store.memories.find(record=>record.id==="exact-name");
					name.content="我叫绿叶"; name.updatedAt++; store.revision++;
					window.NoriChat.writeFile("memory.json",JSON.stringify(store));
					window.dispatchEvent(new Event("nori-app-resume"));
				})`)
				await until(() => js('document.querySelector(".reply-recall")?.textContent.includes("无法核对")'), "changed memory hidden")
				check("on resume the old reply exposes neither version of a changed fact",
					await js('!/青叶|绿叶/.test(document.querySelector(".reply-recall").textContent)'))
			}
		}
		await js('import("/src/services/memory/index.ts").then(memory => memory.flushMemoryPersist())')
		await js("window.__rewriteBeforeRerankReply=true")
		await bubbleSend(query); await count(2)
		const afterRewrite = evidence(await last()).map(message => message.content).join("\n")
		assert.doesNotMatch(afterRewrite, /青叶|我喜欢咖啡/, "Bubble must omit the stale version and the unrelated replacement")
		check("Bubble final payload omits a same-ID rewrite during rerank",
			await js('window.__rerankPrompts.length===2 && JSON.parse(window.__files["memory.json"]).memories.some(record=>record.id==="exact-name" && record.content==="我喜欢咖啡")'))
		await finish("收到。"); await bubbleIdle()

		for (const [page, selector, send, waitIdle] of [
			["/", ".chat-input textarea", sendText, idle], ["/bubble.html", ".bubble-input", bubbleSend, bubbleIdle],
		]) {
			const before = Date.now() - 8 * 86400000
			const yesterday = Date.now() - 86400000
			const history = [
				{id: "old-day", role: "user", ts: before, content: "我今天不想出门。我喜欢画画。"},
				{id: "swim", role: "user", ts: yesterday, content: "我最近不想去游泳。"},
				{id: "change", role: "user", ts: yesterday + 100, content: "我还是想去游泳了。"},
				...Array.from({length: 6}, (_, i) => ({id: "turn-" + i, role: "assistant", ts: yesterday + 200 + i, content: "接着聊吧。"})),
				{id: "before-switch", role: "user", ts: Date.now() - 5000, content: "我最近不想喝咖啡。"},
			]
			const fixture = {...recallFixture(), summaries: [{id: "old-day-summary", createdAt: before, msgCount: 1,
				fromTs: before, toTs: before, content: "用户今天不想出门。用户喜欢种花。"}]}
			fixture.memories.push({id: "old-wish", type: "event", content: "我最近不想去游泳", importance: .95, createdAt: yesterday, updatedAt: yesterday})
			await js(`window.NoriChat.writeFile("chat.json", ${JSON.stringify(JSON.stringify(history))});
				window.NoriChat.writeFile("memory.json", ${JSON.stringify(JSON.stringify(fixture))});
				window.NoriChat.writeFile("settings.json",JSON.stringify({...JSON.parse(window.__files["settings.json"]),
					timeAware:true,smartRecall:true,memoryLlmExtract:true,memoryRealtimeExtract:false,trimHistory:true}));`)
			await cdp("Page.navigate", {url: `http://127.0.0.1:${webPort}${page}?wishes=1`}, sessionId)
			await until(() => js(`!!document.querySelector(${JSON.stringify(selector)})`), page + " mounted for short-term wishes")
			await js(`window.__rerankPrompts=[];
				window.NoriChat.chatRequest=requestId=>queueMicrotask(()=>window.__noriChatRes?.(JSON.stringify({requestId,ok:true,content:"{}"})));
				window.NoriChat.chatRequestWithMemory=(requestId,_url,_key,_model,json)=>{
					const prompt=JSON.parse(json)[0].content;
					if(prompt.startsWith("你是记忆检索助手")) window.__rerankPrompts.push(prompt);
					queueMicrotask(()=>window.__noriChatRes?.(JSON.stringify({requestId,ok:true,content:"[]"})));
				};`)
			await send("我最近想喝咖啡了。"); await count(1)
			const delivered = JSON.stringify(await last())
			const candidates = await js("window.__rerankPrompts")
			check(page + " applies a correction older than six turns before reranking and dispatch",
				candidates.length === 1 && /练习题/.test(candidates[0]) && !/不想去游泳/.test(candidates[0] + delivered) && /还是想去游泳/.test(delivered))
			check(page + " excludes expired and reversed wishes at the bridge",
				!/不想出门|不想喝咖啡/.test(delivered) && /我最近想喝咖啡了/.test(delivered))
			check(page + " retains independent facts and original journal text",
				/喜欢种花/.test(delivered) && /喜欢画画/.test(delivered) &&
				(await stored()).some(row => row.content === history[0].content))
			await finish("收到。"); await waitIdle()
		}

		const past = Date.now() - 5 * 86400000
		const goal = {id: "ambient-goal", content: "复习日语", type: "project", tags: ["goal"], createdAt: past, updatedAt: past}
		const question = "关于「复习日语」，最近进展怎么样？"
		const goalCooldown = () => js('JSON.parse(window.__files["memory.json"]).memories.find(m=>m.id==="ambient-goal").lastGoalCareAt ?? null')
		for (const [page, selector, send, waitIdle, stopReply] of [
			["/", ".chat-input textarea", sendText, idle, stop],
			["/bubble.html", ".bubble-input", bubbleSend, bubbleIdle, () => js('document.querySelector(".bubble-send.stop").click()')],
		]) {
			const fixture = recallFixture()
			fixture.resetAt = Date.now()
			fixture.memories.push(goal)
			await js(`window.NoriChat.writeFile("memory.json", ${JSON.stringify(JSON.stringify(fixture))});
				window.NoriChat.writeFile("settings.json",JSON.stringify({...JSON.parse(window.__files["settings.json"]),memoryLlmExtract:true,memoryRealtimeExtract:false}));`)
			await cdp("Page.navigate", {url: `http://127.0.0.1:${webPort}${page}?receipts=1`}, sessionId)
			await until(() => js(`!!document.querySelector(${JSON.stringify(selector)})`), `${page} mounted for receipts`)
			await js(`import("/src/services/memory/index.ts").then(memory => {
				memory.setDiagEnabled(true);
				window.__recallStats = () => [memory.injectCount(), memory.listAll().memories.find(record => record.id === "exact-name").accessCount ?? 0];
				window.NoriChat.chatStreamWithMemoryReceipt = (id, _url, _key, _model, json) => {
					window.__requests.push(JSON.parse(json));
					window.__acceptMemory = () => window.__noriChatStreamAccepted?.(id);
				};
				window.NoriChat.chatRequest = id => window.__noriChatRes?.(JSON.stringify({requestId:id, ok:true, content:"{}"}));
				window.NoriChat.chatRequestWithMemory = (requestId, _url, _key, _model, json, _thinking, token) => {
					if(token!=="browser") throw new Error("unexpected memory snapshot");
					const prompt = JSON.parse(json)[0].content;
					const content = prompt.includes("目标清单") ? JSON.stringify({done: [
						{id: "ambient-goal", outcome: "completed", quote: "复习日语完成了"}
					]}) : "{}";
					setTimeout(() => window.__noriChatRes?.(JSON.stringify({requestId, ok: true, content})), 5);
				};
			})`)
			const recallStats = () => js("window.__recallStats()")
			for (const [index, text] of ["别再提醒我复习日语了", "嗯", "现在可以提醒我了"].entries()) {
				await send(text); await count(index + 1)
				const system = (await last()).filter(x => x.role === "system").map(x => x.content).join("\n")
				check(page + " goal reminder follows " + text, system.includes("【自然地关心】") === (index === 2))
				if (index === 0) assert.doesNotMatch(evidence(await last()).map(x => x.content).join("\n"), /复习日语/)
				await js('window.__fail("请求未接受")'); await waitIdle()
			}
			check(page + " skipped and rejected reminders leave cooldown unset", await goalCooldown() === null)
			for (const [index, text] of ["以后别再提醒我复习日语了", "现在可以问我了", "现在可以提醒我复习日语了"].entries()) {
				await send(text); await count(index + 4)
				const system = (await last()).filter(x => x.role === "system").map(x => x.content).join("\n")
				check(page + " applies scoped permission after " + text, system.includes("【自然地关心】") === (index === 2))
				await js('window.__fail("请求未接受")'); await waitIdle()
			}
			await js("window.__requests.length=0")
			await send(query); await count(1)
			check(`${page} calling the native bridge alone does not record a recall`, (await recallStats()).join() === "0,0")
			await js('window.__fail("请求未接受")'); await waitIdle()
			check(`${page} rejection before acceptance leaves the recall unchanged`, (await recallStats()).join() === "0,0")
			await send(query); await count(2)
			await js("window.__acceptMemory(); window.__acceptMemory()")
			check(`${page} duplicate acceptance records one exposure without strengthening`, (await recallStats()).join() === "1,0")
			await finish("你叫青叶。"); await waitIdle()
			check(`${page} a completed reply strengthens the accepted recall once`, (await recallStats()).join() === "1,1")
			await send(query); await count(3)
			await js(`window.__acceptMemory(); window.__emit(${JSON.stringify(question.slice(0, -1))})`)
			await js('window.__noriAppPaused=true; window.dispatchEvent(new Event("nori-app-pause")); window.__emit("？")')
			await stopReply(); await waitIdle()
			await js('window.__noriAppPaused=false; window.dispatchEvent(new Event("nori-app-resume"))')
			check(`${page} an unrelated reply and a question completed while hidden leave the goal due`, await goalCooldown() === null)
			await send(query); await count(4)
			await js(`window.__acceptMemory(); window.__emit(${JSON.stringify(question)})`)
			await until(async () => (await goalCooldown()) > past, `${page} painted question persisted while streaming`)
			await stopReply(); await waitIdle()
			check(`${page} a displayed question starts cooldown before cancel without strengthening`, (await recallStats()).join() === "3,1")
			await send("复习日语完成了"); await count(5)
			await js("window.__acceptMemory()")
			await finish("恭喜你！"); await waitIdle()
			const storedGoal = () => js('JSON.parse(window.__files["memory.json"]).memories.find(m=>m.id==="ambient-goal")')
			await until(async () => (await storedGoal())?.goalOutcome === "completed", `${page} persisted the goal outcome`)
			check(`${page} closes the goal into history with real-time extraction off`, !!(await storedGoal()).invalidAt)
		}

		await js(`window.NoriChat.writeFile("memory.json", ${JSON.stringify(JSON.stringify({...recallFixture(), resetAt: Date.now(), memories: [goal]}))});
			window.NoriChat.writeFile("habit-profile.json", "{}");
			window.NoriChat.writeFile("settings.json",JSON.stringify({...JSON.parse(window.__files["settings.json"]),ambientEnabled:true,quietMode:"off",memoryDiagnostics:true}));`)
		await cdp("Page.navigate", {url: `http://127.0.0.1:${webPort}/?ambient-proof=1`}, sessionId)
		await until(() => js('!!window.__ambientTick && !!document.querySelector(".chat-input textarea")'), "main mounted for ambient")
		const goalStats = () => js(`import("/src/services/memory/index.ts").then(memory => {
			return [memory.listGoals()[0].lastGoalCareAt ?? null, memory.injectCount()];
		})`)
		await js("window.__noriAppPaused=true; window.__advanceAmbient(300000)")
		check("native pause prevents local goal cooldown", (await goalStats())[0] === null)
		await js('import("/src/services/chat/index.ts").then(chat => { chat.acceptChatMessage(chat.createChatMessage("user","我想静一静")); chat.acceptChatMessage(chat.createChatMessage("user","嗯")) })')
		await js("window.__noriAppPaused=false; window.__advanceAmbient(660000)")
		check("shared quiet request prevents a local question after acknowledgment", !await js('document.querySelector(".portrait-reply")?.textContent.includes("进展怎么样")'))
		await js('import("/src/services/chat/index.ts").then(chat => chat.acceptChatMessage(chat.createChatMessage("user","现在可以继续聊了")))')
		await js("window.__noriAppPaused=false; window.__advanceAmbient(660000)")
		await until(() => js('document.querySelector(".portrait-reply")?.textContent.includes("进展怎么样")'), "local goal question rendered")
		const [askedAt, injects] = await goalStats()
		check("the rendered local goal question starts cooldown without remote exposure", askedAt > past && injects === 0)
		await verifySharedDeletion(cdp, sessionId, until, check, webPort)
		await verifyChatCoordination({
			navigate: path => cdp("Page.navigate", {url: "http://127.0.0.1:" + webPort + path}, sessionId),
			js, until, check, requests, last, stored, sendText, bubbleSend, bubbleIdle, idle, finish, count, seed,
		})
	}
	check("no unhandled page exception", errors.length === 0)
	console.log(`\n${passed} chat session checks passed (${baseline ? "stage7 baseline" : "current App"}; fake native bridge/renderer; no external API)`)
} catch (error) {
	console.error(error); if (errors.length) console.error(errors)
	process.exitCode = 1
} finally {
	for (const item of pending.values()) clearTimeout(item.timer)
	ws?.close(); edge?.kill(); await server?.close()
}
