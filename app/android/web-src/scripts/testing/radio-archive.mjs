export async function checkRadioArchive(js, check) {
	await js(`(() => {
		const chat = window.NoriChat, fetch = window.fetch, confirm = window.confirm
		const keys = () => Object.keys(localStorage).filter(key => key.startsWith("radio."))
		const saved = new Map(keys().map(key => [key, localStorage.getItem(key)]))
		window.NoriChat = {...chat}
		window.__restoreRadio = () => {
			window.NoriChat = chat
			window.fetch = fetch
			window.confirm = confirm
			for (const key of keys()) if (!saved.has(key)) localStorage.removeItem(key)
			for (const [key, value] of saved) localStorage.setItem(key, value)
			for (const key of ["__restoreRadio","__radioFetch","__radioOriginalRequest","__radioAnswer","__radioSaved","__outlineId","__releaseOutline"]) delete window[key]
		}
	})()`)
	try {
		await checkCreation(js, check)
	} finally {
		await js("window.__restoreRadio()")
	}
}

async function checkCreation(js, check) {
	await js('window.__radioFetch = window.fetch; window.fetch = (url,...args) => /itunes.apple.com|api.github.com/.test(String(url)) ? Promise.resolve(new Response(JSON.stringify(String(url).includes("github") ? [] : {results:[{trackName:"测试声景",description:"雨夜的录音",collectionName:"测试电台",releaseDate:"2026-01-02T00:00:00Z",trackViewUrl:"https://podcasts.apple.com/cn/test"}]}))) : window.__radioFetch(url,...args)')
	await js('[...document.querySelectorAll(".dock button")].find(button => button.textContent.trim() === "电台").click()')
	check("dock opens the radio page", await js('!!document.querySelector(".radio-page")'))
	await js('document.querySelector(".listen-first .paths button").click()')
	check("without NoriFeed the app offers the three browser catalogues", await js('!window.NoriFeed && document.querySelectorAll(".newsroom .source-state").length===3'))
	await js('document.querySelector(".newsroom .sync").click()')
	for(let attempt=0;attempt<60 && await js('document.querySelector(".newsroom .sync").disabled');attempt++) await new Promise(resolve=>setTimeout(resolve,30))
	await js('document.querySelector(".newsroom .updates")?.click()')
	check("browser fetch still supplies podcast cards", await js('document.querySelector(".newsroom").textContent.includes("测试声景")'))
	await js('document.querySelector(".radio-page nav .create").click()')
	check("create opens the original inspiration conversation", await js('!!document.querySelector(".idea-chat input") && !document.querySelector(".newsroom")'))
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
	await js('document.querySelector(".radio-page nav .create").click()')
	await js('document.querySelector(".radio-nav .browse").click()')
	check("radio shows sourced cards and reuses the existing stage", await js('document.querySelectorAll(".l2d-host").length === 1 && document.querySelector(".newsroom").textContent.includes("测试声景")'))
	await js('const search = document.querySelector(".newsroom input"); search.value="末班车"; search.dispatchEvent(new Event("input",{bubbles:true}))')
	check("local search keeps only the matching topic", await js('document.querySelectorAll(".newsroom article").length === 1 && document.querySelector(".newsroom h3").textContent.includes("末班车")'))
	await js('window.__noriRadioBack()') // 筛选
	await js('window.__noriRadioBack()') // 选题
	await js('document.querySelector(".radio-page button[aria-label=关闭电台]").click()')
	await js('window.fetch = window.__radioFetch; delete window.__radioFetch')
	const result = await js('(' + exercise.toString() + ')()')
	for (const [name, passed] of Object.entries(result)) check(name, passed)
}

