let tail: Promise<unknown> = Promise.resolve()
let recording = false
export const recordingChapter = () => recording

// 排到队首、检查取消和参数之后，紧挨着原生合成调用同步标注。逐句朗读、分章制作分别沿用会话和节目的任务号。
export function labelVoiceTask(task?: string) {
	if (!task || !/^[a-zA-Z0-9._-]{1,72}$/.test(task)) return
	const service = (window as unknown as {NoriChat?: {labelVoiceTask?(id: string): void}}).NoriChat
	try { service?.labelVoiceTask?.(task) } catch { /* 旧版或不支持标签的桥仍可合成。 */ }
}

export const withTtsTransport = <Result>(radio: boolean, work: () => Promise<Result>): Promise<Result> => {
	const run = tail.then(async () => {
		recording = radio
		try { return await work() } finally { recording = false }
	})
	tail = run.catch(() => undefined)
	return run
}
