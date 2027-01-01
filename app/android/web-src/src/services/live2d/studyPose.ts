// 两款模型的图鉴在画面左下。姿态在呼吸之后、物理之前写入，眨眼仍由 blink.ts 叠加。
const ease = (ms: number, from: number, to: number) => {
	const t = Math.max(0, Math.min(1, (ms - from) / (to - from)))
	return t * t * (3 - 2 * t)
}

const beat = (time: number, start: number, peak: number, hold: number, end: number) =>
	ease(time, start, peak) * (1 - ease(time, hold, end))

export function createStudyPose(random = Math.random, classic = false) {
	let elapsed = 0
	let line = 0
	let row = 0
	const lineDuration = () => 2200 + random() * 1500
	let duration = lineDuration()
	const nextWindow = () => elapsed + 48000 + random() * 70000
	let glanceAt = nextWindow()
	let tappedAt = -Infinity
	let last: number | undefined

	function tap() {
		if (elapsed - tappedAt < 3100) return
		tappedAt = elapsed
		if (glanceAt > elapsed && glanceAt - elapsed < 3100) glanceAt = nextWindow()
	}
	function frame(now: number) {
		// 只推进实际绘制的时间。锁屏、切后台或掉帧后不追赶动画。
		const dt = last === undefined ? 0 : Math.max(0, Math.min(now - last, 100))
		last = now
		elapsed += dt
		const reply = elapsed - tappedAt
		const glance = elapsed - glanceAt
		// 转向用户后取消未完成的远眺，回应结束直接回到书页。
		if (glance > 5300 || (glance >= 0 && reply >= 900 && reply < 1800)) glanceAt = nextWindow()
		if (reply >= 3100 && (glance < 0 || glance >= 5300)) {
			line += dt
			if (line >= duration) {
				line = 0
				row = (row + 1) % 5
				duration = lineDuration()
			}
		}
		const progress = line / duration
		const scan = ease(progress, 0, .76) * (1 - ease(progress, .9, 1))
		const breath = Math.sin(elapsed / 820)
		const eyes = beat(reply, 0, 240, 1820, 2290)
		const head = beat(reply, 150, 890, 1970, 3060)
		const smile = beat(reply, 490, 1110, 1660, 2460)
		// 手动回应优先。即使抬头途中被轻点也从当前姿态平滑转向。
		const away = beat(glance, 0, 420, 3450, 4110) * (1 - eyes)
		const turn = beat(glance, 230, 1530, 3650, 5230) * (1 - head)
		const eyeX = -.82 + .52 * scan
		const eyeY = -.78 - row * .035
		const pitch = -28 + breath - .2 * row
		return {
			ParamAngleX: -28 * (1 - head) + 5 * turn,
			ParamAngleY: pitch * (1 - head) + 37 * turn,
			ParamAngleZ: -13 + 20 * head + 10 * turn + .8 * breath,
			...(classic ? {ParamEyeLSmile: smile * .7, ParamEyeRSmile: smile * .7} : {ParamLegPose: .11, ParamEyeSmile: smile * .7}),
			ParamBodyAngleX: -9 + 5 * head,
			ParamBodyAngleY: -8 + .8 * breath + 4 * (head + turn),
			ParamBodyAngleZ: 3 - 2 * head,
			ParamEyeBallX: eyeX * (1 - eyes - away) - .87 * away,
			ParamEyeBallY: eyeY * (1 - eyes - away) + .46 * away,
			ParamEyeLOpen: .78 + .22 * (head + turn) - .18 * smile,
			ParamEyeROpen: .78 + .22 * (head + turn) - .18 * smile,
			ParamMouthForm: .12 + smile * .86,
		}
	}
	return {tap, frame}
}
