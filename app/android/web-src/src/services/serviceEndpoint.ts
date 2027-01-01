export const DEFAULT_CHAT_BASE_URL = "https://api.deepseek.com"

/** 与 Android ServiceEndpoint 共用地址语义。旧配置原样展示，确认保存才改写。 */
export function serviceEndpoint(input: string): string | undefined {
	const raw = input.trim() || DEFAULT_CHAT_BASE_URL
	if (raw.length > 2048 || /[^\x21-\x7e]|[?#\\]|%(?![\da-f]{2})/i.test(raw)) return
	const address = raw.includes("://") ? raw : "https://" + raw
	const parts = /^https:\/\/([^/]+)(\/.*)?$/i.exec(address)
	if (!parts || /[@%]|:$/.test(parts[1])) return
	const path = parts[2] || ""
	if (path.split("/").some(segment => /^\.{1,2}$/.test(segment.replace(/%2e/ig, "."))) ||
		/[\[\]{}<>"|`^]|%(?:2f|5c)/i.test(path)) return
	try {
		const url = new URL(address)
		if (!url.hostname || url.port === "0") return
		if (!url.hostname.startsWith("[") && url.hostname.replace(/\.$/, "").split(".").some(label =>
			!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) return
		return "https://" + parts[1] + path.replace(/\/+$/, "").replace(/\/chat\/completions$/, "").replace(/\/+$/, "")
	} catch { return }
}
