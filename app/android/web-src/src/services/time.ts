/** 使用设备本地时区，供对话和历史时间标记共用。 */
export const formatLocalTime = (date: Date): string => {
	const p = (n: number): string => String(n).padStart(2, "0")
	const offset = -date.getTimezoneOffset()
	const zone = `UTC${offset >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(offset) / 60))}:${p(Math.abs(offset) % 60)}`
	return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}（${zone}）`
}

export const isValidTimestamp = (ts: unknown): ts is number =>
	typeof ts === "number" && Number.isFinite(ts) && ts > 0 && Number.isFinite(new Date(ts).getTime())

/** Original message time is independent of the device's current timezone. Legacy offsets stay unknown. */
export const formatMessageTime = (ts: number, utcOffsetMinutes?: number): string => {
	const known = typeof utcOffsetMinutes === "number" && Number.isInteger(utcOffsetMinutes) && Math.abs(utcOffsetMinutes) <= 840
	const offset = known ? utcOffsetMinutes : 0
	const date = new Date(ts + offset * 60_000)
	const p = (n: number): string => String(n).padStart(2, "0")
	const zone = `UTC${offset >= 0 ? "+" : "-"}${p(Math.floor(Math.abs(offset) / 60))}:${p(Math.abs(offset) % 60)}`
	return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} ${p(date.getUTCHours())}:${p(date.getUTCMinutes())}（${zone}${known ? "" : "，原时区未记录"}）`
}

export type MessageTime = {ts?: number; utcOffsetMinutes?: number}

export const originalMessageTime = (message?: MessageTime): string =>
	isValidTimestamp(message?.ts) ? formatMessageTime(message.ts, message.utcOffsetMinutes) : "原发送时间未记录"

export interface MessageTimeRange {
	fromTs: number
	toTs: number
	fromUtcOffsetMinutes?: number
	toUtcOffsetMinutes?: number
}

/** 缺少原始时间时不猜测，也不拿摘要创建时间充当对话时间。 */
export const messageTimeRange = (messages: readonly (MessageTime & {role?: string})[]): MessageTimeRange | undefined => {
	const source = messages.filter(m => m.role !== "system")
	if (!source.length || source.some(m => !isValidTimestamp(m.ts))) return undefined
	const sorted = source.sort((a, b) => a.ts! - b.ts!)
	const first = sorted[0]!, last = sorted[sorted.length - 1]!
	return {fromTs: first.ts!, toTs: last.ts!, fromUtcOffsetMinutes: first.utcOffsetMinutes, toUtcOffsetMinutes: last.utcOffsetMinutes}
}