async function exercise() {
	const {useRadio} = await import("/src/composables/useRadio.ts")
	const {loadAudio, loadLibrary} = await import("/src/services/radio/library.ts")
	const {isTtsReady} = await import("/src/services/tts/index.ts")
	const cfg = {ttsEnabled: false, ttsProvider: "fish", ttsApiKey: "fixture", apiKey: "fixture", model: "fixture", baseUrl: "fixture"}
	const station = () => useRadio(() => cfg, () => false)
	const {bindFloatRadio} = await import("/src/composables/useRadioPlayer.ts")
	const simulated = station()
	const tickets = []
	let pauses = 0
	const fake = {
		get state() { return simulated.state.value },
		set state(value) { simulated.state.value = value },
		pause() { pauses++; simulated.pause() },
	}
	const prevControl = window.NoriRadioControl
	window.NoriRadioControl = {playing:ticket => tickets.push(ticket)}
	const releaseControl = bindFloatRadio(fake, () => true)
	fake.state = "buffering"
	const noControl = !tickets.length
	fake.state = "playing"
	fake.state = "paused"
	fake.state = "playing"
	window.__noriPauseRadio(tickets[0])
	const staleIgnored = !pauses && fake.state === "playing"
	window.__noriPauseRadio(tickets.at(-1))
	const radioButton = noControl && staleIgnored && pauses === 1 && tickets.at(-1) === 0
	releaseControl()
	if (prevControl) window.NoriRadioControl = prevControl
	else delete window.NoriRadioControl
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
	const comments = await checkComment()
	window.confirm = () => true
	await reopened.remove(resumed)
	const deleted = !reopened.library.value.length && !(await loadAudio(episode.id, 0))
	const scriptOnly = station()
	scriptOnly.title.value = "只保存一份节目稿"
	scriptOnly.minutes.value = 3
	let drafts = 0
	bridge.chatRequest = requestId => queueMicrotask(() => window.__noriChatRes(JSON.stringify({
		requestId, ok: true, content: ++drafts === 1 ? "雨声" : "窗外下起了雨。",
	})))
	await scriptOnly.produce(undefined, undefined, undefined, true)
	const verifyScript = station()
	await verifyScript.load()
	const written = verifyScript.library.value.find(row => row.id === scriptOnly.selected.value?.id)
	const silent = isTtsReady(cfg) && synth === 4 && drafts === 4 &&
		written?.chapters.length === 3 && written.chapters.every(row => row.text && !row.seconds)
	if (written) await verifyScript.remove(written)
	const interrupted = station()
	interrupted.title.value = "中断后继续写稿"
	interrupted.minutes.value = 3
	const steps = []
	bridge.chatRequest = (requestId, _base, _key, _model, payload) => {
		const {本章: chapter} = JSON.parse(JSON.parse(payload).at(-1).content)
		steps.push(chapter ?? "大纲")
		if (steps.length === 3) return queueMicrotask(() => interrupted.cancel())
		const content = chapter ? "本章内容：" + chapter : "新雨\n云开\n日落"
		queueMicrotask(() => window.__noriChatRes(JSON.stringify({requestId, ok: true, content})))
	}
	await interrupted.produce(undefined, undefined, undefined, true)
	const nextVisit = station()
	await nextVisit.load()
	const unfinished = nextVisit.library.value.find(row => row.id === interrupted.selected.value?.id)
	const keptDraft = unfinished?.chapters.filter(row => row.text).length === 1 && interrupted.message.value.includes("已取消")
	if (unfinished) await nextVisit.produce(unfinished)
	const finishedDraft = (await loadLibrary()).find(row => row.id === unfinished?.id)
	const continued = keptDraft && steps.join("/") === "大纲/新雨/云开/云开/日落" && synth === 4 &&
		finishedDraft?.chapters.every(row => row.text === "本章内容：" + row.title && !row.seconds)
	if (unfinished) await nextVisit.remove(unfinished)
	const pilot = station()
	pilot.title.value = "首章再继续"
	pilot.minutes.value = 8
	const tape = pilot.tape
	const {evergreenTopics} = await import("/src/services/radio/feed.ts")
	tape.select(evergreenTopics[0])
	tape.select(evergreenTopics[1])
	tape.move(0, 1)
	tape.title = "周末雨声"
	tape.draft.note = "不透露小明"
	tape.draft.redact = "小明"
	tape.save("深夜电台", 8)
	const stored = station().tape
	stored.inspect()
	window.confirm = () => false
	const deferred = !!stored.stored && !stored.restore() && !stored.draft.segments.length
	window.confirm = () => true
	const proposal = stored.restore()
	const restoredSelection = deferred && proposal?.minutes === 8 && proposal.format === "深夜电台" &&
		stored.title === "周末雨声" && stored.draft.segments[0]?.topic.title === evergreenTopics[1].title &&
		stored.draft.note === "不透露小明" && stored.draft.redact === "小明"
	const tags = []
	bridge.labelVoiceTask = task => tags.push(task)
	let writtenCalls = 0, voiceCalls = 0
	bridge.chatRequest = requestId => queueMicrotask(() => window.__noriChatRes(JSON.stringify({
		requestId, ok: true, content: ++writtenCalls === 1 ? "开场\n中段\n换个视角\n结束" : "这是第" + writtenCalls + "次写稿。",
	})))
	bridge.ttsStream = () => queueMicrotask(() => {
		voiceCalls++
		window.__noriTtsChunk(audio)
		window.__noriTtsDone('{"ok":true}')
	})
	let commentaryCalls = 0
	const writingBridge = bridge.chatRequest
	bridge.chatRequest = requestId => {
		commentaryCalls++
		queueMicrotask(() => window.__noriChatRes(JSON.stringify({requestId, ok:true, content:"一条短评。"})))
	}
	await pilot.comment.ask(evergreenTopics[1])
	pilot.comment.clear()
	bridge.chatRequest = writingBridge
	await pilot.produce(undefined, undefined, undefined, false, true, stored.draft)
	const trial = pilot.selected.value
	const firstOnly = writtenCalls === 2 && voiceCalls === 1 && trial?.chapters[0].seconds === 1 &&
		trial.chapters.slice(1).every(row => !row.text && !row.seconds)
	const again = station()
	await again.load()
	const trialReload = again.library.value.find(row => row.id === trial?.id)
	if (trialReload) await again.produce(trialReload, undefined, undefined, false)
	const completedTrial = firstOnly && writtenCalls === 5 && voiceCalls === 4 &&
		trialReload?.chapters[0].text === trial.chapters[0].text && trialReload?.chapters.every(row => row.seconds === 1) &&
		trialReload?.tape?.segments[0].version === stored.draft.segments[0]?.version
	const groupedVoice = tags.length === 4 && tags.every(tag => tag === trial?.id)
	const {streamCosyTTS} = await import("/src/services/tts/cosyvoice.ts")
	const {cosyConfigOf} = await import("/src/services/tts/index.ts")
	const voice = cosyConfigOf({...cfg, cosyApiKey: "fixture", cosyVoice: "fixture"})
	bridge.cosyTtsStream = () => queueMicrotask(() => window.__noriTtsDone('{"ok":true}'))
	await streamCosyTTS("示例", voice, () => {}, undefined, trial?.id)
	await streamCosyTTS("示例", voice, () => {})
	const cancelled = new AbortController()
	cancelled.abort()
	await streamCosyTTS("示例", voice, () => {}, cancelled.signal, trial?.id)
	const groupedCosy = tags.length === 5 && tags.at(-1) === trial?.id
	if (trialReload) await again.remove(trialReload)
	return {"floating pause is visible only during playback and ignores stale clicks": radioButton, "conversation summarizes without producing an episode":inspired,"radio discovers two topics without implicitly changing interests": discovered, "radio saves a text-only episode": draft,
		"saved selections restore order, names, notes, format and length only after confirmation": restoredSelection,
		"recordings use the same episode task after restart and untagged or cancelled synthesis omits it": groupedVoice && groupedCosy,
		"one commentary and a resumed eight-minute pilot use six text calls and four separate voice calls": commentaryCalls === 1 && commentaryCalls + writtenCalls === 6 && voiceCalls === 4,
		"pilot records exactly one chapter, resumes after restart and reuses both outline and first recording": completedTrial,
		"failed chapter leaves prior audio intact": partial, "retry records only missing chapters without rewriting": completed,
		"new radio instance restores preferences and exact position": persisted, "offline play uses local audio only": offline,
		"deletion removes episode and chapter blobs": deleted,
		"explicit script-only production persists all chapters without invoking a ready voice provider": silent,
		"continuing an interrupted script after reopening writes only missing chapters and stays silent": continued,
		...comments}

	async function checkComment() {
		const {comment} = reopened
		const published = "2026-12-23T12:00:00Z"
		const topic = {id: "1266857", channel: "v2ex", title: "今年你换手机了吗？", source: "V2EX",
			category: "问与答", url: "https://www.v2ex.com/t/1266857", summary: "未选择的原帖内容", published}
		const picks = [
			{id: "18414461", topicId: topic.id, text: "旧手机续航不够，我换新机了。", published},
			{id: "18414725", topicId: topic.id, text: "刚换过电池，打算再用三年。", published},
		]
		const line = "同样是续航不足，换了电池之后，旧手机又顺眼了吗？"
		const before = JSON.stringify(await loadLibrary())
		const {id, position, lastHeard} = resumed
		const previousChat = bridge.chatRequest, previousVoice = bridge.ttsStream
		const play = HTMLMediaElement.prototype.play
		const messages = [], spoken = []
		let plays = 0, holdVoice = false, holdText = false, releaseVoice, releaseText
		const waitFor = async ready => {
			for (let attempt = 0; attempt < 100 && !ready(); attempt++) await new Promise(resolve => setTimeout(resolve, 10))
			if (!ready()) throw Error("Expected a pending radio request")
		}
		try {
			HTMLMediaElement.prototype.play = function() {
				if (this.src.startsWith("blob:")) plays++
				return play.call(this)
			}
			bridge.chatRequest = (requestId, _base, _key, _model, payload) => {
				messages.push(JSON.parse(payload))
				const receive = window.__noriChatRes
				const send = () => receive(JSON.stringify({requestId, ok: true, content: line}))
				if (holdText) releaseText = send
				else queueMicrotask(send)
			}
			bridge.ttsStream = (...args) => {
				spoken.push(args.at(-1))
				const chunk = window.__noriTtsChunk, done = window.__noriTtsDone
				const send = () => { chunk(audio); done('{"ok":true}') }
				if (holdVoice) releaseVoice = send
				else queueMicrotask(send)
			}
			await comment.ask(topic, [picks[0], {...picks[1], topicId: "42"}])
			const rejected = messages.length === 0 && !!comment.error
			await comment.ask(topic, picks)
			const prompt = messages[0]
			const material = JSON.parse(prompt.at(-1).content)
			const isolated = rejected && messages.length === 1 && prompt.map(message => message.role).join() === "system,user" &&
				Object.keys(material).sort().join() === ["来源", "题目", "选段"].sort().join() && material.来源 === "V2EX" &&
				material.题目 === topic.title && JSON.stringify(material.选段) === JSON.stringify(picks.map(row => row.text)) &&
				![topic.summary, topic.url, resumed.title, summary, "Shared floating history"].some(text => JSON.stringify(prompt).includes(text))
			const manual = comment.text === line && !spoken.length && !plays && !reopened.active.value
			await comment.listen()
			const preview = comment.listening && reopened.previewing.value && spoken.length === 1 && spoken[0] === line && plays === 1
			comment.stop()
			await comment.listen()
			comment.clear()
			await comment.ask(topic, picks)
			await comment.listen()
			const replay = preview && plays === 3 && spoken.length === 1 && messages.length === 1 && comment.listening
			comment.clear()

			comment.style = "认真"
			await comment.ask(topic, picks)
			holdVoice = true
			const lateVoice = comment.listen()
			await waitFor(() => releaseVoice)
			comment.clear()
			releaseVoice()
			await lateVoice
			const stoppedVoice = !comment.text && plays === 3 && !comment.playing && !reopened.active.value
			comment.style = "一句话"
			holdText = true
			const lateText = comment.ask(topic, picks)
			await waitFor(() => releaseText)
			comment.stop()
			releaseText()
			await lateText
			const stopped = stoppedVoice && !comment.text && !comment.writing && plays === 3 && spoken.length === 2
			holdVoice = holdText = false
			const beforeSwitch = plays
			const switchTo = async index => {
				comment.clear()
				const item = {...topic, title:topic.title + index}
				await comment.ask(item,picks)
				if (comment.text) await comment.listen()
			}
			await Promise.all([switchTo(1), switchTo(2), switchTo(3)])
			const latestOnly = plays === beforeSwitch + 1 && comment.listening
			comment.clear()
			const unchanged = reopened.selected.value?.id === id && resumed.position === position && resumed.lastHeard === lastHeard &&
				before === JSON.stringify(await loadLibrary()) && !JSON.stringify(window.__files).includes(line)
			return {
				"short commentary rejects cross-thread replies and sends only the title, source and selected excerpts": isolated,
				"asking for a comment does not automatically synthesize or play speech": manual,
				"the shared player previews only the comment and reuses audio for replay": replay,
				"leaving a preview and cancelling a new comment discard late voice and text results": stopped,
				"rapid changes discard earlier requests and only the final commentary plays": latestOnly,
				"temporary commentary leaves the selected episode, progress, archive and shared files untouched": unchanged,
			}
		} finally {
			comment.clear()
			HTMLMediaElement.prototype.play = play
			bridge.chatRequest = previousChat
			bridge.ttsStream = previousVoice
		}
	}
}
