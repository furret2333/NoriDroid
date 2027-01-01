// CDP 提供的请求编号只在本次连接内有效。等待未完成时保留完整超时，
// 正常回包和错误回包都立即释放计时器，避免脚本结束后 Node 继续空等。
export function createCdpReplies(timeoutMs) {
	const pending = new Map()
	return {
		wait(id, method) {
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					if (pending.delete(id)) reject(new Error("超时 " + method))
				}, timeoutMs)
				pending.set(id, {resolve, reject, timer})
			})
		},
		receive({id, error, result}) {
			const request = pending.get(id)
			if (!request) return
			clearTimeout(request.timer)
			pending.delete(id)
			if (error) request.reject(new Error(JSON.stringify(error)))
			else request.resolve(result)
		},
		clear(reason) {
			for (const {timer, reject} of pending.values()) {
				clearTimeout(timer)
				if (reason) reject(reason)
			}
			pending.clear()
		},
	}
}
