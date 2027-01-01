import type {ChatBookmark} from "./bookmarks"

const wrapLines = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] => {
	const lines: string[] = []
	for (const paragraph of text.replace(/\r/g, "").split("\n")) {
		if (!paragraph.trim()) {
			if (lines.length && lines.length < maxLines) lines.push("")
			continue
		}
		let current = ""
		for (const char of paragraph) {
			const next = current + char
			if (ctx.measureText(next).width > maxWidth && current) {
				lines.push(current)
				current = char
				if (lines.length >= maxLines) break
			} else {
				current = next
			}
		}
		if (lines.length >= maxLines) break
		if (current) lines.push(current)
	}
	if (lines.length === maxLines && text.length > lines.join("").length) {
		lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + "…"
	}
	return lines
}

/** Generate an offline deep-sea quote card PNG data URL for a bookmarked reply. */
export const renderBookmarkCard = (item: ChatBookmark): string => {
	const width = 760
	const padX = 64
	const textWidth = width - padX * 2
	const probe = document.createElement("canvas")
	const pctx = probe.getContext("2d")
	if (!pctx) throw new Error("当前环境不支持生成纪念卡")

	pctx.font = '400 28px "LXGW WenKai", "PingFang SC", "Microsoft YaHei", serif'
	const lines = wrapLines(pctx, item.text.trim(), textWidth, 14)
	const lineHeight = 46
	const height = Math.max(440, 250 + lines.length * lineHeight + 110)

	const canvas = document.createElement("canvas")
	canvas.width = width
	canvas.height = height
	const ctx = canvas.getContext("2d")
	if (!ctx) throw new Error("当前环境不支持生成纪念卡")

	// Deep-sea gradient backdrop matching Nori's --px-* palette
	const bg = ctx.createLinearGradient(0, 0, width, height)
	bg.addColorStop(0, "#0b1b33")
	bg.addColorStop(0.55, "#0a1326")
	bg.addColorStop(1, "#050912")
	ctx.fillStyle = bg
	ctx.fillRect(0, 0, width, height)

	const glow = ctx.createRadialGradient(width * 0.82, 90, 10, width * 0.82, 90, 320)
	glow.addColorStop(0, "rgba(79, 184, 204, 0.22)")
	glow.addColorStop(1, "rgba(79, 184, 204, 0)")
	ctx.fillStyle = glow
	ctx.fillRect(0, 0, width, height)

	// Inner frame
	ctx.strokeStyle = "rgba(127, 212, 230, 0.26)"
	ctx.lineWidth = 2
	ctx.strokeRect(26, 26, width - 52, height - 52)

	// Eyebrow
	ctx.fillStyle = "#4fb8cc"
	ctx.font = "600 16px ui-monospace, SFMono-Regular, Menlo, monospace"
	ctx.fillText("NORI · TIME CAPSULE", padX, 82)

	ctx.fillStyle = "#94a3b8"
	ctx.font = "400 16px ui-monospace, SFMono-Regular, Menlo, monospace"
	const dateText = new Date(item.ts).toLocaleDateString("zh-CN")
	ctx.fillText(dateText, width - padX - ctx.measureText(dateText).width, 82)

	// Accent bar
	ctx.fillStyle = "#4fb8cc"
	ctx.fillRect(padX, 114, 42, 3)

	// Quote text
	ctx.fillStyle = "#e6f1f7"
	ctx.font = '400 28px "LXGW WenKai", "PingFang SC", "Microsoft YaHei", serif'
	let y = 176
	for (const line of lines) {
		ctx.fillText(line, padX, y)
		y += lineHeight
	}

	// Footer signature
	const footY = height - 66
	ctx.strokeStyle = "rgba(127, 212, 230, 0.16)"
	ctx.lineWidth = 1
	ctx.beginPath()
	ctx.moveTo(padX, footY - 34)
	ctx.lineTo(width - padX, footY - 34)
	ctx.stroke()

	ctx.fillStyle = "#7fd4e6"
	ctx.font = "italic 24px Georgia, serif"
	ctx.fillText("— Nori", padX, footY)

	ctx.fillStyle = "#7c8db5"
	ctx.font = "500 14px ui-monospace, SFMono-Regular, Menlo, monospace"
	const tag = "SAVED IN DEEP SEA"
	ctx.fillText(tag, width - padX - ctx.measureText(tag).width, footY)

	return canvas.toDataURL("image/png")
}
