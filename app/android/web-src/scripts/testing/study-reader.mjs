// The renderer is a fixture. Drive the production pose hook only while the App permits drawing.
export async function checkStudyReader({js, tick, check, pause, resume, hidden, media}) {
	const enter = async () => {
		await tick('document.querySelector(".side-rail-handle").click()')
		await tick('document.querySelector(".side-action.study-entry").click()')
		await tick('document.querySelector(".destinations .room").click()')
	}
	const leave = async () => {
		await tick('document.querySelector(".study-room .leave").click()')
		await tick('window.__noriChatBack()')
	}
	const still = () => js('!!document.querySelector(".study-room img.reader")?.offsetWidth && __resumeState.renderPaused && !window.__noriBeforePhysics')
	await enter()
	check("missing model parameters retain the illustration and pause the stage", await still())
	for (const [selector, heading] of [[".clock", "桌钟"], [".ribbon", "给下次留一句"], ["nav button:last-child", "台灯"]]) {
		await tick(`document.querySelector(".study-room ${selector}").click()`)
		check("study controls remain available: " + heading, await js(`document.querySelector("#study-heading").textContent === "${heading}"`))
		await tick("window.__noriStudyBack()")
	}
	await leave()
	await js(`window.__studyCanvas = document.querySelector(".l2d-host canvas")
		window.__stageTransform = __studyCanvas.style.transform
		window.__noriModelCanvas = {w:1,h:1.86111}
		window.__noriHasParam = () => true
		window.__studyParams = {}
		window.__noriSetParam = (id, v) => __studyParams[id] = v
		window.__noriVisibleBounds = () => ({l:.1,t:.03,r:.9,b:.8})
		window.__drawStudy = () => { if (!__resumeState.renderPaused) window.__noriBeforePhysics?.() }`)
	await enter()
	await tick("__drawStudy(); __drawStudy(); __drawStudy()")
	check("modal owns the original canvas at 20 fps", await js('document.querySelector(".seat.visible canvas") === __studyCanvas && __resumeState.fps===20 && __studyParams.ParamAngleY < -25'))
	await tick(`(() => {
		const rect = __studyCanvas.getBoundingClientRect()
		window.__noriHitTest = (x,y) => ({hit:Math.abs(x-__studyCanvas.clientWidth*.42)<2 && Math.abs(y-__studyCanvas.clientHeight*.25)<2})
		document.querySelector(".seat").dispatchEvent(new MouseEvent("click", {
			detail:1, clientX:rect.left+rect.width*.42, clientY:rect.top+rect.height*.25
		}))
		__drawStudy()
	})()`)
	await tick('__drawStudy()')
	check("local tap raises gaze without a chat request", await js('__studyParams.ParamEyeBallY > -.6 && !__requests.length'))
	await pause()
	await hidden(true)
	await resume()
	check("native resume respects a hidden study room", await js('__resumeState.renderPaused'))
	await hidden(false)
	check("visible study room resumes", await js('!__resumeState.renderPaused'))
	await media("reduce")
	check("reduced motion restores the still image mid-session", await still())
	await media("no-preference")
	await tick("__drawStudy(); __drawStudy(); __drawStudy()")
	check("re-enabling motion borrows the same canvas", await js('document.querySelector(".seat.visible canvas") === __studyCanvas'))
	await pause()
	await leave()
	check("leaving while paused restores stage layout and fps without waking it", await js(`
		document.querySelector(".l2d-host canvas") === __studyCanvas && __studyCanvas.style.transform === __stageTransform &&
		!window.__noriBeforePhysics && __resumeState.fps===60 && __resumeState.renderPaused`))
	await resume()
	await enter()
	await tick('__studyCanvas.dispatchEvent(new Event("webglcontextlost",{cancelable:true}))')
	check("context loss returns to the illustration", await still())
	await leave()

	await tick('document.querySelector(".tag").click()')
	await tick('[...document.querySelectorAll(".mc")].find(b => b.querySelector(".mname").textContent === "Nori").click()')
	await js(`window.__studyCanvas = document.querySelector(".l2d-host canvas")
		window.__noriModelCanvas = {w:1,h:1.75111}
		window.__studyParams = {}
		window.__noriHasParam = id => !["ParamLegPose","ParamEyeSmile"].includes(id)
		window.__noriHitTest = () => ({hit:true})`)
	await enter()
	await tick("__drawStudy(); __drawStudy(); __drawStudy()")
	check("classic Nori uses separate eye parameters", await js(`
		!!__studyCanvas && document.querySelector(".seat.classic.visible canvas") === __studyCanvas &&
		__studyParams.ParamEyeLSmile === 0 && __studyParams.ParamEyeRSmile === 0 &&
		!("ParamLegPose" in __studyParams) && !("ParamEyeSmile" in __studyParams)`))
	await tick('document.querySelector(".seat").click()')
	for (let i = 0; i < 7; i++) await tick("__drawStudy()")
	check("classic Nori smiles locally after a tap", await js('__studyParams.ParamEyeLSmile > 0 && __studyParams.ParamEyeRSmile > 0 && !__requests.length'))
	await leave()
	check("classic Nori returns to the stage", await js('document.querySelector(".l2d-host canvas") === __studyCanvas && !window.__noriBeforePhysics'))
}
