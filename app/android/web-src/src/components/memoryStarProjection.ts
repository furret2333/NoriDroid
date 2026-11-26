export interface StarCamera {
	yaw: number
	pitch: number
}

export interface StarPosition {
	x: number
	y: number
	depth: number
	scale: number
}

const goldenAngle = Math.PI * (3 - Math.sqrt(5))

interface StarPoint {x: number; y: number; z: number}
export const starPoints = (count: number): StarPoint[] => Array.from({length: count}, (_, i) => {
	const y = (2 * (i + .5) / count - 1) * .92
	const radius = Math.sqrt(1 - y * y)
	const angle = i * goldenAngle
	return {x: radius * Math.sin(angle), y, z: radius * Math.cos(angle)}
})

export const projectStars = (points: readonly StarPoint[], camera: StarCamera): StarPosition[] => {
	const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw)
	const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch)
	return points.map(({x, y, z}) => {
		const tx = x * cy + z * sy
		const tz = z * cy - x * sy
		const ty = y * cp - tz * sp
		const depth = y * sp + tz * cp
		const perspective = 3.2 / (3.2 - depth)
		return {
			x: 50 + tx * 35 * perspective,
			y: 47 + ty * 33 * perspective,
			depth,
			scale: .82 + .22 * perspective,
		}
	})
}

/** The outer map's curves follow spatial neighbours, independent of camera rotation. */
export const constellationLinks = (points: readonly StarPoint[]): [number, number][] => points.slice(1).map((point, index) => {
	let closest = 0
	let distance = Infinity
	for (let i = 0; i <= index; i++) {
		const candidate = points[i]!
		const current = (point.x - candidate.x) ** 2 + (point.y - candidate.y) ** 2 + (point.z - candidate.z) ** 2
		if (current < distance) {
			closest = i
			distance = current
		}
	}
	return [closest, index + 1]
})

export const starCurve = (start: StarPosition, end: StarPosition): string => {
	const startX = start.x * 3.6, startY = start.y * 2.1
	const endX = end.x * 3.6, endY = end.y * 2.1
	const mid = (startX + endX) / 2
	return `M ${startX} ${startY} C ${mid} ${startY}, ${mid} ${endY}, ${endX} ${endY}`
}
