/**
 * 60fps Overlay Animation Canvas aligned directly with Excalidraw's live viewport
 * (`excalidrawAPI.getAppState()` on every rAF tick * devicePixelRatio).
 * Features:
 * - Progressive stroke drawing with glowing chalk cursor tip
 * - Left-to-right ink mask reveal for text/formula elements
 * - Ephemeral laser circle / underline / strike emphasis
 * - Causal dependency highlight rings (`dependsOn`)
 * - Zero-flicker handoff: commits to Excalidraw, waits 1 rAF, THEN clears overlay.
 */

import { getPalette } from "../core/theme.ts";
import type { AnimatedShapeActor, AnimatedStageGuide, AnimationItem, ResolvedPaletteKey } from "../core/types.ts";

export interface ViewportState {
	scrollX: number;
	scrollY: number;
	zoom: number;
}

export interface OverlayHost {
	getViewport(): ViewportState | null;
	getPaletteKey(): ResolvedPaletteKey;
}

interface ActiveHighlight {
	bbox: { x: number; y: number; width: number; height: number };
	color: string;
	style: "laser_circle" | "underline" | "pulse" | "strike";
	startAt: number;
	durationMs: number;
}

function easeOutCubic(t: number): number {
	return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
}

function easeInOutCubic(t: number): number {
	const x = Math.max(0, Math.min(1, t));
	return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function avgCentroid(pts: readonly [number, number][]): [number, number] {
	if (pts.length === 0) return [0, 0];
	let sx = 0;
	let sy = 0;
	for (const [x, y] of pts) {
		sx += x;
		sy += y;
	}
	return [sx / pts.length, sy / pts.length];
}

function drawLabelPill(
	ctx: CanvasRenderingContext2D,
	text: string,
	cx: number,
	cy: number,
	vp: ViewportState,
	palette: ReturnType<typeof getPalette>,
	paletteKey: ResolvedPaletteKey,
	color?: string,
): void {
	const fontPx = Math.max(10, Math.min(20, Math.round(14 * vp.zoom)));
	ctx.save();
	ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
	const tw = ctx.measureText(text).width;
	const padX = Math.max(4, Math.round(5 * vp.zoom));
	const padY = Math.max(2, Math.round(2.5 * vp.zoom));
	ctx.fillStyle = paletteKey === "chalk" ? "rgba(17, 30, 25, 0.78)" : "rgba(250, 249, 245, 0.88)";
	ctx.beginPath();
	ctx.roundRect(cx - tw / 2 - padX, cy - fontPx / 2 - padY, tw + padX * 2, fontPx + padY * 2, 5);
	ctx.fill();
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillStyle = color ?? palette.colors.ink;
	ctx.fillText(text, cx, cy);
	ctx.restore();
}

function drawManimStage(
	ctx: CanvasRenderingContext2D,
	bbox: { x: number; y: number; width: number; height: number },
	stage: AnimatedStageGuide,
	vp: ViewportState,
	toScreen: (wx: number, wy: number) => [number, number],
	palette: ReturnType<typeof getPalette>,
): void {
	const [bx, by] = toScreen(bbox.x, bbox.y);
	const bw = bbox.width * vp.zoom;
	const bh = bbox.height * vp.zoom;
	ctx.save();
	ctx.fillStyle = palette.fills.ink ?? "rgba(255,255,255,0.04)";
	ctx.strokeStyle = palette.colors.muted;
	ctx.lineWidth = Math.max(1, 1.2 * vp.zoom);
	ctx.beginPath();
	ctx.roundRect(bx, by, bw, bh, Math.max(6, 12 * vp.zoom));
	ctx.fill();
	ctx.stroke();

	if (stage.title) {
		const fontPx = Math.max(11, Math.min(20, Math.round(16 * vp.zoom)));
		ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
		ctx.fillStyle = palette.colors.yellow;
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		ctx.fillText(stage.title, bx + 12 * vp.zoom, by + 9 * vp.zoom);
	}

	for (const g of stage.guides) {
		if (g.points.length < 2) continue;
		ctx.save();
		ctx.strokeStyle = palette.colors[g.colorRole] ?? palette.colors.muted;
		ctx.lineWidth = Math.max(1.2, 1.8 * vp.zoom);
		if (g.dashed !== false) ctx.setLineDash([6, 5]);
		ctx.beginPath();
		const [x0, y0] = toScreen(g.points[0]![0], g.points[0]![1]);
		ctx.moveTo(x0, y0);
		for (let i = 1; i < g.points.length; i++) {
			const [xi, yi] = toScreen(g.points[i]![0], g.points[i]![1]);
			ctx.lineTo(xi, yi);
		}
		ctx.stroke();
		ctx.restore();
	}
	ctx.restore();
}

function drawManimActor(
	ctx: CanvasRenderingContext2D,
	actor: AnimatedShapeActor,
	overall: number,
	vp: ViewportState,
	toScreen: (wx: number, wy: number) => [number, number],
	palette: ReturnType<typeof getPalette>,
	paletteKey: ResolvedPaletteKey,
): void {
	const span = Math.max(0.05, actor.endT - actor.startT);
	const rawP = (overall - actor.startT) / span;
	if (rawP < 0 && actor.appear !== "existing" && !actor.fadeOut) return;

	const clampedRaw = Math.max(0, Math.min(1, rawP));
	const p = easeInOutCubic(clampedRaw);
	const moving = rawP > 0.01 && rawP < 0.99;

	let alpha = 1;
	if (actor.fadeOut) {
		alpha = 1 - p;
	} else if (actor.appear === "fade" && rawP >= 0) {
		alpha = Math.min(1, clampedRaw * 2.5);
	}
	if (alpha <= 0.01) return;

	const strokeCol = palette.colors[actor.colorRole] ?? palette.colors.ink;
	const fillRole = actor.fillRole ?? actor.colorRole;
	const fillCol = palette.fills[fillRole] ?? strokeCol;

	ctx.save();
	ctx.globalAlpha = alpha;

	if (actor.kind === "polygon" && actor.fromPoints && actor.fromPoints.length >= 3) {
		let worldPts: Array<[number, number]>;
		if (actor.toPoints && actor.toPoints.length === actor.fromPoints.length) {
			worldPts = actor.fromPoints.map((fp, idx) => {
				const tp = actor.toPoints![idx]!;
				return [fp[0] + (tp[0] - fp[0]) * p, fp[1] + (tp[1] - fp[1]) * p];
			});
		} else {
			const pivot = actor.pivotPx ?? avgCentroid(actor.fromPoints);
			const tx = (actor.translatePx?.[0] ?? 0) * p;
			const ty = (actor.translatePx?.[1] ?? 0) * p;
			const rot = (actor.rotateRad ?? 0) * p;
			const sc0 = actor.scaleFrom ?? (actor.appear === "grow" ? 0.08 : 1);
			const sc1 = actor.scaleTo ?? 1;
			const sc = sc0 + (sc1 - sc0) * p;
			const c = Math.cos(rot);
			const s = Math.sin(rot);
			worldPts = actor.fromPoints.map(([px, py]) => {
				const rx = (px - pivot[0]) * sc;
				const ry = (py - pivot[1]) * sc;
				return [pivot[0] + rx * c - ry * s + tx, pivot[1] + rx * s + ry * c + ty];
			});
		}

		const screenPts = worldPts.map(([wx, wy]) => toScreen(wx, wy));
		const hasMotion =
			Boolean(actor.toPoints && actor.toPoints.length === actor.fromPoints.length) ||
			Math.hypot(actor.translatePx?.[0] ?? 0, actor.translatePx?.[1] ?? 0) > 1 ||
			Math.abs(actor.rotateRad ?? 0) > 0.01;

		// Faint dashed origin ghost + glowing slide trajectory arrow while moving
		if (moving && hasMotion && !actor.fadeOut) {
			const originScreen = actor.fromPoints.map(([wx, wy]) => toScreen(wx, wy));
			ctx.save();
			ctx.globalAlpha = alpha * 0.3;
			ctx.strokeStyle = strokeCol;
			ctx.lineWidth = Math.max(1.2, 1.5 * vp.zoom);
			ctx.setLineDash([5, 5]);
			ctx.beginPath();
			ctx.moveTo(originScreen[0]![0], originScreen[0]![1]);
			for (let k = 1; k < originScreen.length; k++) {
				ctx.lineTo(originScreen[k]![0], originScreen[k]![1]);
			}
			ctx.closePath();
			ctx.stroke();
			ctx.restore();

			const [ox, oy] = avgCentroid(originScreen);
			const [nx, ny] = avgCentroid(screenPts);
			if (Math.hypot(nx - ox, ny - oy) > 10) {
				ctx.save();
				ctx.globalAlpha = alpha * 0.72;
				ctx.strokeStyle = palette.laserColor;
				ctx.fillStyle = palette.laserColor;
				ctx.lineWidth = Math.max(1.4, 2 * vp.zoom);
				ctx.setLineDash([4, 3]);
				ctx.beginPath();
				ctx.moveTo(ox, oy);
				ctx.lineTo(nx, ny);
				ctx.stroke();
				ctx.setLineDash([]);
				const ang = Math.atan2(ny - oy, nx - ox);
				const head = Math.max(5, 8 * vp.zoom);
				ctx.beginPath();
				ctx.moveTo(nx, ny);
				ctx.lineTo(nx - head * Math.cos(ang - 0.48), ny - head * Math.sin(ang - 0.48));
				ctx.lineTo(nx - head * Math.cos(ang + 0.48), ny - head * Math.sin(ang + 0.48));
				ctx.closePath();
				ctx.fill();
				ctx.restore();
			}
		}

		if (actor.appear === "draw" && rawP < 0.45 && rawP >= 0) {
			const closed = [...worldPts, worldPts[0]!];
			const perimeterP = Math.max(0, Math.min(1, rawP / 0.45));
			ctx.strokeStyle = strokeCol;
			ctx.lineWidth = Math.max(1.8, 2.5 * vp.zoom);
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			const tip = drawPartialPolyline(ctx, closed, perimeterP, toScreen);
			if (tip) {
				ctx.fillStyle = palette.laserColor;
				ctx.shadowColor = palette.laserColor;
				ctx.shadowBlur = 10;
				ctx.beginPath();
				ctx.arc(tip[0], tip[1], 4, 0, Math.PI * 2);
				ctx.fill();
			}
		} else {
			ctx.beginPath();
			ctx.moveTo(screenPts[0]![0], screenPts[0]![1]);
			for (let k = 1; k < screenPts.length; k++) {
				ctx.lineTo(screenPts[k]![0], screenPts[k]![1]);
			}
			ctx.closePath();
			ctx.fillStyle = fillCol;
			ctx.globalAlpha = alpha * (fillRole === actor.colorRole ? 0.85 : 0.72);
			ctx.fill();
			ctx.globalAlpha = alpha;
			ctx.strokeStyle = strokeCol;
			ctx.lineWidth = Math.max(1.6, (moving ? 2.8 : 2.1) * vp.zoom);
			if (moving) {
				ctx.shadowColor = strokeCol;
				ctx.shadowBlur = 8;
			}
			ctx.stroke();
			ctx.shadowBlur = 0;

			const lbl = p > 0.6 && actor.toLabel ? actor.toLabel : actor.label;
			if (lbl) {
				const [cx, cy] = avgCentroid(screenPts);
				drawLabelPill(ctx, lbl, cx, cy, vp, palette, paletteKey);
			}
		}
	} else if (actor.kind === "vector" && actor.fromVec && actor.toVec) {
		const [f1, t1] = actor.fromVec;
		const [f2, t2] = actor.toVec;
		const fw: [number, number] = [f1[0] + (f2[0] - f1[0]) * p, f1[1] + (f2[1] - f1[1]) * p];
		const tw: [number, number] = [t1[0] + (t2[0] - t1[0]) * p, t1[1] + (t2[1] - t1[1]) * p];
		const [sx1, sy1] = toScreen(fw[0], fw[1]);
		const [sx2, sy2] = toScreen(tw[0], tw[1]);
		const drawEnd = actor.appear === "draw" && rawP < 0.45 && rawP >= 0 ? rawP / 0.45 : 1;
		const ex = sx1 + (sx2 - sx1) * drawEnd;
		const ey = sy1 + (sy2 - sy1) * drawEnd;

		ctx.strokeStyle = strokeCol;
		ctx.fillStyle = strokeCol;
		ctx.lineWidth = Math.max(2, 2.8 * vp.zoom);
		ctx.lineCap = "round";
		ctx.beginPath();
		ctx.moveTo(sx1, sy1);
		ctx.lineTo(ex, ey);
		ctx.stroke();

		const ang = Math.atan2(ey - sy1, ex - sx1);
		const head = Math.max(7, 11 * vp.zoom);
		ctx.beginPath();
		ctx.moveTo(ex, ey);
		ctx.lineTo(ex - head * Math.cos(ang - 0.42), ey - head * Math.sin(ang - 0.42));
		ctx.lineTo(ex - head * Math.cos(ang + 0.42), ey - head * Math.sin(ang + 0.42));
		ctx.closePath();
		ctx.fill();

		const lbl = p > 0.6 && actor.toLabel ? actor.toLabel : actor.label;
		if (lbl) {
			const fontPx = Math.max(10, Math.min(18, Math.round(14 * vp.zoom)));
			ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
			ctx.textAlign = "center";
			ctx.textBaseline = "bottom";
			ctx.fillStyle = strokeCol;
			ctx.fillText(lbl, (sx1 + ex) / 2, (sy1 + ey) / 2 - 6);
		}
	} else if (actor.kind === "circle" && actor.fromCircle && actor.toCircle) {
		const c1 = actor.fromCircle;
		const c2 = actor.toCircle;
		const cxw = c1.cx + (c2.cx - c1.cx) * p;
		const cyw = c1.cy + (c2.cy - c1.cy) * p;
		const rw = c1.r + (c2.r - c1.r) * p;
		const sc0 = actor.appear === "grow" ? Math.max(0.08, p) : 1;
		const [scx, scy] = toScreen(cxw, cyw);
		const sr = Math.max(2, rw * sc0 * vp.zoom);

		ctx.beginPath();
		ctx.arc(scx, scy, sr, 0, Math.PI * 2);
		ctx.fillStyle = fillCol;
		ctx.fill();
		ctx.strokeStyle = strokeCol;
		ctx.lineWidth = Math.max(1.6, 2.2 * vp.zoom);
		ctx.stroke();

		const lbl = p > 0.6 && actor.toLabel ? actor.toLabel : actor.label;
		if (lbl) {
			const fontPx = Math.max(10, Math.min(18, Math.round(14 * vp.zoom)));
			ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillStyle = palette.colors.ink;
			ctx.fillText(lbl, scx, scy);
		}
	}

	ctx.restore();
}

function polylineLength(pts: readonly [number, number][]): number {
	let len = 0;
	for (let i = 1; i < pts.length; i++) {
		len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
	}
	return len;
}

function drawPartialPolyline(
	ctx: CanvasRenderingContext2D,
	pts: readonly [number, number][],
	progress: number,
	toScreen: (wx: number, wy: number) => [number, number],
): [number, number] | null {
	if (pts.length < 2) return null;
	const total = polylineLength(pts);
	if (total <= 0.1) return null;
	const target = total * Math.max(0, Math.min(1, progress));
	let walked = 0;
	ctx.beginPath();
	const [sx0, sy0] = toScreen(pts[0]![0], pts[0]![1]);
	ctx.moveTo(sx0, sy0);
	let tip: [number, number] = [sx0, sy0];
	for (let i = 1; i < pts.length; i++) {
		const [ax, ay] = pts[i - 1]!;
		const [bx, by] = pts[i]!;
		const seg = Math.hypot(bx - ax, by - ay);
		if (walked + seg <= target) {
			const [sx, sy] = toScreen(bx, by);
			ctx.lineTo(sx, sy);
			tip = [sx, sy];
			walked += seg;
		} else {
			const frac = seg > 0 ? (target - walked) / seg : 0;
			const ix = ax + (bx - ax) * frac;
			const iy = ay + (by - ay) * frac;
			const [sx, sy] = toScreen(ix, iy);
			ctx.lineTo(sx, sy);
			tip = [sx, sy];
			break;
		}
	}
	ctx.stroke();
	return tip;
}

export class OverlayAnimator {
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D | null;
	private host: OverlayHost;
	private resizeObs: ResizeObserver | null = null;
	private rafId = 0;
	private cancelled = false;
	private activeItems: AnimationItem[] = [];
	private activeStart = 0;
	private activeDuration = 1200;
	private activeResolve: (() => void) | null = null;
	private staticItems: AnimationItem[] = [];
	private staticProgress = 0;
	private ephemeralHighlights: ActiveHighlight[] = [];
	private causalGlowBoxes: Array<{ x: number; y: number; width: number; height: number }> = [];
	private keepOverlayFrames = 0;

	constructor(canvas: HTMLCanvasElement, host: OverlayHost) {
		this.canvas = canvas;
		this.ctx = canvas.getContext("2d");
		this.host = host;
		this.syncSize();
		if (typeof ResizeObserver !== "undefined") {
			this.resizeObs = new ResizeObserver(() => this.syncSize());
			this.resizeObs.observe(canvas);
		}
	}

	private syncSize(): void {
		const rect = this.canvas.getBoundingClientRect();
		const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
		const w = Math.max(1, Math.round(rect.width * dpr));
		const h = Math.max(1, Math.round(rect.height * dpr));
		if (this.canvas.width !== w || this.canvas.height !== h) {
			this.canvas.width = w;
			this.canvas.height = h;
		}
	}

	setCausalGlowBoxes(boxes: Array<{ x: number; y: number; width: number; height: number }>): void {
		this.causalGlowBoxes = boxes;
		this.ensureLoop();
	}

	playStep(
		items: AnimationItem[],
		durationMs: number,
		onCommitBeforeClear: () => void,
		initialProgress = 0,
	): Promise<void> {
		this.cancelActive({ commit: false });
		this.staticItems = [];
		this.staticProgress = 0;
		if (items.length === 0 || durationMs <= 40) {
			onCommitBeforeClear();
			return Promise.resolve();
		}
		this.activeItems = items;
		this.activeDuration = Math.max(300, durationMs);
		const p0 = Math.max(0, Math.min(0.99, initialProgress));
		this.activeStart = performance.now() - p0 * this.activeDuration;
		this.keepOverlayFrames = 0;

		return new Promise((resolve) => {
			this.activeResolve = () => {
				// Zero-flicker handoff: commit vector scene FIRST, keep overlay 1 extra frame, then clear!
				onCommitBeforeClear();
				this.keepOverlayFrames = 2;
				this.activeItems = [];
				resolve();
			};
			// Queue ephemeral highlights so they linger slightly after stroke finishes
			const now = performance.now();
			for (const item of items) {
				if (item.kind === "highlight") {
					const pal = getPalette(this.host.getPaletteKey());
					this.ephemeralHighlights.push({
						bbox: item.bbox,
						color: item.diagnostic ? pal.diagnosticColor : pal.colors[item.colorRole] ?? pal.laserColor,
						style: item.style ?? "laser_circle",
						startAt: now + this.activeDuration * Math.max(0, 0.25 - p0),
						durationMs: Math.max(1600, this.activeDuration * 1.15),
					});
				}
			}
			this.ensureLoop();
		});
	}

	renderStaticProgress(items: AnimationItem[], progress: number): void {
		this.cancelActive({ commit: false });
		this.staticItems = items;
		this.staticProgress = Math.max(0, Math.min(1, progress));
		this.ephemeralHighlights = [];
		this.keepOverlayFrames = 0;
		this.ensureLoop();
	}

	clearStaticProgress(): void {
		if (this.staticItems.length === 0) return;
		this.staticItems = [];
		this.staticProgress = 0;
		this.ensureLoop();
	}

	cancelActive(opts: { commit?: boolean } = { commit: true }): void {
		if (this.activeResolve) {
			const done = this.activeResolve;
			this.activeResolve = null;
			this.activeItems = [];
			if (opts.commit !== false) {
				done();
			}
		}
	}

	private ensureLoop(): void {
		if (this.cancelled || this.rafId !== 0) return;
		const tick = (now: number) => {
			this.rafId = 0;
			if (this.cancelled) return;
			const keepRunning = this.renderFrame(now);
			if (keepRunning) {
				this.rafId = window.requestAnimationFrame(tick);
			}
		};
		this.rafId = window.requestAnimationFrame(tick);
	}

	private renderFrame(now: number): boolean {
		const ctx = this.ctx;
		if (!ctx) return false;
		const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		const viewW = this.canvas.width / dpr;
		const viewH = this.canvas.height / dpr;
		ctx.clearRect(0, 0, viewW, viewH);

		const vp = this.host.getViewport();
		if (!vp) return false;
		const toScreen = (wx: number, wy: number): [number, number] => [
			(wx + vp.scrollX) * vp.zoom,
			(wy + vp.scrollY) * vp.zoom,
		];
		const palette = getPalette(this.host.getPaletteKey());
		let needsMore = false;

		// 1. Causal dependency glow rings (dependsOn hover)
		if (this.causalGlowBoxes.length > 0) {
			const pulse = 0.55 + 0.3 * Math.sin(now * 0.008);
			ctx.save();
			ctx.strokeStyle = palette.laserColor;
			ctx.globalAlpha = pulse;
			ctx.lineWidth = 3;
			ctx.setLineDash([8, 6]);
			for (const b of this.causalGlowBoxes) {
				const [x1, y1] = toScreen(b.x - 8, b.y - 8);
				const bw = (b.width + 16) * vp.zoom;
				const bh = (b.height + 16) * vp.zoom;
				ctx.beginPath();
				ctx.roundRect(x1, y1, bw, bh, 10);
				ctx.stroke();
			}
			ctx.restore();
			needsMore = true;
		}

		// 2. Active step progressive chalk animations OR frozen scrub preview
		if (this.activeItems.length > 0) {
			const elapsed = now - this.activeStart;
			const overall = Math.min(1, Math.max(0, elapsed / this.activeDuration));
			this.drawStepProgress(ctx, this.activeItems, overall, vp, toScreen, palette);

			if (overall < 1) {
				needsMore = true;
			} else if (this.activeResolve) {
				const done = this.activeResolve;
				this.activeResolve = null;
				done();
				needsMore = true;
			}
		} else if (this.staticItems.length > 0) {
			this.drawStepProgress(ctx, this.staticItems, this.staticProgress, vp, toScreen, palette);
			needsMore = true; // Keep aligned with live viewport pan/zoom while scrubbing paused
		} else if (this.keepOverlayFrames > 0) {
			this.keepOverlayFrames -= 1;
			needsMore = true;
		}

		// 3. Ephemeral laser highlights
		this.ephemeralHighlights = this.ephemeralHighlights.filter((h) => now < h.startAt + h.durationMs);
		for (const h of this.ephemeralHighlights) {
			if (now < h.startAt) {
				needsMore = true;
				continue;
			}
			const t = (now - h.startAt) / h.durationMs;
			const alpha = t < 0.15 ? t / 0.15 : t > 0.7 ? (1 - t) / 0.3 : 1;
			const [x1, y1] = toScreen(h.bbox.x, h.bbox.y);
			const bw = h.bbox.width * vp.zoom;
			const bh = h.bbox.height * vp.zoom;
			ctx.save();
			ctx.strokeStyle = h.color;
			ctx.globalAlpha = Math.max(0, alpha * 0.92);
			ctx.lineWidth = 3;
			if (h.style === "underline") {
				ctx.beginPath();
				ctx.moveTo(x1, y1 + bh);
				ctx.lineTo(x1 + bw * easeOutCubic(Math.min(1, t * 3)), y1 + bh);
				ctx.stroke();
			} else if (h.style === "strike") {
				ctx.beginPath();
				ctx.moveTo(x1, y1 + bh / 2);
				ctx.lineTo(x1 + bw * easeOutCubic(Math.min(1, t * 3)), y1 + bh / 2);
				ctx.stroke();
			} else {
				ctx.beginPath();
				ctx.ellipse(x1 + bw / 2, y1 + bh / 2, bw / 2 + 4, bh / 2 + 4, 0, 0, Math.PI * 2 * Math.min(1, t * 3.5));
				ctx.stroke();
			}
			ctx.restore();
			needsMore = true;
		}

		return needsMore;
	}

	private drawStepProgress(
		ctx: CanvasRenderingContext2D,
		items: readonly AnimationItem[],
		overall: number,
		vp: ViewportState,
		toScreen: (wx: number, wy: number) => [number, number],
		palette: ReturnType<typeof getPalette>,
	): void {
		const paletteKey = this.host.getPaletteKey();
		const n = items.length;
		const slotSpan = 1 / Math.max(1, n * 0.65);

		// 1. Render persistent Manim stage panel & outer dashed guides
		for (let i = 0; i < n; i++) {
			const item = items[i]!;
			if (item.kind === "manim_stage" && item.stage) {
				drawManimStage(ctx, item.bbox, item.stage, vp, toScreen, palette);
			}
		}

		// 2. Render Manim rigid-body/morph geometric actors (full normalized 0..1 step timeline)
		for (let i = 0; i < n; i++) {
			const item = items[i]!;
			if (item.kind === "manim_actor" && item.actor) {
				drawManimActor(ctx, item.actor, overall, vp, toScreen, palette, paletteKey);
			}
		}

		for (let i = 0; i < n; i++) {
			const item = items[i]!;
			if (item.kind === "highlight" || item.kind === "manim_actor" || item.kind === "manim_stage") continue;
			const startFrac = (i / Math.max(1, n)) * (1 - Math.min(0.65, slotSpan * 0.6));
			const localP = easeOutCubic((overall - startFrac) / Math.max(0.18, slotSpan * 0.7));
			if (localP <= 0.005) continue;

			const color = palette.colors[item.colorRole] ?? palette.colors.ink;
			if (item.kind === "stroke" && item.points && item.points.length >= 2) {
				ctx.save();
				ctx.strokeStyle = color;
				ctx.lineWidth = Math.max(1.5, 2.4 * vp.zoom);
				ctx.lineCap = "round";
				ctx.lineJoin = "round";
				const tip = drawPartialPolyline(ctx, item.points, localP, toScreen);
				if (tip && localP < 0.99) {
					ctx.fillStyle = palette.laserColor;
					ctx.shadowColor = palette.laserColor;
					ctx.shadowBlur = 12;
					ctx.beginPath();
					ctx.arc(tip[0], tip[1], 4.5, 0, Math.PI * 2);
					ctx.fill();
				}
				ctx.restore();
			} else if (item.kind === "formula" || item.kind === "text") {
				const [bx, by] = toScreen(item.bbox.x, item.bbox.y);
				const bw = item.bbox.width * vp.zoom;
				const bh = item.bbox.height * vp.zoom;
				const sweepX = bx + bw * localP;
				ctx.save();
				ctx.fillStyle = color;
				ctx.globalAlpha = 0.14 * (1 - localP * 0.5);
				ctx.fillRect(bx, by, bw * localP, bh);
				if (localP < 0.98) {
					ctx.strokeStyle = palette.laserColor;
					ctx.globalAlpha = 0.9;
					ctx.lineWidth = 2.5;
					ctx.beginPath();
					ctx.moveTo(sweepX, by + 2);
					ctx.lineTo(sweepX, by + bh - 2);
					ctx.stroke();
				}
				ctx.restore();
			}
		}
	}

	dispose(): void {
		this.cancelled = true;
		if (this.rafId !== 0) {
			window.cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		this.resizeObs?.disconnect();
		this.resizeObs = null;
		this.activeResolve = null;
	}
}
