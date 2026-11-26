export async function checkRadioArchive(js, check) {
	await js('window.__radioFetch = window.fetch; window.fetch = (url,...args) => /itunes.apple.com|api.github.com/.test(String(url)) ? Promise.resolve(new Response(JSON.stringify(String(url).includes("github") ? [] : {results:[{trackName:"测试声景",description:"雨夜的录音",collectionName:"测试电台",releaseDate:"2026-01-02T00:00:00Z",trackViewUrl:"https://podcasts.apple.com/cn/test"}]}))) : window.__radioFetch(url,...args)')
	await js('[...document.querySelectorAll(".dock button")].find(button => button.textContent.trim() === "电台").click()')
	check("dock opens the radio page", await js('!!document.querySelector(".radio-page")'))
	check("radio starts with a conversation instead of a feed", await js('!!document.querySelector(".idea-chat input") && !document.querySelector(".newsroom")'))
	check("radio fits the existing stage inside the booth", await js('(()=>{const box=document.querySelector(".booth").getBoundingClientRect(),model=document.querySelector(".l2d-host").getBoundingClientRect();return model.height>0 && model.top>=box.top-2 && model.bottom<=box.bottom+2})()'))
	await js('window.__radioOriginalRequest=window.NoriChat.chatRequest;window.NoriChat.chatRequest=id=>{window.__radioAnswer=()=>window.__noriChatRes(JSON.stringify({requestId:id,ok:true,content:"我也喜欢雨声。你听见了吗？"}))};const field=document.querySelector(".idea-chat .chat-input input");field.value="听雨。想起旧伞。";field.dispatchEvent(new Event("input",{bubbles:true}));')
	await js('document.querySelector(".idea-chat .send").click()')
	check("radio sends one right-aligned user bubble and shows pending dots", await js('(()=>{const wrap=document.querySelector(".idea-log .user"), bubbles=wrap?.querySelectorAll(".bubble"); return bubbles?.length===1 && Math.abs(wrap.getBoundingClientRect().right-bubbles[0].getBoundingClientRect().right)<3 && !!document.querySelector(".idea-log .typing")})()'))
	await js('window.__radioAnswer();window.NoriChat.chatRequest=window.__radioOriginalRequest;delete window.__radioOriginalRequest;delete window.__radioAnswer')
	check("radio replaces pending dots with assistant sentence bubbles", await js('document.querySelectorAll(".idea-log .assistant:last-child .bubble").length===2 && !document.querySelector(".idea-log .typing")'))
	await js('window.__radioSaved=window.NoriChat.chatRequest;window.NoriChat.chatRequest=id=>queueMicrotask(()=>window.__noriChatRes(JSON.stringify({requestId:id,ok:true,content:"旧伞上的雨声\\n从旧伞聊起。"})));document.querySelector(".idea-chat>button").click()')
	await js('window.NoriChat.chatRequest=id=>{window.__outlineId=id};document.querySelector(".proposal button").click()')
	await js('document.querySelector(".radio-page button[aria-label=关闭电台]").click()')
	await js('[...document.querySelectorAll(".dock button")].find(button=>button.textContent.trim()==="电台").click()')
	await js('document.querySelector(".radio-page [role=status] button").click();window.NoriChat.chatRequest=window.__radioSaved')
	check("reopening during production then cancelling returns to the editable chat proposal", await js('!!document.querySelector(".proposal button") && document.querySelector(".radio-page [role=status]").textContent.includes("已取消")'))
	await js('window.NoriChat.chatRequest=id=>{window.__releaseOutline=()=>window.__noriChatRes(JSON.stringify({requestId:id,ok:true,content:"雨声"}))};document.querySelector(".proposal button").click()')
	await js('document.querySelector(".radio-page button[aria-label=关闭电台]").click()')
	await js('[...document.querySelectorAll(".dock button")].find(button=>button.textContent.trim()==="电台").click()')
	await js('window.NoriChat.chatRequest=id=>queueMicrotask(()=>window.__noriChatRes(JSON.stringify({requestId:id,ok:true,content:"雨落在伞上。"})));window.__releaseOutline()')
	for(let attempt=0;attempt<100 && !await js('!!document.querySelector(".radio-page .station")');attempt++) await new Promise(resolve=>setTimeout(resolve,50))
	check("retrying and reopening during production opens the new episode", await js('!!document.querySelector(".radio-page .station") && document.querySelector(".radio-page h2")?.textContent==="旧伞上的雨声"'))
	await js('window.NoriChat.chatRequest=window.__radioSaved;document.querySelector(".radio-page nav .library").click()')
	await js('const savedConfirm=window.confirm;window.confirm=()=>true;[...document.querySelectorAll(".radio-page article button")].find(button=>button.textContent==="删除").click();window.confirm=savedConfirm')
	for(let attempt=0;attempt<100 && await js('!!document.querySelector(".radio-page article")');attempt++) await new Promise(resolve=>setTimeout(resolve,50))
	await js('[...document.querySelectorAll(".radio-page nav button")].find(button=>button.textContent.includes("选题台")).click()')
	await js('[...document.querySelectorAll(".radio-page button")].find(button=>button.textContent.includes("逛逛素材库")).click()')
	check("radio shows sourced cards and reuses the existing stage", await js('document.querySelectorAll(".l2d-host").length === 1 && document.querySelector(".newsroom").textContent.includes("测试声景")'))
	await js('const search = document.querySelector(".newsroom input"); search.value="末班车"; search.dispatchEvent(new Event("input",{bubbles:true}))')
	check("local search keeps only the matching topic", await js('document.querySelectorAll(".newsroom article").length === 1 && document.querySelector(".newsroom h3").textContent.includes("末班车")'))
	await js('document.querySelector(".radio-page button[aria-label=关闭电台]").click()')
	await js('window.fetch = window.__radioFetch; delete window.__radioFetch')
	const result = await js('(' + exercise.toString() + ')()')
	for (const [name, passed] of Object.entries(result)) check(name, passed)
}

