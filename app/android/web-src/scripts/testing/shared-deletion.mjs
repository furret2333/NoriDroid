import assert from "node:assert/strict"

// Two mounted pages, independent JS callbacks, and the same synthetic file store.
// Manually advance the simulated native connection so deletion races are reproducible.
export async function verifySharedDeletion(cdp, sessionId, until, check, webPort) {
	const {targetId} = await cdp("Target.createTarget", {url: "about:blank"})
	const {sessionId: bubbleId} = await cdp("Target.attachToTarget", {targetId, flatten: true})
	const evaluate = (id, fn, ...args) => cdp("Runtime.evaluate", {
		expression: "(" + fn.toString() + ")(..." + JSON.stringify(args) + ")", returnByValue: true, awaitPromise: true,
	}, id).then(({result, exceptionDetails}) => {
		if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
		return result.value
	})
	const main = (fn, ...args) => evaluate(sessionId, fn, ...args)
	const bubble = (fn, ...args) => evaluate(bubbleId, fn, ...args)
	try {
		await cdp("Runtime.enable", {}, bubbleId)
		await cdp("Page.enable", {}, bubbleId)
		const mount = async (id, path, selector) => {
			await cdp("Page.navigate", {url: "http://127.0.0.1:" + webPort + path + "?shared-proof"}, id)
			await until(() => evaluate(id, s => location.search === "?shared-proof" && !!document.querySelector(s), selector), path + " shared fixture")
		}
		await mount(sessionId, "/", ".chat-input textarea")
		await main(async () => {
			const memory = await import("/src/services/memory/index.ts")
			const chat = await import("/src/services/chat/index.ts")
			const lines = ["我住杭州，也喜欢爵士乐。", "我叫许澄。", "我喜欢黄桃。"]
			for (const line of lines) {
				const user = chat.createChatMessage("user", line)
				if (!chat.acceptChatMessage(user) || !memory.addMemoriesFromText(line, user)) throw new Error("seed failed")
			}
			if (!await memory.flushMemoryPersist() || !memory.backupMemoryNow()) throw new Error("backup failed")
			window.removeSharedFact = async keyword => {
				const hit = memory.listAll().memories.find(x => x.content.includes(keyword))
				return !!hit && memory.deleteMemory(hit.id) && await memory.flushMemoryPersist()
			}
		})
		await mount(bubbleId, "/bubble.html", ".bubble-input")
		await bubble(async () => {
			const chat = await import("/src/services/chat/index.ts")
			const memory = await import("/src/services/memory/index.ts")
			const context = await import("/src/services/memory/context.ts")
			const native = window.NoriChat
			const args = ["https://example.invalid", "fixture", "fixture"]
			window.waiting = []
			window.sentPayloads = []
			window.respondShared = (id, content, ok = true) => window.__noriChatRes(JSON.stringify({requestId: id, ok, content}))
			native.chatRequest = id => { window.releaseQueue = () => window.respondShared(id, "done") }
			native.chatRequestWithMemory = (id, url, key, model, json, thinking, token) => {
				window.waiting.push({id, json, token})
			}
			window.connectShared = () => {
				const {id, json, token} = window.waiting.shift()
				if (token !== native.memoryDispatchToken()) {
					window.respondShared(id, "", false)
					return false
				}
				window.__noriChatAccepted?.(id)
				window.sentPayloads.push(json)
				window.completeShared = content => window.respondShared(id, content)
				return true
			}
			window.askShared = query => {
				const payload = [...chat.loadChat(false), chat.createChatMessage("user", query)]
				const selected = memory.selectRecall(query)
				window.sharedResult = chat.sendChat(...args, payload, false, context.memoryChatOptions(selected, payload, false))
				return memory.materializeRecall(selected).text
			}
			window.hold = chat.sendChat(...args, [chat.createChatMessage("user", "占用非流式队列")])
			window.startExtraction = () => {
				const source = chat.loadChat(false).find(x => x.content === "我喜欢黄桃。")
				window.extraction = memory.extractMemoriesSmart(source.content, async prompt => {
					const reply = await chat.sendChat(...args, [chat.createChatMessage("system", prompt)], false,
						{memoryDispatchToken: () => native.memoryDispatchToken()})
					return reply.content || ""
				}, [], source)
			}
		})
		const pending = () => until(() => bubble(() => window.waiting.length === 1), "Bubble request at bridge")
		const remove = async word => assert.equal(await main(key => window.removeSharedFact(key), word), true)
		await until(() => bubble(() => !!window.releaseQueue), "Bubble queue occupied")
		const selected = await bubble(() => window.askShared("我住哪里？"))
		assert.match(selected, /杭州/)
		await remove("杭州")
		await bubble(() => window.releaseQueue())
		await pending()
		assert.equal(await bubble(() => window.connectShared()), true)
		const queued = await bubble(() => window.sentPayloads.at(-1))
		check("live Bubble rechecks queued history and keeps the independent preference after main deletes the home",
			!queued.includes("杭州") && queued.includes("爵士乐"))
		assert.ok(await bubble(async () => { window.completeShared("收到"); return (await window.sharedResult).ok }))
		await bubble(() => window.askShared("我叫什么名字？"))
		await pending()
		assert.ok(await bubble(() => window.waiting[0].json.includes("许澄")))
		await remove("许澄")
		check("a main deletion after Web dispatch invalidates the simulated Bubble connection snapshot",
			await bubble(async () => !window.connectShared() && !(await window.sharedResult).ok && window.sentPayloads.length === 1))
		await bubble(() => window.startExtraction())
		await pending()
		assert.equal(await bubble(() => window.connectShared()), true)
		assert.ok(await bubble(() => window.sentPayloads.at(-1).includes("黄桃")))
		await remove("黄桃")
		const restored = await main(async () => {
			const memory = await import("/src/services/memory/index.ts")
			return memory.restoreMemoryBackup() && await memory.flushMemoryPersist()
		})
		assert.ok(restored)
		await bubble(async () => {
			window.completeShared(JSON.stringify({facts: [{content: "我喜欢黄桃", type: "preference", importance: .9}]}))
			await window.extraction
			await (await import("/src/services/memory/index.ts")).flushMemoryPersist()
		})
		await bubble(() => window.askShared("你记得哪些爱好？"))
		await pending()
		assert.equal(await bubble(() => window.connectShared()), true)
		const after = await bubble(async () => {
			window.completeShared("收到")
			await window.sharedResult
			return window.sentPayloads.at(-1)
		})
		const active = await main(async () => {
			const memory = await import("/src/services/memory/index.ts")
			memory.reloadMemory()
			return memory.listAll().memories.map(x => x.content)
		})
		check("a late extraction and pre-deletion restore cannot republish removed facts across two live pages",
			!/(杭州|许澄|黄桃)/.test(after + active.join("")) && after.includes("爵士乐") && active.some(x => x.includes("爵士乐")))
	} finally {
		await cdp("Target.closeTarget", {targetId})
	}
}
