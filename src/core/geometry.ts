/**
 * Server- and browser-safe geometry helpers adapted from excalidraw-boards
 * plus 8-direction AABB collision-avoiding label placement for physics FBDs.
 */

export interface Point {
	x: number;
	y: number;
}

export interface RectBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface TypedBox extends RectBox {
	type: string;
}

export const ARROW_GAP = 6;
export const LINE_HEIGHT = 1.28;

export function centerOf(b: RectBox): Point {
	return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Point where a ray from center of `b` toward `toward` exits its outline (+ `gap`). */
export function boundaryPoint(b: TypedBox, toward: Point, gap = ARROW_GAP): Point {
	const c = centerOf(b);
	const dx = toward.x - c.x;
	let dy = toward.y - c.y;
	if (dx === 0 && dy === 0) dy = 1;
	const hw = Math.max(b.width / 2, 0.5);
	const hh = Math.max(b.height / 2, 0.5);
	let t: number;
	if (b.type === "ellipse") {
		t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
	} else if (b.type === "diamond") {
		t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
	} else {
		t = Math.min(dx !== 0 ? hw / Math.abs(dx) : Infinity, dy !== 0 ? hh / Math.abs(dy) : Infinity);
	}
	const len = Math.hypot(dx, dy);
	return {
		x: c.x + dx * t + (dx / len) * gap,
		y: c.y + dy * t + (dy / len) * gap,
	};
}

/** Fixed anchor point `[fx, fy]` in `[0..1, 0..1]` across `b`. */
export function anchorPoint(b: RectBox, fixed: readonly [number, number]): Point {
	return {
		x: b.x + fixed[0] * b.width,
		y: b.y + fixed[1] * b.height,
	};
}

/** Slightly generous character width ratio (handles CJK + narrow/wide Latin). */
function charWidthRatio(ch: string): number {
	if (ch === " ") return 0.34;
	if (/[iljtfrI.,:;'!|()[\]`]/.test(ch)) return 0.36;
	if (/[mwMW@%&]/.test(ch)) return 0.94;
	if (/[A-Z]/.test(ch)) return 0.72;
	if (/[0-9]/.test(ch)) return 0.6;
	if (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\uffef]/.test(ch)) return 1.06;
	return 0.62;
}

export function lineWidth(line: string, fontSize: number): number {
	let width = 0;
	for (const ch of line) width += charWidthRatio(ch);
	return width * fontSize;
}

export function textSize(text: string, fontSize: number, lineHeight = LINE_HEIGHT): { width: number; height: number } {
	const lines = (text || " ").split("\n");
	return {
		width: Math.max(...lines.map((l) => lineWidth(l, fontSize)), fontSize * 0.6),
		height: Math.max(fontSize * lineHeight, lines.length * fontSize * lineHeight),
	};
}

export function overlapArea(a: RectBox, b: RectBox, padding = 4): number {
	const x1 = Math.max(a.x - padding, b.x - padding);
	const y1 = Math.max(a.y - padding, b.y - padding);
	const x2 = Math.min(a.x + a.width + padding, b.x + b.width + padding);
	const y2 = Math.min(a.y + a.height + padding, b.y + b.height + padding);
	if (x2 <= x1 || y2 <= y1) return 0;
	return (x2 - x1) * (y2 - y1);
}

/**
 * Places a label near `tip` using 8 candidate directions + preferred outward normal,
 * picking the box with minimal AABB collision against `obstacles`.
 */
export function placeLabelWithoutOverlap(
	tip: Point,
	labelSize: { width: number; height: number },
	obstacles: readonly RectBox[],
	preferredAngleRad = 0,
	offset = 10,
): RectBox {
	const candidates: number[] = [
		preferredAngleRad,
		preferredAngleRad + Math.PI / 6,
		preferredAngleRad - Math.PI / 6,
		preferredAngleRad + Math.PI / 3,
		preferredAngleRad - Math.PI / 3,
		preferredAngleRad + Math.PI / 2,
		preferredAngleRad - Math.PI / 2,
		preferredAngleRad + Math.PI,
	];

	let best: RectBox = {
		x: tip.x + Math.cos(preferredAngleRad) * offset - labelSize.width / 2,
		y: tip.y + Math.sin(preferredAngleRad) * offset - labelSize.height / 2,
		width: labelSize.width,
		height: labelSize.height,
	};
	let bestScore = Infinity;

	for (let i = 0; i < candidates.length; i++) {
		const angle = candidates[i]!;
		const radius = offset + (i === 0 ? 0 : 6);
		const cx = tip.x + Math.cos(angle) * (radius + labelSize.width * 0.48);
		const cy = tip.y + Math.sin(angle) * (radius + labelSize.height * 0.55);
		const box: RectBox = {
			x: cx - labelSize.width / 2,
			y: cy - labelSize.height / 2,
			width: labelSize.width,
			height: labelSize.height,
		};
		let penalty = i * 4; // slight preference for outward normal
		for (const obs of obstacles) {
			penalty += overlapArea(box, obs, 5) * 1.5;
		}
		if (penalty < bestScore) {
			bestScore = penalty;
			best = box;
			if (penalty === 0) break;
		}
	}

	return best;
}

export function pointToBoxDistance(p: Point, b: RectBox): number {
	const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width));
	const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height));
	return Math.hypot(dx, dy);
}

export function boxDistance(a: RectBox, b: RectBox): number {
	const dx = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width), 0);
	const dy = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height), 0);
	return Math.hypot(dx, dy);
}

export function angleBetween(a: Point, b: Point): number {
	return Math.atan2(b.y - a.y, b.x - a.x);
}

export function distance(a: Point, b: Point): number {
	return Math.hypot(b.x - a.x, b.y - a.y);
}