async function exercise() {
	const {useRadio} = await import("/src/composables/useRadio.ts")
	const {loadAudio} = await import("/src/services/radio/library.ts")
	const cfg = {ttsEnabled: false, ttsProvider: "fish", ttsApiKey: "fixture", apiKey: "fixture", model: "fixture", baseUrl: "fixture"}
	const station = () => useRadio(() => cfg, () => false)
	const first = station()
	await first.load()
	const bridge = window.NoriChat
	let calls = 0, synth = 0
	bridge.chatRequest = requestId => {
		const content = ["好的，以下是选题：\n1. 窗外的两种雨【表情：温柔】\n2. 最后一班车【动作:wave】", "以下是大纲：\n1. 走进雨里【动作:点头】\n2. 绕过路口", "窗外有雨。【表情:温柔】", "路口有人撑开伞。", "雨停了。"][calls++]
		queueMicrotask(() => window.__noriChatRes?.(JSON.stringify({requestId, ok: !!content, content})))
	}
	const regularChat = bridge.chatRequest
	const replies = ["你会留意哪一段雨声？","是那把旧伞的声音吧。","窗外的两种雨\n从旧伞上的雨声聊起。"]
	bridge.chatRequest = requestId => queueMicrotask(() => window.__noriChatRes?.(JSON.stringify({requestId,ok:true,content:replies.shift()})))
	first.ideas.draft.value="听见窗外下雨"; await first.ideas.reply()
	first.ideas.draft.value="我想起旧伞"; await first.ideas.reply(); await first.ideas.summarize()
	const summary=first.ideas.proposal.value?.summary
	const inspired=first.ideas.turns.value.length===4 && summary==="从旧伞上的雨声聊起。" && !first.library.value.length
	bridge.chatRequest=regularChat
	first.toggleInterest("城市与旅行")
	await first.discover("熟悉的地方")
	const discovered = first.cards.value.length === 2 && first.interests.value.length === 1 && first.cards.value[0] === "窗外的两种雨"
	first.title.value = first.cards.value[0]; first.minutes.value = 3
	await first.produce(undefined,{title:first.title.value,summary:"短讯材料",source:"来源样本",category:"科技",url:"https://github.com/godotengine/godot/releases",published:"2026-01-02T00:00:00Z"},summary)
	const episode = first.selected.value
	const draft = calls === 5 && episode?.chapters[0].text === "窗外有雨。" && episode.chapters.at(-1).title === "尾声" && episode.chapters.every(chapter => chapter.text && !chapter.seconds)
	cfg.ttsEnabled = true
	const bytes = new Uint8Array(16044), header = new DataView(bytes.buffer)
	for (const [position, word] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "data"]]) [...word].forEach((char, index) => bytes[position + index] = char.charCodeAt(0))
	for (const [position, number] of [[4,16036],[16,16],[24,8000],[28,16000],[40,16000]]) header.setUint32(position, number, true)
	for (const [position, number] of [[20,1],[22,1],[32,2],[34,16]]) header.setUint16(position, number, true)
	const audio = btoa(String.fromCharCode(...bytes))
	bridge.ttsStream = () => queueMicrotask(() => {
		if (++synth === 2) window.__noriTtsError(JSON.stringify({message:"fixture failure"}))
		else { window.__noriTtsChunk(audio); window.__noriTtsDone('{"ok":true}') }
	})
	await first.produce(episode)
	const partial = synth === 2 && episode.chapters[0].seconds === 1 && episode.chapters[1].seconds === 0
	await first.produce(episode)
	const completed = calls === 5 && synth === 4 && episode.chapters.every(chapter => chapter.seconds === 1)
	episode.lastHeard = Date.now(); first.seek(1.4)
	await loadAudio(episode.id, 0)
	const reopened = station(); await reopened.load()
	const resumed = reopened.resume.value
	const persisted = resumed?.source?.source === "来源样本" && resumed.inspiration === summary && resumed.position === 1.4 && reopened.interests.value.includes("城市与旅行")
	if (resumed) { reopened.select(resumed); await reopened.start(); reopened.pause() }
	const offline = !!resumed && !reopened.message.value && calls === 5 && synth === 4
	window.confirm = () => true
	await reopened.remove(resumed)
	return {"conversation summarizes without producing an episode":inspired,"radio discovers two topics without implicitly changing interests": discovered, "radio saves a text-only episode": draft,
		"failed chapter leaves prior audio intact": partial, "retry records only missing chapters without rewriting": completed,
		"new radio instance restores preferences and exact position": persisted, "offline play uses local audio only": offline,
		"deletion removes episode and chapter blobs": !reopened.library.value.length && !(await loadAudio(episode.id, 0))}
}
