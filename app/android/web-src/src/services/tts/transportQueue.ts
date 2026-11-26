let tail: Promise<unknown> = Promise.resolve()
let recording = false
export const recordingChapter = () => recording
export const withTtsTransport = <Result>(radio: boolean, work: () => Promise<Result>): Promise<Result> => {
	const run = tail.then(async () => {
		recording = radio
		try { return await work() } finally { recording = false }
	})
	tail = run.catch(() => undefined)
	return run
}
