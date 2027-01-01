// Evaluated in the existing App resume page, with no extra browser or external API.
export async function checkRadioDiscussion(js, check) {
	const results = await js("(" + exercise.toString() + ")()")
	for (const [label, passed] of Object.entries(results)) check(label, passed)
}

async function exercise() {
	const results = {}
	const expect = (label, passed) => {
		if (!passed) throw Error(label)
		results[label] = true
	}
	const find = selector => document.querySelector(selector)
	const all = selector => [...document.querySelectorAll(selector)]
	const tick = () => new Promise(resolve => setTimeout(resolve, 0))
	const until = async (test, label) => {
		const end = Date.now() + 2000
		while (!test()) {
			if (Date.now() > end) throw Error("Radio fixture timeout: " + label)
			await new Promise(resolve => setTimeout(resolve, 20))
		}
	}
	const click = async (selector, label) => {
		const button = label ? all(selector).find(el => el.textContent.trim() === label) : find(selector)
		if (!button || button.disabled) throw Error("Radio button unavailable: " + (label || selector))
		button.click()
		await tick()
	}
	const filter = async text => {
		const input = find(".newsroom input")
		input.value = text
		input.dispatchEvent(new Event("input", {bubbles: true}))
		await tick()
	}
	const back = async () => {
		if (!window.__noriRadioBack?.()) throw Error("Radio did not handle Android back")
		await tick()
	}
	const lane = async name => {
		if (name !== "追帖") return click(".newsroom .channels button", name)
		await click(".newsroom .sources summary")
		await click(".newsroom .sources button", "查看追帖")
	}
	const open = async () => {
		await click(".side-rail-handle")
		await click(".side-action", "电台")
		expect("radio landing shows local choices without starting production", find(".listen-first .paths") && !find(".newsroom") && !modelCalls.length)
		await click(".listen-first .more")
		await until(() => find(".newsroom .sync")?.disabled === false, "catalogues settled")
	}
	const published = "2026-12-23T13:00:00Z"
	const sample = {
		id: "1266857", title: "今年你换手机了吗？", source: "V2EX", category: "问与答",
		url: "https://www.v2ex.com/t/1266857", published, summary: "换机还是换电池", replyCount: 3,
	}
	const reply = (id, text) => ({id, topicId: sample.id, text, published})
	const a = reply("18414461", "续航不够换了手机")
	const b = reply("18414725", "换电池再用三年")
	const c = reply("18414726", "一条稍后消失的回复")
	const d = reply("18414727", "刚换过电池的体验")
	const batch = [a, b, c]
	const threadCard = '.newsroom [data-key="v2ex:1266857"]'
	const articleCard = '.newsroom [data-key="sspai:601"]'
	const feed = {
		v2ex: Array.from({length: 9}, (_, i) => {
			if (i === 3) return sample
			const id = String(2100000 + i)
			return {...sample, id, title: "换机故事 " + i, url: "https://www.v2ex.com/t/" + id}
		}),
		sspai: [{id: "601", title: "一台旧电脑", source: "少数派", category: "生活", published,
			url: "https://sspai.com/post/601", summary: "我的修理经历"}],
		godot: [{id: "701", title: "Godot 测试发布", source: "Godot 官方公告", category: "游戏", published,
			url: "https://github.com/godotengine/godot/releases/tag/4.5", summary: "更新测试"}],
		music: [{id: "801", title: "海边日落", source: "音乐播客", category: "音乐与声音", published,
			url: "https://podcasts.apple.com/cn/podcast/id1?i=801", summary: "一次海边录音"}],
		topic: [sample],
		replies: batch,
	}
	const sent = [], cancelled = [], delayed = [], external = [], modelCalls = []
	const priorChat = window.NoriChat
	const priorFeed = window.NoriFeed
	const chatSize = window.__noriDiagChat().msgCount
	const storage = () => Object.keys(localStorage).filter(key => key.startsWith("radio."))
	const before = new Map(storage().map(key => [key, localStorage.getItem(key)]))
	window.NoriChat = {...priorChat, openExternal: url => external.push(url)}
	for (const name of ["chat", "chatRequest", "chatStream", "chatRequestWithMemory", "ttsStream", "cosyTtsStream"]) {
		window.NoriChat[name] = () => modelCalls.push(name)
	}
	window.NoriFeed = {
		request(requestId, op, arg) {
			sent.push({requestId, op, arg})
			const receive = window.__noriFeedResult
			const send = data => receive(JSON.stringify({requestId, ...data}))
			if (op === "tech") return send({ok: false, code: "limited", retryAfter: 3600})
			if (op === "search") {
				const result = () => send({ok: true, items: [{...feed.music[0], title: "检索结果 " + arg}]})
				if (arg.startsWith("延迟")) delayed.push(result)
				else result()
				return
			}
			if (op === "music" && sent.filter(call => call.op === op).length > 1) return send({ok: false, code: "offline"})
			if (op === "topic" || op === "replies") {
				if (arg !== sample.id) return send({ok: false, code: "invalid"})
			}
			send({ok: true, items: feed[op]})
		},
		cancel: requestId => cancelled.push(requestId),
	}
	try {
		await open()
		expect("opening the feed only requests the five registered lists",
			find(".radio-nav .browse[aria-current]") && !find(".idea-chat") &&
			sent.map(item => item.op).sort().join() === "godot,music,sspai,tech,v2ex" && sent.every(call => call.arg === ""))
		await click(".newsroom .sources summary")
		const state = channel => find('.source-state[data-channel="' + channel + '"]')
		expect("one rate-limited catalogue leaves Godot and RSS available with independent status",
			state("tech").textContent.includes("限流") && state("tech").querySelector("button").disabled &&
			state("godot").textContent.includes("最近取材") && find(".feed-list").textContent.includes("Godot 测试发布") &&
			find(articleCard).textContent.includes("据导语") && find(articleCard + " time").dateTime === published)
		await click('.source-state[data-channel="music"] button')
		expect("offline refresh keeps that source's last successful material",
			state("music").textContent.includes("保留缓存") && find(".feed-list").textContent.includes("海边日落"))
		await back()
		expect("Android back closes source details before leaving Browse", !find(".newsroom .sources").open)
		await click(articleCard + " .card-more summary")
		await click(articleCard + " [data-external]")
		await click(threadCard + " .card-more summary")
		await click(threadCard + " .follow")
		await lane("关注")
		expect("following filters by the chosen category without duplicating saved topics",
			all(".feed-card").length === feed.v2ex.length && find(threadCard + " .follow[aria-pressed=true]") && !find(articleCard))
		await click(threadCard + " .card-more summary")
		await click(threadCard + " .follow")
		await lane("推荐")
		await click(articleCard + " .make")
		expect("opening an RSS link uses the external browser and production waits for a choice",
			external[0] === feed.sspai[0].url && find(".confirm-view .source-note").textContent.includes("少数派") &&
			find(".confirm-actions").textContent.includes("只写稿") && !modelCalls.length)
		await back()
		const beforeSearch = sent.length
		await filter("延迟旧词")
		expect("typing a local filter does not send the text to a provider", sent.length === beforeSearch)
		find(".newsroom form").requestSubmit()
		await tick()
		expect("submitting the local filter from the keyboard keeps the query on-device",
			sent.length === beforeSearch && find(".newsroom form button").type === "button")
		await click(".newsroom form button", "联网搜播客")
		const old = sent.at(-1)
		await filter("新词")
		await click(".newsroom form button", "联网搜播客")
		delayed.shift()()
		await tick()
		expect("editing cancels the old search and its late response cannot replace new results",
			old.op === "search" && old.arg === "延迟旧词" && cancelled.includes(old.requestId) &&
			find(".feed-list h3").textContent.includes("检索结果 新词") && !find(".feed-list").textContent.includes("旧词"))
		await back()
		await filter("延迟手动取消")
		await click(".newsroom form button", "联网搜播客")
		await click(".newsroom form button", "取消检索")
		delayed.shift()()
		await tick()
		expect("manual cancellation does not show late search results", cancelled.includes(sent.at(-1).requestId) && !find(".feed-card"))

		await filter("换机")
		// Wait for the entrance animation before taking the scroll reference.
		const page = find(".radio-page")
		await Promise.all(page.getAnimations({subtree: true}).filter(a => a.animationName?.startsWith("radio-enter")).map(a => a.finished))
		const top = () => find(threadCard).getBoundingClientRect().top
		page.scrollTop += top() - 25
		await tick()
		const beforeDetail = top()
		await click(threadCard + " .read")
		await until(() => all(".thread .reply").length === 3, "initial reply list")
		expect("details fetch only the selected V2EX topic and its replies",
			find(".thread h2").textContent.includes(sample.title) &&
			sent.filter(call => call.op === "topic" || call.op === "replies").length === 2)
		await click(".thread [data-external]")
		await click(".thread .save")
		await click(".thread .track")
		expect("tracking creates a baseline without marking earlier replies as new",
			find(".thread .changes").textContent.includes("0 条新回复"))
		await click('.reply[data-id="' + a.id + '"] .pick')
		await click('.reply[data-id="' + b.id + '"] .pick')
		await click(".thread .compare")
		const text = find(".comparison").textContent
		expect("two selected replies can be compared against the original discussion",
			external.at(-1) === sample.url && text.includes(a.text) && text.includes(b.text) && !text.includes(c.text))
		await click(".opinion .ask")
		expect("a missing model key leaves the comparison readable and does not send a request",
			find(".opinion [role=alert]")?.textContent.includes("API Key") && !modelCalls.length && find(".comparison").textContent.includes(a.text))
		await back()
		expect("Android back exits comparison while keeping the discussion", !find(".comparison") && find(".thread"))
		await back()
		expect("returning to Browse retains the local filter and the previous card offset",
			find(".newsroom input").value === "换机" && beforeDetail < 100 && Math.abs(top() - beforeDetail) < 4)
		await lane("追帖")
		await click(".radio-page .close-btn")
		expect("returning from the feed opens the landing page", find(".listen-first"))
		await click(".radio-page .close-btn")
		expect("closing the radio releases its back handler", !find(".radio-page") && !window.__noriRadioBack)
		await open()
		expect("reopening restores tracked discussions", find(".channels [aria-pressed=true]").textContent.trim() === "追帖" && find(threadCard))
		feed.replies = [{...b, text: "换电池再用两年"}, a, d, d]
		await click(threadCard + " .read")
		await until(() => find('.thread .reply[data-id="' + d.id + '"]'), "updated reply list")
		const changes = find(".thread .changes").textContent
		expect("reordering, editing, deleting and duplicating a reply yields only one new ID",
			changes.includes("1 条新回复") && changes.includes("1 条已修改") && changes.includes("1 条已不可见") &&
			find(".thread").textContent.includes("换电池再用两年") && !find(".thread").textContent.includes(c.text) &&
			all(".thread .reply").length === 3)
		await click(".thread .only-new")
		// Remain on the new reply for longer than the reading dwell interval.
		await new Promise(resolve => setTimeout(resolve, 550))
		expect("new-only view keeps the entry snapshot while marking visible replies read",
			all(".thread .reply").length === 1 && find(".thread .reply").dataset.id === d.id)
		await click(".thread .thread-back")
		await click(threadCard + " .read")
		await until(() => all(".thread .reply").length === 3, "reopened reply list")
		expect("a previously displayed new reply is no longer unread on the next visit",
			find(".thread .changes").textContent.includes("0 条新回复") && !find(".thread .only-new"))
		await back()
		feed.replies = Array.from({length: 28}, (_, i) => reply(String(19000000 + i), "长讨论里的回复 " + i))
		feed.topic = [{...sample, replyCount: feed.replies.length}]
		await click(threadCard + " .read")
		await until(() => all(".thread .reply").length === 28, "long thread")
		const replyTop = () => find('.thread .reply[data-id="19000010"]').getBoundingClientRect().top
		const area = find(".radio-page")
		area.scrollTop += replyTop() - 64
		await new Promise(resolve => setTimeout(resolve, 450))
		const readPosition = replyTop()
		await back()
		await click(threadCard + " .read")
		await until(() => all(".thread .reply").length === 28, "resume long thread")
		expect("opening a tracked discussion resumes the previously visible reply with its offset",
			area.scrollTop > 500 && Math.abs(replyTop() - readPosition) < 4)
		await back()
		await lane("收藏")
		expect("bookmarks show the discussion even in a separate lane", find(threadCard + " .save[aria-pressed=true]"))
		await click(threadCard + " .save")
		await lane("追帖")
		expect("removing the bookmark preserves the tracked discussion", find(threadCard + " .save[aria-pressed=false]"))
		await lane("推荐")
		feed.article = Array.from({length: 75}, (_, i) => "站内阅读的第 " + i + " 段。")
		await click(articleCard + " .article-link")
		await until(() => all(".reader .copy p").length === 75, "extract paragraphs")
		await click(".reader button","A＋")
		area.scrollTop = Math.floor((area.scrollHeight - area.clientHeight) * 0.55)
		area.dispatchEvent(new Event("scroll"))
		await back()
		await click(articleCard + " .article-link")
		await until(() => find(".reader .copy")?.style.fontSize === "20px" && area.scrollTop > 100, "restore article")
		expect("reader restores font and position on reopening", Math.abs(area.scrollTop / (area.scrollHeight - area.clientHeight) - .55) < .03)
		await back()
		feed.article = []
		await click(articleCard + " .article-link")
		expect("unavailable article falls back to local intro", find(".reader").textContent.includes(feed.sspai[0].summary) && find(".reader [data-external]"))
		await back()
		feed.subscription = [{...feed.sspai[0], source:"测试周刊", published:new Date(Date.now()-10000).toISOString(),
			url:"https://news.example.org/1", title:"今日的测试选材"}]
		feed.shows = [{name:"整档测试", artist:"听众", id:"111"}]
		feed.episodes = [{...feed.music[0], source:"整档测试", id:"900", url:"https://podcasts.apple.com/cn/podcast/id111?i=900"}]
		await click(".subscriptions summary")
		const inputSub = async text => {
			const field = find(".subscriptions input")
			field.value = text
			field.dispatchEvent(new Event("input", {bubbles:true}))
			await tick()
		}
		await inputSub("rsshub://source/rss")
		const instance = find('.subscriptions input[aria-label="RSSHub 实例"]')
		instance.value = "https://news.example.org"
		instance.dispatchEvent(new Event("input", {bubbles:true}))
		await tick()
		await click(".subscriptions form button")
		expect("RSS preview reads the channel name without persisting", find(".subscriptions .preview").textContent.includes("测试周刊") && !localStorage.getItem("radio.subscriptions.v1"))
		expect("RSSHub route uses the selected HTTPS instance", sent.at(-1).arg === "https://news.example.org/source/rss")
		await click(".subscriptions .preview button")
		await click(".subscriptions button","播客整档")
		await inputSub("测试")
		await click(".subscriptions form button")
		await click(".subscriptions .scroll > button")
		await click(".subscriptions .preview button")
		expect("RSS and show subscriptions are saved separately", JSON.parse(localStorage.getItem("radio.subscriptions.v1")).length === 2)
		await back()
		await click(".daily summary")
		await click(".daily button")
		expect("daily radio enters confirmation without invoking models", find(".confirm-view").textContent.includes("今日的测试选材") && !modelCalls.length)
		await back()
		await click(".subscriptions summary")
		await click(".subscriptions .manage summary")
		const change = async (selector, value) => {
			const field = find(".subscriptions .manage[open] " + selector)
			field.value = value
			field.dispatchEvent(new Event("change", {bubbles:true}))
			await tick()
		}
		await change("input", "科技")
		await change("select", "60")
		await click(".subscriptions .manage[open] button", "暂停更新")
		await click(".subscriptions .manage[open] button", "下移")
		const managed = JSON.parse(localStorage.getItem("radio.subscriptions.v1"))[1]
		expect("subscription management stores order, group, interval and pause", managed.paused && managed.group === "科技" && managed.minutes === 60)
		let xml = ""
		const priorTransfer = window.NoriTransfer
		try {
			window.NoriTransfer = {
				append(offset, part) { xml += part; return true },
				chooseOpml(id, save) {
					window.__noriTransferDone({id, error:"", length:save ? 0 : xml.length})
					return true
				},
				chunk(offset) { return xml.slice(offset) },
				clear() {},
			}
			await click(".subscriptions button","OPML")
			await click(".subscriptions button","导出 OPML")
			expect("OPML contains public addresses and show identity", xml.includes('noriShow="111"') && xml.includes("https://news.example.org/source/rss") && xml.includes('category="科技"'))
			await click(".subscriptions button","取消订阅")
			await click(".subscriptions button","取消订阅")
			await click(".subscriptions button","导入 OPML")
			expect("OPML import waits for approval", find(".subscriptions .preview").textContent.includes("可添加 2 个") &&
				!JSON.parse(localStorage.getItem("radio.subscriptions.v1")).length)
			await click(".subscriptions .preview button")
			const restored = JSON.parse(localStorage.getItem("radio.subscriptions.v1"))
			expect("OPML restores subscriptions and schedule", restored.length === 2 && restored[1].paused && restored[1].minutes === 60)
		} finally {
			if (priorTransfer) window.NoriTransfer = priorTransfer
			else delete window.NoriTransfer
		}
		await click(".subscriptions button","取消订阅")
		await click(".subscriptions button","取消订阅")
		await back()
		await back()
		await back()
		expect("reading and comparing use no model, speech provider or chat history",
			!modelCalls.length && window.__noriDiagChat().msgCount === chatSize && !find(".radio-page") &&
			!storage().some(key => localStorage.getItem(key).includes(a.text)))
		return results
	} finally {
		window.NoriChat = priorChat
		if (priorFeed) window.NoriFeed = priorFeed
		else delete window.NoriFeed
		for (const key of storage()) if (!before.has(key)) localStorage.removeItem(key)
		for (const [key, value] of before) localStorage.setItem(key, value)
	}
}
