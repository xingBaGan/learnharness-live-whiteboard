/**
 * Deterministic 3-tier math/physics layout & geometry compiler.
 * Pure TypeScript: runs identically on Node backend (with exact MathJax sizes)
 * and in the browser (for 60fps live parametric slider recomputation).
 */

import {
	normalizeOp,
	type AnimateActorSpec,
	type AnimateGuideSpec,
	type BoardOp,
	type ForceVectorSpec,
	type GeometryPolygonSpec,
	type RawBoardStep,
} from "./dsl.ts";
import {
	anchorPoint,
	boundaryPoint,
	centerOf,
	placeLabelWithoutOverlap,
	textSize,
	type RectBox,
	type TypedBox,
} from "./geometry.ts";
import {
	compileMathExpression,
	findIntersections,
	numericDerivative,
	numericIntegral,
	sampleCurve,
	sampleIntegralPolygon,
} from "./math-eval.ts";
import { normalizeColorRole } from "./theme.ts";
import type {
	AnimatedShapeActor,
	AnimationItem,
	ColorRole,
	CompiledMathAsset,
	CompiledStep,
	FrameLayout,
	ParametricBinding,
} from "./types.ts";

export const FRAME_W = 860;
export const FRAME_H = 600;
export const FRAME_GAP_X = 96;
export const FRAME_GAP_Y = 88;
export const PAD_X = 48;
export const PAD_TOP = 58;
export const ITEM_GAP_Y = 18;

export interface FormulaMeasurement {
	hash: string;
	svg: string;
	widthPx: number;
	heightPx: number;
	latex: string;
	display: boolean;
}

export interface CompilerState {
	frames: FrameLayout[];
	elementBoxes: Map<string, TypedBox>;
	widgets: Map<string, ParametricBinding>;
	nextSeq: number;
}

export function createCompilerState(
	frames: readonly FrameLayout[] = [],
	initialSeq = 1,
	existingSteps: readonly CompiledStep[] = [],
): CompilerState {
	const elementBoxes = new Map<string, TypedBox>();
	const widgets = new Map<string, ParametricBinding>();

	for (const step of existingSteps) {
		for (const eid of step.eraseIds ?? []) {
			widgets.delete(eid);
			elementBoxes.delete(eid);
		}
		for (const w of step.parametricWidgets ?? []) {
			widgets.set(w.widgetId, w);
			elementBoxes.set(w.widgetId, { ...w.frameBox, type: "rectangle" });
		}
		for (const sk of step.skeletons ?? []) {
			const cd = sk.customData as Record<string, unknown> | undefined;
			if (!cd || typeof cd.logicalId !== "string" || cd.isFrameBox || cd.widgetGroup) continue;
			const x = sk.x;
			const y = sk.y;
			const width = sk.width;
			const height = sk.height;
			if (
				typeof x === "number" &&
				Number.isFinite(x) &&
				typeof y === "number" &&
				Number.isFinite(y) &&
				typeof width === "number" &&
				Number.isFinite(width) &&
				typeof height === "number" &&
				Number.isFinite(height)
			) {
				elementBoxes.set(cd.logicalId, {
					x,
					y,
					width,
					height,
					type: sk.type === "ellipse" ? "ellipse" : sk.type === "text" ? "text" : "rectangle",
				});
			}
		}
	}

	return {
		frames: frames.map((f) => ({ ...f })),
		elementBoxes,
		widgets,
		nextSeq: initialSeq,
	};
}

let skeletonUid = 1;
function rawId(prefix: string, stepId: string, logicalId: string): string {
	return `${prefix}_${stepId}_${logicalId}_${(skeletonUid++).toString(36)}`;
}

function makeTextSkeleton(
	id: string,
	x: number,
	y: number,
	text: string,
	fontSize: number,
	colorRole: ColorRole,
	customData: Record<string, unknown>,
): Record<string, unknown> {
	const size = textSize(text, fontSize);
	return {
		id,
		type: "text",
		x,
		y,
		width: size.width,
		height: size.height,
		text,
		fontSize,
		fontFamily: 6, // Nunito (bundled; avoids Excalifont -> Xiaolai 13 MiB CJK fetch)
		textAlign: "left",
		verticalAlign: "top",
		customData: { ...customData, colorRole },
	};
}

function makeLinearSkeleton(
	id: string,
	type: "line" | "arrow",
	pts: Array<[number, number]>,
	colorRole: ColorRole,
	opts: {
		strokeWidth?: number;
		strokeStyle?: "solid" | "dashed" | "dotted";
		roughness?: number;
		startArrowhead?: string | null;
		endArrowhead?: string | null;
		label?: string;
		customData: Record<string, unknown>;
	},
): Record<string, unknown> {
	const origin = pts[0] ?? [0, 0];
	const rel = pts.map(([px, py]) => [Math.round((px - origin[0]) * 10) / 10, Math.round((py - origin[1]) * 10) / 10] as [number, number]);
	let maxX = 0;
	let maxY = 0;
	let minX = 0;
	let minY = 0;
	for (const [rx, ry] of rel) {
		if (rx < minX) minX = rx;
		if (ry < minY) minY = ry;
		if (rx > maxX) maxX = rx;
		if (ry > maxY) maxY = ry;
	}
	return {
		id,
		type,
		x: origin[0],
		y: origin[1],
		width: Math.max(1, maxX - minX),
		height: Math.max(1, maxY - minY),
		points: rel,
		strokeWidth: opts.strokeWidth ?? 2,
		strokeStyle: opts.strokeStyle ?? "solid",
		roughness: opts.roughness ?? 0,
		...(type === "arrow"
			? {
					startArrowhead: opts.startArrowhead ?? null,
					endArrowhead: opts.endArrowhead ?? "arrow",
				}
			: {}),
		...(opts.label ? { label: { text: opts.label, fontSize: 16 } } : {}),
		customData: { ...opts.customData, colorRole },
	};
}

function makePolygonSkeleton(
	id: string,
	pts: Array<[number, number]>,
	colorRole: ColorRole,
	customData: Record<string, unknown>,
	opts: { fillRole?: ColorRole; strokeWidth?: number; strokeStyle?: "solid" | "dashed"; opacity?: number } = {},
): Record<string, unknown> {
	const closed = pts.length > 0 ? [...pts, pts[0]!] : [];
	const origin = closed[0] ?? [0, 0];
	const rel = closed.map(([px, py]) => [Math.round((px - origin[0]) * 10) / 10, Math.round((py - origin[1]) * 10) / 10] as [number, number]);
	return {
		id,
		type: "line",
		x: origin[0],
		y: origin[1],
		points: rel,
		strokeWidth: opts.strokeWidth ?? 1,
		strokeStyle: opts.strokeStyle ?? "solid",
		roughness: 0,
		opacity: opts.opacity ?? 75,
		customData: {
			...customData,
			colorRole,
			...(opts.fillRole !== undefined ? { fillRole: opts.fillRole } : { fillRole: colorRole }),
			polygon: true,
		},
	};
}

function polygonCentroid(pts: readonly [number, number][]): [number, number] {
	if (pts.length === 0) return [0, 0];
	let sx = 0;
	let sy = 0;
	for (const [x, y] of pts) {
		sx += x;
		sy += y;
	}
	return [sx / pts.length, sy / pts.length];
}

function transformPoint2d(
	pt: [number, number],
	pivot: [number, number],
	translatePx: [number, number],
	rotateRad: number,
	scale: number,
): [number, number] {
	const rx = (pt[0] - pivot[0]) * scale;
	const ry = (pt[1] - pivot[1]) * scale;
	const c = Math.cos(rotateRad);
	const s = Math.sin(rotateRad);
	return [
		pivot[0] + rx * c - ry * s + translatePx[0],
		pivot[1] + rx * s + ry * c + translatePx[1],
	];
}

function ensureFrame(state: CompilerState, requested?: { id?: string; title?: string; place?: "right" | "below" | "new_row"; width?: number; height?: number }): { frame: FrameLayout; created: boolean } {
	if (requested?.id) {
		const existing = state.frames.find((f) => f.id === requested.id);
		if (existing) return { frame: existing, created: false };
	}
	if (!requested && state.frames.length > 0) {
		return { frame: state.frames[state.frames.length - 1]!, created: false };
	}
	const w = requested?.width ?? FRAME_W;
	const h = requested?.height ?? FRAME_H;
	let x = 0;
	let y = 0;
	if (state.frames.length > 0) {
		const last = state.frames[state.frames.length - 1]!;
		const place = requested?.place ?? "right";
		if (place === "below") {
			x = last.x;
			y = last.y + last.height + FRAME_GAP_Y;
		} else if (place === "new_row") {
			const maxY = Math.max(...state.frames.map((f) => f.y + f.height));
			x = 0;
			y = maxY + FRAME_GAP_Y;
		} else {
			x = last.x + last.width + FRAME_GAP_X;
			y = last.y;
		}
	}
	const frame: FrameLayout = {
		id: requested?.id ?? `frame_${state.frames.length + 1}`,
		title: requested?.title ?? `板面 ${state.frames.length + 1}`,
		x,
		y,
		width: w,
		height: h,
		cursorY: y + PAD_TOP,
	};
	state.frames.push(frame);
	return { frame, created: true };
}

function expandFrameIfNeeded(frame: FrameLayout, requiredBottomY: number): void {
	if (requiredBottomY + 32 > frame.y + frame.height) {
		frame.height = Math.ceil(requiredBottomY + 48 - frame.y);
	}
}

export interface WidgetCompileOutput {
	skeletons: Array<Record<string, unknown>>;
	animations: AnimationItem[];
	binding: ParametricBinding;
}

/** Deterministic `plot_2d` compiler (also called by live parametric sliders in UI!). */
export function compilePlot2dWidget(
	widgetId: string,
	stepId: string,
	box: RectBox,
	rawParams: Record<string, unknown>,
): WidgetCompileOutput {
	const xRange = (Array.isArray(rawParams.xRange) ? rawParams.xRange : [-4, 4]) as [number, number];
	const yRange = (Array.isArray(rawParams.yRange) ? rawParams.yRange : [-4, 4]) as [number, number];
	const xMin = Number(xRange[0]);
	const xMax = Number(xRange[1]);
	const yMin = Number(yRange[0]);
	const yMax = Number(yRange[1]);
	const equalAspect = Boolean(rawParams.equalAspect);
	const title = typeof rawParams.title === "string" ? rawParams.title : undefined;
	const curves = Array.isArray(rawParams.curves) ? (rawParams.curves as Array<Record<string, unknown>>) : [];
	const points = Array.isArray(rawParams.points) ? (rawParams.points as Array<Record<string, unknown>>) : [];
	const tangent = rawParams.tangent && typeof rawParams.tangent === "object" ? (rawParams.tangent as Record<string, unknown>) : undefined;
	const integral = rawParams.integral && typeof rawParams.integral === "object" ? (rawParams.integral as Record<string, unknown>) : undefined;
	const showIntersections = Boolean(rawParams.intersections);

	const padL = 44;
	const padR = 26;
	const padT = title ? 38 : 20;
	const padB = 34;
	let plotW = Math.max(120, box.width - padL - padR);
	let plotH = Math.max(120, box.height - padT - padB);
	let ox = box.x + padL;
	let oy = box.y + padT;

	const xSpan = Math.max(1e-6, xMax - xMin);
	const ySpan = Math.max(1e-6, yMax - yMin);
	if (equalAspect) {
		const scale = Math.min(plotW / xSpan, plotH / ySpan);
		const usedW = xSpan * scale;
		const usedH = ySpan * scale;
		ox += (plotW - usedW) / 2;
		oy += (plotH - usedH) / 2;
		plotW = usedW;
		plotH = usedH;
	}

	const toX = (x: number) => ox + ((x - xMin) / xSpan) * plotW;
	const toY = (y: number) => oy + ((yMax - y) / ySpan) * plotH;

	const binding: ParametricBinding = {
		kind: "plot_2d",
		widgetId,
		frameBox: { ...box },
		params: { ...rawParams },
	};
	const baseData: Record<string, unknown> = {
		aiOwner: true,
		stepId,
		logicalId: widgetId,
		widgetGroup: widgetId,
		parametric: binding,
	};

	const skeletons: Array<Record<string, unknown>> = [];
	const animations: AnimationItem[] = [];
	const obstacles: RectBox[] = [];

	const pushLine = (
		sub: string,
		pts: Array<[number, number]>,
		role: ColorRole,
		opts: { type?: "line" | "arrow"; width?: number; style?: "solid" | "dashed" | "dotted"; endArrowhead?: string | null } = {},
	) => {
		const id = rawId("pl", stepId, `${widgetId}_${sub}`);
		const sk = makeLinearSkeleton(id, opts.type ?? "line", pts, role, {
			strokeWidth: opts.width ?? 2,
			strokeStyle: opts.style ?? "solid",
			roughness: 0,
			endArrowhead: opts.endArrowhead,
			customData: baseData,
		});
		skeletons.push(sk);
		animations.push({
			elementId: id,
			kind: "stroke",
			colorRole: role,
			points: pts,
			bbox: { x: box.x, y: box.y, width: box.width, height: box.height },
		});
	};

	if (title) {
		const tid = rawId("pt", stepId, `${widgetId}_title`);
		skeletons.push(makeTextSkeleton(tid, box.x + 12, box.y + 8, title, 18, "yellow", baseData));
	}

	// Background panel border (subtle)
	skeletons.push({
		id: rawId("pbg", stepId, widgetId),
		type: "rectangle",
		x: box.x,
		y: box.y,
		width: box.width,
		height: box.height,
		strokeWidth: 1,
		strokeStyle: "solid",
		roughness: 0,
		roundness: { type: 3 },
		customData: { ...baseData, colorRole: "muted", fillRole: "ink", bgPanel: true },
	});

	// Subtle grid ticks
	const niceStep = (span: number) => {
		const rough = span / 6;
		const mag = Math.pow(10, Math.floor(Math.log10(rough)));
		const norm = rough / mag;
		if (norm <= 1.5) return mag;
		if (norm <= 3) return 2 * mag;
		if (norm <= 7) return 5 * mag;
		return 10 * mag;
	};
	const xStep = niceStep(xSpan);
	const yStep = niceStep(ySpan);

	const axisX = xMin <= 0 && xMax >= 0 ? toX(0) : ox;
	const axisY = yMin <= 0 && yMax >= 0 ? toY(0) : oy + plotH;

	// X grid & ticks
	for (let tx = Math.ceil(xMin / xStep) * xStep; tx <= xMax + 1e-9; tx += xStep) {
		const px = toX(tx);
		pushLine(`gx_${Math.round(tx * 100)}`, [[px, oy], [px, oy + plotH]], "muted", { width: 1, style: "dotted" });
		if (Math.abs(tx) > 1e-6) {
			const lbl = Number.isInteger(tx) ? String(tx) : tx.toFixed(1);
			skeletons.push(makeTextSkeleton(rawId("tx", stepId, `${widgetId}_x${lbl}`), px - 8, Math.min(oy + plotH + 4, axisY + 6), lbl, 12, "muted", baseData));
		}
	}
	// Y grid & ticks
	for (let ty = Math.ceil(yMin / yStep) * yStep; ty <= yMax + 1e-9; ty += yStep) {
		const py = toY(ty);
		pushLine(`gy_${Math.round(ty * 100)}`, [[ox, py], [ox + plotW, py]], "muted", { width: 1, style: "dotted" });
		if (Math.abs(ty) > 1e-6) {
			const lbl = Number.isInteger(ty) ? String(ty) : ty.toFixed(1);
			skeletons.push(makeTextSkeleton(rawId("ty", stepId, `${widgetId}_y${lbl}`), Math.max(box.x + 6, axisX - 30), py - 8, lbl, 12, "muted", baseData));
		}
	}

	// Main axes
	pushLine("xaxis", [[ox - 6, axisY], [ox + plotW + 10, axisY]], "ink", { type: "arrow", width: 2 });
	pushLine("yaxis", [[axisX, oy + plotH + 6], [axisX, oy - 10]], "ink", { type: "arrow", width: 2 });
	skeletons.push(makeTextSkeleton(rawId("axl", stepId, `${widgetId}_x`), ox + plotW + 8, axisY - 18, "x", 15, "ink", baseData));
	skeletons.push(makeTextSkeleton(rawId("ayl", stepId, `${widgetId}_y`), axisX + 8, oy - 16, "y", 15, "ink", baseData));

	// Compile curve functions
	const compiledCurves: Array<{ id: string; expr: string; label?: string; color: ColorRole; dashed: boolean; fn: (x: number) => number }> = [];
	for (let i = 0; i < curves.length; i++) {
		const c = curves[i]!;
		const expr = String(c.expr ?? "");
		try {
			const fn = compileMathExpression(expr);
			compiledCurves.push({
				id: typeof c.id === "string" ? c.id : `c${i + 1}`,
				expr,
				label: typeof c.label === "string" ? c.label : undefined,
				color: normalizeColorRole(c.color ?? (i === 0 ? "blue" : i === 1 ? "red" : "green")),
				dashed: Boolean(c.dashed),
				fn,
			});
		} catch {
			// Skip malformed curve expression without crashing the board
		}
	}

	// Integral shading (drawn behind curves)
	if (integral) {
		const target = compiledCurves.find((c) => c.id === integral.curveId) ?? compiledCurves[0];
		const from = Number(integral.from);
		const to = Number(integral.to);
		if (target && Number.isFinite(from) && Number.isFinite(to)) {
			const role = normalizeColorRole(integral.color ?? "green");
			const polyWorld = sampleIntegralPolygon(target.fn, from, to, 0, 64);
			if (polyWorld.length >= 3) {
				const polyPx = polyWorld.map(([wx, wy]) => [toX(wx), toY(Math.max(yMin, Math.min(yMax, wy)))] as [number, number]);
				skeletons.push(makePolygonSkeleton(rawId("int", stepId, widgetId), polyPx, role, baseData));
				const area = numericIntegral(target.fn, from, to);
				if (Number.isFinite(area)) {
					const midX = toX((from + to) / 2);
					const lbl = typeof integral.label === "string" ? integral.label : `S ≈ ${area.toFixed(2)}`;
					skeletons.push(makeTextSkeleton(rawId("intl", stepId, widgetId), midX - 28, axisY - 26, lbl, 14, role, baseData));
				}
			}
		}
	}

	// Curves with discontinuity splitting + asymptotes
	for (const curve of compiledCurves) {
		const { segments, asymptotesX } = sampleCurve(curve.fn, xMin, xMax, yMin, yMax, 220);
		for (const ax of asymptotesX) {
			const px = toX(ax);
			pushLine(`asym_${curve.id}_${Math.round(ax * 100)}`, [[px, oy], [px, oy + plotH]], "muted", { width: 1.5, style: "dashed" });
		}
		segments.forEach((seg, sIdx) => {
			const pts = seg.map(([wx, wy]) => [toX(wx), toY(wy)] as [number, number]);
			pushLine(`c_${curve.id}_${sIdx}`, pts, curve.color, { width: 2.5, style: curve.dashed ? "dashed" : "solid" });
		});
		if (curve.label && segments.length > 0) {
			const lastSeg = segments[segments.length - 1]!;
			const lastPt = lastSeg[lastSeg.length - 1]!;
			const sz = textSize(curve.label, 14);
			const lbox = placeLabelWithoutOverlap({ x: toX(lastPt[0]), y: toY(lastPt[1]) }, sz, obstacles, -Math.PI / 4, 8);
			obstacles.push(lbox);
			skeletons.push(makeTextSkeleton(rawId("cl", stepId, `${widgetId}_${curve.id}`), lbox.x, lbox.y, curve.label, 14, curve.color, baseData));
		}
	}

	// Tangent line (exact numerical derivative)
	if (tangent) {
		const target = compiledCurves.find((c) => c.id === tangent.curveId) ?? compiledCurves[0];
		const tx = Number(tangent.x);
		if (target && Number.isFinite(tx)) {
			const ty = target.fn(tx);
			const slope = numericDerivative(target.fn, tx);
			if (Number.isFinite(ty) && Number.isFinite(slope)) {
				const role = normalizeColorRole(tangent.color ?? "yellow");
				const dx = xSpan * 0.28;
				const ptsWorld: Array<[number, number]> = [
					[Math.max(xMin, tx - dx), ty - slope * (tx - Math.max(xMin, tx - dx))],
					[Math.min(xMax, tx + dx), ty + slope * (Math.min(xMax, tx + dx) - tx)],
				];
				const clipped = ptsWorld
					.map(([wx, wy]) => [toX(wx), toY(Math.max(yMin - ySpan * 0.1, Math.min(yMax + ySpan * 0.1, wy)))] as [number, number]);
				pushLine("tangent", clipped, role, { width: 2.5, style: "dashed" });
				const dotX = toX(tx);
				const dotY = toY(ty);
				skeletons.push({
					id: rawId("tdot", stepId, widgetId),
					type: "ellipse",
					x: dotX - 5,
					y: dotY - 5,
					width: 10,
					height: 10,
					roughness: 0,
					strokeWidth: 2,
					customData: { ...baseData, colorRole: role, fillRole: role },
				});
				const tLabel = typeof tangent.label === "string" ? tangent.label : `k = ${slope.toFixed(2)}`;
				const sz = textSize(tLabel, 14);
				const lbox = placeLabelWithoutOverlap({ x: dotX, y: dotY }, sz, obstacles, -Math.PI / 3, 12);
				obstacles.push(lbox);
				skeletons.push(makeTextSkeleton(rawId("tlbl", stepId, widgetId), lbox.x, lbox.y, tLabel, 14, role, baseData));
			}
		}
	}

	// Automatic numerical intersections
	if (showIntersections && compiledCurves.length >= 2) {
		for (let i = 0; i < compiledCurves.length; i++) {
			for (let j = i + 1; j < compiledCurves.length; j++) {
				const hits = findIntersections(compiledCurves[i]!.fn, compiledCurves[j]!.fn, xMin, xMax);
				hits.slice(0, 6).forEach((pt, idx) => {
					if (pt.y < yMin || pt.y > yMax) return;
					const px = toX(pt.x);
					const py = toY(pt.y);
					skeletons.push({
						id: rawId("ix", stepId, `${widgetId}_${i}_${j}_${idx}`),
						type: "ellipse",
						x: px - 5,
						y: py - 5,
						width: 10,
						height: 10,
						roughness: 0,
						strokeWidth: 2,
						customData: { ...baseData, colorRole: "yellow", fillRole: "yellow" },
					});
					const lbl = `(${pt.x.toFixed(2)}, ${pt.y.toFixed(2)})`;
					const sz = textSize(lbl, 12);
					const lbox = placeLabelWithoutOverlap({ x: px, y: py }, sz, obstacles, -Math.PI / 2, 10);
					obstacles.push(lbox);
					skeletons.push(makeTextSkeleton(rawId("ixl", stepId, `${widgetId}_${idx}`), lbox.x, lbox.y, lbl, 12, "yellow", baseData));
				});
			}
		}
	}

	// Explicit marked points
	points.forEach((p, idx) => {
		const wx = Number(p.x);
		if (!Number.isFinite(wx)) return;
		const curve = typeof p.curveId === "string" ? compiledCurves.find((c) => c.id === p.curveId) : compiledCurves[0];
		const wy = typeof p.y === "number" ? p.y : curve ? curve.fn(wx) : 0;
		if (!Number.isFinite(wy)) return;
		const px = toX(wx);
		const py = toY(wy);
		const role = normalizeColorRole(p.color ?? "yellow");
		skeletons.push({
			id: rawId("ptd", stepId, `${widgetId}_${idx}`),
			type: "ellipse",
			x: px - 5,
			y: py - 5,
			width: 10,
			height: 10,
			roughness: 0,
			strokeWidth: 2,
			customData: { ...baseData, colorRole: role, fillRole: role },
		});
		if (typeof p.label === "string" && p.label.trim()) {
			const sz = textSize(p.label, 13);
			const lbox = placeLabelWithoutOverlap({ x: px, y: py }, sz, obstacles, -Math.PI / 4, 10);
			obstacles.push(lbox);
			skeletons.push(makeTextSkeleton(rawId("ptl", stepId, `${widgetId}_${idx}`), lbox.x, lbox.y, p.label, 13, role, baseData));
		}
	});

	return { skeletons, animations, binding };
}

/** Deterministic equal-aspect physics Free-Body Diagram compiler (`sx === sy`). */
export function compilePhysicsFbdWidget(
	widgetId: string,
	stepId: string,
	box: RectBox,
	rawParams: Record<string, unknown>,
): WidgetCompileOutput {
	const surface = rawParams.surface === "incline" || rawParams.surface === "free" ? rawParams.surface : "horizontal";
	const inclineDeg = Math.max(5, Math.min(75, Number(rawParams.inclineDeg ?? 30)));
	const mu = typeof rawParams.mu === "number" ? rawParams.mu : undefined;
	const bodyLabel = typeof rawParams.bodyLabel === "string" ? rawParams.bodyLabel : "m";
	const title = typeof rawParams.title === "string" ? rawParams.title : undefined;
	const forces = (Array.isArray(rawParams.forces) ? rawParams.forces : []) as ForceVectorSpec[];

	const binding: ParametricBinding = {
		kind: "physics_fbd",
		widgetId,
		frameBox: { ...box },
		params: { ...rawParams, inclineDeg },
	};
	const baseData: Record<string, unknown> = {
		aiOwner: true,
		stepId,
		logicalId: widgetId,
		widgetGroup: widgetId,
		parametric: binding,
	};

	const skeletons: Array<Record<string, unknown>> = [];
	const animations: AnimationItem[] = [];
	const obstacles: RectBox[] = [];

	// Strictly equal aspect ratio (`sx === sy`)
	const side = Math.min(box.width, box.height - (title ? 30 : 0));
	const unit = side / 4.2; // 1 unit force vector length in pixels
	const cx = box.x + box.width / 2;
	const cy = box.y + (title ? 24 : 0) + (box.height - (title ? 24 : 0)) / 2;

	skeletons.push({
		id: rawId("fbg", stepId, widgetId),
		type: "rectangle",
		x: box.x,
		y: box.y,
		width: box.width,
		height: box.height,
		strokeWidth: 1,
		roughness: 0,
		roundness: { type: 3 },
		customData: { ...baseData, colorRole: "muted", fillRole: "ink", bgPanel: true },
	});
	if (title) {
		skeletons.push(makeTextSkeleton(rawId("ft", stepId, widgetId), box.x + 12, box.y + 8, title, 18, "yellow", baseData));
	}

	const thetaRad = surface === "incline" ? (inclineDeg * Math.PI) / 180 : 0;
	const blockW = unit * 0.9;
	const blockH = unit * 0.62;

	const pushLine = (
		sub: string,
		pts: Array<[number, number]>,
		role: ColorRole,
		opts: { type?: "line" | "arrow"; width?: number; style?: "solid" | "dashed" } = {},
	) => {
		const id = rawId("fb", stepId, `${widgetId}_${sub}`);
		skeletons.push(
			makeLinearSkeleton(id, opts.type ?? "line", pts, role, {
				strokeWidth: opts.width ?? 2,
				strokeStyle: opts.style ?? "solid",
				roughness: 0,
				customData: baseData,
			}),
		);
		animations.push({
			elementId: id,
			kind: "stroke",
			colorRole: role,
			points: pts,
			bbox: { x: box.x, y: box.y, width: box.width, height: box.height },
		});
	};

	// Surface (horizontal floor or incline wedge)
	if (surface === "horizontal") {
		const floorY = cy + blockH / 2 + 2;
		pushLine("floor", [[cx - unit * 1.6, floorY], [cx + unit * 1.6, floorY]], "muted", { width: 3 });
	} else if (surface === "incline") {
		// Incline slopes down to the right at `inclineDeg`
		const baseLen = unit * 1.8;
		const alongX = Math.cos(thetaRad);
		const alongY = Math.sin(thetaRad);
		const nx = Math.sin(thetaRad);
		const ny = -Math.cos(thetaRad);
		const contactX = cx - nx * (blockH / 2 + 2);
		const contactY = cy - ny * (blockH / 2 + 2);
		const pTop: [number, number] = [contactX - alongX * baseLen * 0.72, contactY - alongY * baseLen * 0.72];
		const pBot: [number, number] = [contactX + alongX * baseLen * 0.78, contactY + alongY * baseLen * 0.78];
		const pCorner: [number, number] = [pTop[0], pBot[1]];
		pushLine("wedge", [pTop, pBot, pCorner, pTop], "muted", { width: 2.5 });
		// Angle label at bottom-right vertex
		const angleText = `θ = ${Math.round(inclineDeg)}°`;
		skeletons.push(makeTextSkeleton(rawId("ang", stepId, widgetId), pBot[0] - 88, pBot[1] - 26, angleText, 14, "yellow", baseData));
	}

	// Block body (rotated rectangle outline via closed polyline when inclined so equal-aspect stays exact)
	const cosT = Math.cos(thetaRad);
	const sinT = Math.sin(thetaRad);
	const rotPt = (lx: number, ly: number): [number, number] => [cx + lx * cosT - ly * sinT, cy + lx * sinT + ly * cosT];
	const corners: Array<[number, number]> = [
		rotPt(-blockW / 2, -blockH / 2),
		rotPt(blockW / 2, -blockH / 2),
		rotPt(blockW / 2, blockH / 2),
		rotPt(-blockW / 2, blockH / 2),
		rotPt(-blockW / 2, -blockH / 2),
	];
	pushLine("body", corners, "ink", { width: 2.5 });
	obstacles.push({ x: cx - blockW / 2, y: cy - blockH / 2, width: blockW, height: blockH });

	const bodyTextSz = textSize(bodyLabel, 18);
	skeletons.push(makeTextSkeleton(rawId("bl", stepId, widgetId), cx - bodyTextSz.width / 2, cy - bodyTextSz.height / 2, bodyLabel, 18, "ink", baseData));
	if (mu !== undefined) {
		skeletons.push(makeTextSkeleton(rawId("mu", stepId, widgetId), box.x + box.width - 90, box.y + box.height - 28, `μ = ${mu.toFixed(2)}`, 14, "muted", baseData));
	}

	// Center of mass dot
	skeletons.push({
		id: rawId("com", stepId, widgetId),
		type: "ellipse",
		x: cx - 4,
		y: cy - 4,
		width: 8,
		height: 8,
		roughness: 0,
		strokeWidth: 2,
		customData: { ...baseData, colorRole: "yellow", fillRole: "yellow" },
	});

	// Draw force vectors + optional orthogonal decomposition
	for (const f of forces) {
		const angleRad = (f.angleDeg * Math.PI) / 180;
		const len = f.magnitude * unit;
		// Standard math convention: 0° = +x (right), +90° = +y (up on screen => -sin)
		const tipX = cx + Math.cos(angleRad) * len;
		const tipY = cy - Math.sin(angleRad) * len;
		const role = normalizeColorRole(f.color ?? "red");
		pushLine(`f_${f.id}`, [[cx, cy], [tipX, tipY]], role, { type: "arrow", width: 3 });

		const sz = textSize(f.label, 15);
		const lbox = placeLabelWithoutOverlap({ x: tipX, y: tipY }, sz, obstacles, Math.atan2(tipY - cy, tipX - cx), 10);
		obstacles.push(lbox);
		skeletons.push(makeTextSkeleton(rawId("fl", stepId, `${widgetId}_${f.id}`), lbox.x, lbox.y, f.label, 15, role, baseData));

		if (f.decompose) {
			const axisDeg = f.decomposeAngleDeg ?? (surface === "incline" ? -inclineDeg : 0);
			const axisRad = (axisDeg * Math.PI) / 180;
			// Unit vectors along slope & perpendicular (screen y-down)
			const ux = Math.cos(axisRad);
			const uy = -Math.sin(axisRad);
			const vx = -uy;
			const vy = ux;
			const fx = tipX - cx;
			const fy = tipY - cy;
			const compU = fx * ux + fy * uy;
			const compV = fx * vx + fy * vy;
			const endU: [number, number] = [cx + ux * compU, cy + uy * compU];
			const endV: [number, number] = [cx + vx * compV, cy + vy * compV];
			if (Math.abs(compU) > 10) {
				pushLine(`fu_${f.id}`, [[cx, cy], endU], "yellow", { type: "arrow", width: 2, style: "dashed" });
				pushLine(`fud_${f.id}`, [endU, [tipX, tipY]], "muted", { width: 1.2, style: "dashed" });
				const uLbl = surface === "incline" ? `${f.label} sinθ` : `${f.label}x`;
				const usz = textSize(uLbl, 13);
				const ub = placeLabelWithoutOverlap({ x: endU[0], y: endU[1] }, usz, obstacles, Math.atan2(uy, ux), 8);
				obstacles.push(ub);
				skeletons.push(makeTextSkeleton(rawId("ful", stepId, `${widgetId}_${f.id}`), ub.x, ub.y, uLbl, 13, "yellow", baseData));
			}
			if (Math.abs(compV) > 10) {
				pushLine(`fv_${f.id}`, [[cx, cy], endV], "blue", { type: "arrow", width: 2, style: "dashed" });
				pushLine(`fvd_${f.id}`, [endV, [tipX, tipY]], "muted", { width: 1.2, style: "dashed" });
				const vLbl = surface === "incline" ? `${f.label} cosθ` : `${f.label}y`;
				const vsz = textSize(vLbl, 13);
				const vb = placeLabelWithoutOverlap({ x: endV[0], y: endV[1] }, vsz, obstacles, Math.atan2(vy, vx), 8);
				obstacles.push(vb);
				skeletons.push(makeTextSkeleton(rawId("fvl", stepId, `${widgetId}_${f.id}`), vb.x, vb.y, vLbl, 13, "blue", baseData));
			}
		}
	}

	return { skeletons, animations, binding };
}

/** Deterministic equal-aspect plane geometry & vector compiler (`sx === sy`). */
export function compileGeometryFigWidget(
	widgetId: string,
	stepId: string,
	box: RectBox,
	rawParams: Record<string, unknown>,
): WidgetCompileOutput {
	const title = typeof rawParams.title === "string" ? rawParams.title : undefined;
	const explicitBounds = Array.isArray(rawParams.bounds) && rawParams.bounds.length === 4
		? (rawParams.bounds as [number, number, number, number])
		: undefined;
	const vertices = (Array.isArray(rawParams.vertices) ? rawParams.vertices : []) as Array<{ id: string; x: number; y: number; label?: string }>;
	const polygons = (Array.isArray(rawParams.polygons) ? rawParams.polygons : []) as GeometryPolygonSpec[];
	const segments = (Array.isArray(rawParams.segments) ? rawParams.segments : []) as Array<{ from: string; to: string; color?: ColorRole; dashed?: boolean; arrow?: boolean; label?: string }>;
	const vectors = (Array.isArray(rawParams.vectors) ? rawParams.vectors : []) as Array<{ id: string; from: [number, number]; to: [number, number]; label?: string; color?: ColorRole }>;
	const circles = (Array.isArray(rawParams.circles) ? rawParams.circles : []) as Array<{ cx: number; cy: number; r: number; color?: ColorRole; dashed?: boolean; label?: string }>;
	const rightAngles = (Array.isArray(rawParams.rightAngles) ? rawParams.rightAngles : []) as Array<{ vertex: string; a: string; b: string }>;
	const altitudes = (Array.isArray(rawParams.altitudes) ? rawParams.altitudes : []) as Array<{ from: string; toA: string; toB: string; label?: string; color?: ColorRole }>;

	const vMap = new Map(vertices.map((v) => [v.id, v]));
	const resolvePolyPt = (pt: [number, number] | string): [number, number] | null => {
		if (typeof pt === "string") {
			const v = vMap.get(pt);
			return v ? [v.x, v.y] : null;
		}
		return pt;
	};

	// Compute world bounding box
	let minX = explicitBounds ? explicitBounds[0] : Infinity;
	let minY = explicitBounds ? explicitBounds[1] : Infinity;
	let maxX = explicitBounds ? explicitBounds[2] : -Infinity;
	let maxY = explicitBounds ? explicitBounds[3] : -Infinity;
	const expand = (x: number, y: number) => {
		if (explicitBounds) return;
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	};
	for (const v of vertices) expand(v.x, v.y);
	for (const p of polygons) {
		for (const rawPt of p.points) {
			const pt = resolvePolyPt(rawPt);
			if (pt) expand(pt[0], pt[1]);
		}
	}
	for (const vec of vectors) {
		expand(vec.from[0], vec.from[1]);
		expand(vec.to[0], vec.to[1]);
	}
	for (const c of circles) {
		expand(c.cx - c.r, c.cy - c.r);
		expand(c.cx + c.r, c.cy + c.r);
	}
	if (!Number.isFinite(minX)) {
		minX = 0;
		minY = 0;
		maxX = 10;
		maxY = 10;
	}
	const spanX = Math.max(1e-3, maxX - minX);
	const spanY = Math.max(1e-3, maxY - minY);
	const pad = 42;
	const topPad = title ? 48 : pad;
	const scale = Math.min((box.width - pad * 2) / spanX, (box.height - topPad - pad) / spanY);
	const cxWorld = (minX + maxX) / 2;
	const cyWorld = (minY + maxY) / 2;
	const cxPx = box.x + box.width / 2;
	const cyPx = box.y + topPad + (box.height - topPad - pad) / 2;
	const toX = (x: number) => cxPx + (x - cxWorld) * scale;
	const toY = (y: number) => cyPx - (y - cyWorld) * scale;

	const binding: ParametricBinding = {
		kind: "geometry_fig",
		widgetId,
		frameBox: { ...box },
		params: { ...rawParams },
	};
	const baseData: Record<string, unknown> = {
		aiOwner: true,
		stepId,
		logicalId: widgetId,
		widgetGroup: widgetId,
		parametric: binding,
	};
	const skeletons: Array<Record<string, unknown>> = [];
	const animations: AnimationItem[] = [];

	skeletons.push({
		id: rawId("gbg", stepId, widgetId),
		type: "rectangle",
		x: box.x,
		y: box.y,
		width: box.width,
		height: box.height,
		strokeWidth: 1,
		roughness: 0,
		roundness: { type: 3 },
		customData: { ...baseData, colorRole: "muted", fillRole: "ink", bgPanel: true },
	});
	if (title) {
		skeletons.push(makeTextSkeleton(rawId("gt", stepId, widgetId), box.x + 12, box.y + 8, title, 18, "yellow", baseData));
	}

	// Render shaded polygons behind edges & vertices
	for (let i = 0; i < polygons.length; i++) {
		const p = polygons[i]!;
		const worldPts = p.points.map(resolvePolyPt).filter((pt): pt is [number, number] => pt !== null);
		if (worldPts.length < 3) continue;
		const pxPts = worldPts.map(([wx, wy]) => [toX(wx), toY(wy)] as [number, number]);
		const role = normalizeColorRole(p.color ?? "blue");
		const fillRole = normalizeColorRole(p.fill ?? role);
		const pid = rawId("gp", stepId, `${widgetId}_${p.id ?? i}`);
		skeletons.push(
			makePolygonSkeleton(pid, pxPts, role, baseData, {
				fillRole,
				strokeWidth: 2,
				strokeStyle: p.dashed ? "dashed" : "solid",
				opacity: 90,
			}),
		);
		animations.push({
			elementId: pid,
			kind: "stroke",
			colorRole: role,
			points: [...pxPts, pxPts[0]!],
			bbox: { ...box },
		});
		if (p.label) {
			const [lcx, lcy] = polygonCentroid(pxPts);
			const sz = textSize(p.label, 14);
			skeletons.push(makeTextSkeleton(rawId("gpl", stepId, `${widgetId}_${i}`), lcx - sz.width / 2, lcy - sz.height / 2, p.label, 14, "ink", baseData));
		}
	}

	const pushLine = (sub: string, pts: Array<[number, number]>, role: ColorRole, opts: { arrow?: boolean; dashed?: boolean; width?: number } = {}) => {
		const id = rawId("gl", stepId, `${widgetId}_${sub}`);
		skeletons.push(
			makeLinearSkeleton(id, opts.arrow ? "arrow" : "line", pts, role, {
				strokeWidth: opts.width ?? 2.2,
				strokeStyle: opts.dashed ? "dashed" : "solid",
				roughness: 0,
				customData: baseData,
			}),
		);
		animations.push({ elementId: id, kind: "stroke", colorRole: role, points: pts, bbox: { ...box } });
	};

	for (let i = 0; i < circles.length; i++) {
		const c = circles[i]!;
		const rPx = c.r * scale;
		const role = normalizeColorRole(c.color ?? "blue");
		skeletons.push({
			id: rawId("gc", stepId, `${widgetId}_${i}`),
			type: "ellipse",
			x: toX(c.cx) - rPx,
			y: toY(c.cy) - rPx,
			width: rPx * 2,
			height: rPx * 2,
			strokeWidth: 2,
			strokeStyle: c.dashed ? "dashed" : "solid",
			roughness: 0,
			customData: { ...baseData, colorRole: role },
		});
		if (c.label) {
			skeletons.push(makeTextSkeleton(rawId("gcl", stepId, `${widgetId}_${i}`), toX(c.cx) - 18, toY(c.cy) - rPx - 24, c.label, 14, role, baseData));
		}
	}

	for (let i = 0; i < segments.length; i++) {
		const s = segments[i]!;
		const a = vMap.get(s.from);
		const b = vMap.get(s.to);
		if (!a || !b) continue;
		const role = normalizeColorRole(s.color ?? "ink");
		pushLine(`s${i}`, [[toX(a.x), toY(a.y)], [toX(b.x), toY(b.y)]], role, { arrow: s.arrow, dashed: s.dashed });
		if (s.label) {
			skeletons.push(makeTextSkeleton(rawId("sl", stepId, `${widgetId}_${i}`), (toX(a.x) + toX(b.x)) / 2 - 12, (toY(a.y) + toY(b.y)) / 2 - 22, s.label, 14, role, baseData));
		}
	}

	for (const alt of altitudes) {
		const p = vMap.get(alt.from);
		const a = vMap.get(alt.toA);
		const b = vMap.get(alt.toB);
		if (!p || !a || !b) continue;
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const len2 = dx * dx + dy * dy;
		if (len2 < 1e-8) continue;
		const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
		const fx = a.x + t * dx;
		const fy = a.y + t * dy;
		const role = normalizeColorRole(alt.color ?? "yellow");
		pushLine(`alt_${alt.from}`, [[toX(p.x), toY(p.y)], [toX(fx), toY(fy)]], role, { dashed: true, width: 2 });
		if (alt.label) {
			skeletons.push(makeTextSkeleton(rawId("altl", stepId, alt.from), (toX(p.x) + toX(fx)) / 2 + 6, (toY(p.y) + toY(fy)) / 2 - 10, alt.label, 14, role, baseData));
		}
	}

	for (const ra of rightAngles) {
		const v = vMap.get(ra.vertex);
		const a = vMap.get(ra.a);
		const b = vMap.get(ra.b);
		if (!v || !a || !b) continue;
		const vx = toX(v.x);
		const vy = toY(v.y);
		const ua = Math.hypot(toX(a.x) - vx, toY(a.y) - vy) || 1;
		const ub = Math.hypot(toX(b.x) - vx, toY(b.y) - vy) || 1;
		const sz = 14;
		const ax = ((toX(a.x) - vx) / ua) * sz;
		const ay = ((toY(a.y) - vy) / ua) * sz;
		const bx = ((toX(b.x) - vx) / ub) * sz;
		const by = ((toY(b.y) - vy) / ub) * sz;
		pushLine(`ra_${ra.vertex}`, [[vx + ax, vy + ay], [vx + ax + bx, vy + ay + by], [vx + bx, vy + by]], "yellow", { width: 1.5 });
	}

	for (const vec of vectors) {
		const role = normalizeColorRole(vec.color ?? "blue");
		const p1: [number, number] = [toX(vec.from[0]), toY(vec.from[1])];
		const p2: [number, number] = [toX(vec.to[0]), toY(vec.to[1])];
		pushLine(`v_${vec.id}`, [p1, p2], role, { arrow: true, width: 2.8 });
		if (vec.label) {
			skeletons.push(makeTextSkeleton(rawId("vl", stepId, `${widgetId}_${vec.id}`), (p1[0] + p2[0]) / 2 + 8, (p1[1] + p2[1]) / 2 - 20, vec.label, 15, role, baseData));
		}
	}

	for (const v of vertices) {
		const px = toX(v.x);
		const py = toY(v.y);
		skeletons.push({
			id: rawId("gv", stepId, `${widgetId}_${v.id}`),
			type: "ellipse",
			x: px - 4,
			y: py - 4,
			width: 8,
			height: 8,
			roughness: 0,
			strokeWidth: 2,
			customData: { ...baseData, colorRole: "yellow", fillRole: "yellow" },
		});
		const lbl = v.label ?? v.id;
		skeletons.push(makeTextSkeleton(rawId("gvl", stepId, `${widgetId}_${v.id}`), px + 8, py - 22, lbl, 15, "ink", baseData));
	}

	return { skeletons, animations, binding };
}

/**
 * Deterministic Manim-style geometric proof animation compiler (`sx === sy`).
 * Converts world-space guides & rigid-body actors (translate/rotate/scale/morph/fade)
 * into canvas-pixel `manim_actor` keyframes + final resting Excalidraw vector elements.
 */
export function compileAnimateFigWidget(
	widgetId: string,
	stepId: string,
	box: RectBox,
	rawParams: Record<string, unknown>,
): WidgetCompileOutput {
	const title = typeof rawParams.title === "string" ? rawParams.title : undefined;
	const explicitBounds = Array.isArray(rawParams.bounds) && rawParams.bounds.length === 4
		? (rawParams.bounds as [number, number, number, number])
		: undefined;
	const guides = (Array.isArray(rawParams.guides) ? rawParams.guides : []) as AnimateGuideSpec[];
	const actors = (Array.isArray(rawParams.actors) ? rawParams.actors : []) as AnimateActorSpec[];

	// Compute equal-aspect world bounding box spanning BOTH start and end states
	let minX = explicitBounds ? explicitBounds[0] : Infinity;
	let minY = explicitBounds ? explicitBounds[1] : Infinity;
	let maxX = explicitBounds ? explicitBounds[2] : -Infinity;
	let maxY = explicitBounds ? explicitBounds[3] : -Infinity;
	const expand = (x: number, y: number) => {
		if (explicitBounds || !Number.isFinite(x) || !Number.isFinite(y)) return;
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	};

	for (const g of guides) {
		for (const [x, y] of g.points) expand(x, y);
	}
	for (const a of actors) {
		const actorKind = a.kind ?? (Array.isArray(a.points) ? "polygon" : a.from && a.to ? "vector" : a.cx !== undefined ? "circle" : "polygon");
		if (actorKind === "polygon" && a.points) {
			for (const [x, y] of a.points) expand(x, y);
			if (a.toPoints) {
				for (const [x, y] of a.toPoints) expand(x, y);
			} else if (a.translate || a.rotateDeg || a.scale) {
				const piv = a.pivot ?? polygonCentroid(a.points);
				const tr: [number, number] = a.translate ?? [0, 0];
				const rad = ((a.rotateDeg ?? 0) * Math.PI) / 180;
				const sc = a.scale ?? 1;
				for (const pt of a.points) {
					const [nx, ny] = transformPoint2d(pt, piv, tr, rad, sc);
					expand(nx, ny);
				}
			}
		} else if (actorKind === "vector" && a.from && a.to) {
			expand(a.from[0], a.from[1]);
			expand(a.to[0], a.to[1]);
			const tr = a.translate ?? [0, 0];
			const f2 = a.toFrom ?? [a.from[0] + tr[0], a.from[1] + tr[1]];
			const t2 = a.toTo ?? [a.to[0] + tr[0], a.to[1] + tr[1]];
			expand(f2[0], f2[1]);
			expand(t2[0], t2[1]);
		} else if (actorKind === "circle" && a.cx !== undefined && a.cy !== undefined && a.r !== undefined) {
			expand(a.cx - a.r, a.cy - a.r);
			expand(a.cx + a.r, a.cy + a.r);
			const cx2 = a.toCx ?? a.cx;
			const cy2 = a.toCy ?? a.cy;
			const r2 = a.toR ?? a.r;
			expand(cx2 - r2, cy2 - r2);
			expand(cx2 + r2, cy2 + r2);
		}
	}

	if (!Number.isFinite(minX)) {
		minX = 0;
		minY = 0;
		maxX = 10;
		maxY = 10;
	}
	const spanX = Math.max(1e-3, maxX - minX);
	const spanY = Math.max(1e-3, maxY - minY);
	const pad = 38;
	const topPad = title ? 48 : pad;
	const scale = Math.min((box.width - pad * 2) / spanX, (box.height - topPad - pad) / spanY);
	const cxWorld = (minX + maxX) / 2;
	const cyWorld = (minY + maxY) / 2;
	const cxPx = box.x + box.width / 2;
	const cyPx = box.y + topPad + (box.height - topPad - pad) / 2;
	const toX = (x: number) => cxPx + (x - cxWorld) * scale;
	const toY = (y: number) => cyPx - (y - cyWorld) * scale;

	const binding: ParametricBinding = {
		kind: "animate_fig",
		widgetId,
		frameBox: { ...box },
		params: { ...rawParams },
	};
	const baseData: Record<string, unknown> = {
		aiOwner: true,
		stepId,
		logicalId: widgetId,
		widgetGroup: widgetId,
		parametric: binding,
	};
	const skeletons: Array<Record<string, unknown>> = [];
	const animations: AnimationItem[] = [];

	// Subtle stage background panel
	skeletons.push({
		id: rawId("abg", stepId, widgetId),
		type: "rectangle",
		x: box.x,
		y: box.y,
		width: box.width,
		height: box.height,
		strokeWidth: 1,
		roughness: 0,
		roundness: { type: 3 },
		customData: { ...baseData, colorRole: "muted", fillRole: "ink", bgPanel: true },
	});
	if (title) {
		skeletons.push(makeTextSkeleton(rawId("at", stepId, widgetId), box.x + 12, box.y + 8, title, 18, "yellow", baseData));
	}

	// Static reference guides (e.g. outer (a+b) x (a+b) bounding square)
	const stageGuides: Array<{ points: Array<[number, number]>; dashed?: boolean; colorRole: ColorRole; label?: string }> = [];
	for (let i = 0; i < guides.length; i++) {
		const g = guides[i]!;
		const pxPts = g.points.map(([wx, wy]) => [toX(wx), toY(wy)] as [number, number]);
		const closedPts = g.closed ? [...pxPts, pxPts[0]!] : pxPts;
		const role = normalizeColorRole(g.color ?? "muted");
		const dashed = g.dashed !== false;
		const gid = rawId("agd", stepId, `${widgetId}_${i}`);
		stageGuides.push({
			points: closedPts,
			dashed,
			colorRole: role,
			...(g.label ? { label: g.label } : {}),
		});
		skeletons.push(
			makeLinearSkeleton(gid, "line", closedPts, role, {
				strokeWidth: 1.8,
				strokeStyle: dashed ? "dashed" : "solid",
				roughness: 0,
				customData: baseData,
			}),
		);
		if (g.label && pxPts.length > 0) {
			const [lx, ly] = polygonCentroid(pxPts);
			const sz = textSize(g.label, 14);
			skeletons.push(makeTextSkeleton(rawId("agdl", stepId, `${widgetId}_${i}`), lx - sz.width / 2, ly - sz.height / 2, g.label, 14, role, baseData));
		}
	}

	// Keep stage chrome, title, and outer guides visible on overlay throughout morph animations
	animations.push({
		elementId: rawId("astg", stepId, widgetId),
		kind: "manim_stage",
		colorRole: "muted",
		bbox: { ...box },
		stage: {
			...(title ? { title } : {}),
			guides: stageGuides,
		},
	});

	// Animated rigid-body / morph / fade actors
	for (let i = 0; i < actors.length; i++) {
		const a = actors[i]!;
		const actorKind = a.kind ?? (Array.isArray(a.points) ? "polygon" : a.from && a.to ? "vector" : a.cx !== undefined ? "circle" : "polygon");
		const role = normalizeColorRole(a.color ?? "blue");
		const fillRole = a.fill ? normalizeColorRole(a.fill) : role;
		const startT = Math.max(0, Math.min(1, a.startT ?? 0));
		const endT = Math.max(Math.min(1, startT + 0.08), Math.min(1, a.endT ?? 1));
		const appear = a.appear ?? "fade";
		const aid = rawId("act", stepId, `${widgetId}_${a.id}`);

		if (actorKind === "polygon" && a.points && a.points.length >= 3) {
			const fromPoints = a.points.map(([wx, wy]) => [toX(wx), toY(wy)] as [number, number]);
			const centroidPx = polygonCentroid(fromPoints);
			const pivotPx: [number, number] = a.pivot ? [toX(a.pivot[0]), toY(a.pivot[1])] : centroidPx;
			const translatePx: [number, number] = a.translate ? [a.translate[0] * scale, -a.translate[1] * scale] : [0, 0];
			// Screen Y-down flips math CCW angle sign
			const rotateRad = a.rotateDeg ? (-a.rotateDeg * Math.PI) / 180 : 0;
			const scaleTo = a.scale ?? 1;
			const toPointsPx = a.toPoints && a.toPoints.length === fromPoints.length
				? a.toPoints.map(([wx, wy]) => [toX(wx), toY(wy)] as [number, number])
				: undefined;
			const finalPoints = toPointsPx ?? fromPoints.map((pt) => transformPoint2d(pt, pivotPx, translatePx, rotateRad, scaleTo));

			const actorData: AnimatedShapeActor = {
				id: a.id,
				kind: "polygon",
				colorRole: role,
				fillRole,
				...(a.label ? { label: a.label } : {}),
				...(a.toLabel ? { toLabel: a.toLabel } : {}),
				fromPoints,
				...(toPointsPx ? { toPoints: toPointsPx } : {}),
				translatePx,
				rotateRad,
				pivotPx,
				...(a.scaleFrom !== undefined ? { scaleFrom: a.scaleFrom } : {}),
				scaleTo,
				appear,
				...(a.fadeOut ? { fadeOut: true } : {}),
				startT,
				endT,
			};
			animations.push({
				elementId: aid,
				kind: "manim_actor",
				colorRole: role,
				bbox: { ...box },
				actor: actorData,
			});

			if (!a.fadeOut) {
				skeletons.push(
					makePolygonSkeleton(aid, finalPoints, role, baseData, {
						fillRole,
						strokeWidth: 2,
						opacity: 90,
					}),
				);
				const restLabel = a.toLabel ?? a.label;
				if (restLabel) {
					const [lcx, lcy] = polygonCentroid(finalPoints);
					const sz = textSize(restLabel, 14);
					skeletons.push(makeTextSkeleton(rawId("actl", stepId, `${widgetId}_${a.id}`), lcx - sz.width / 2, lcy - sz.height / 2, restLabel, 14, "ink", baseData));
				}
			}
		} else if (actorKind === "vector" && a.from && a.to) {
			const f1: [number, number] = [toX(a.from[0]), toY(a.from[1])];
			const t1: [number, number] = [toX(a.to[0]), toY(a.to[1])];
			const tr = a.translate ?? [0, 0];
			const f2: [number, number] = a.toFrom ? [toX(a.toFrom[0]), toY(a.toFrom[1])] : [f1[0] + tr[0] * scale, f1[1] - tr[1] * scale];
			const t2: [number, number] = a.toTo ? [toX(a.toTo[0]), toY(a.toTo[1])] : [t1[0] + tr[0] * scale, t1[1] - tr[1] * scale];

			animations.push({
				elementId: aid,
				kind: "manim_actor",
				colorRole: role,
				bbox: { ...box },
				actor: {
					id: a.id,
					kind: "vector",
					colorRole: role,
					...(a.label ? { label: a.label } : {}),
					...(a.toLabel ? { toLabel: a.toLabel } : {}),
					fromVec: [f1, t1],
					toVec: [f2, t2],
					appear,
					...(a.fadeOut ? { fadeOut: true } : {}),
					startT,
					endT,
				},
			});

			if (!a.fadeOut) {
				skeletons.push(
					makeLinearSkeleton(aid, "arrow", [f2, t2], role, {
						strokeWidth: 2.8,
						roughness: 0,
						customData: baseData,
					}),
				);
				const restLabel = a.toLabel ?? a.label;
				if (restLabel) {
					skeletons.push(makeTextSkeleton(rawId("actl", stepId, `${widgetId}_${a.id}`), (f2[0] + t2[0]) / 2 + 8, (f2[1] + t2[1]) / 2 - 20, restLabel, 14, role, baseData));
				}
			}
		} else if (actorKind === "circle" && a.cx !== undefined && a.cy !== undefined && a.r !== undefined) {
			const c1 = { cx: toX(a.cx), cy: toY(a.cy), r: Math.max(4, a.r * scale) };
			const c2 = {
				cx: toX(a.toCx ?? a.cx),
				cy: toY(a.toCy ?? a.cy),
				r: Math.max(4, (a.toR ?? a.r) * scale),
			};
			animations.push({
				elementId: aid,
				kind: "manim_actor",
				colorRole: role,
				bbox: { ...box },
				actor: {
					id: a.id,
					kind: "circle",
					colorRole: role,
					fillRole,
					...(a.label ? { label: a.label } : {}),
					...(a.toLabel ? { toLabel: a.toLabel } : {}),
					fromCircle: c1,
					toCircle: c2,
					appear,
					...(a.fadeOut ? { fadeOut: true } : {}),
					startT,
					endT,
				},
			});
			if (!a.fadeOut) {
				skeletons.push({
					id: aid,
					type: "ellipse",
					x: c2.cx - c2.r,
					y: c2.cy - c2.r,
					width: c2.r * 2,
					height: c2.r * 2,
					strokeWidth: 2,
					roughness: 0,
					customData: { ...baseData, colorRole: role, fillRole },
				});
				const restLabel = a.toLabel ?? a.label;
				if (restLabel) {
					const sz = textSize(restLabel, 14);
					skeletons.push(makeTextSkeleton(rawId("actl", stepId, `${widgetId}_${a.id}`), c2.cx - sz.width / 2, c2.cy - sz.height / 2, restLabel, 14, "ink", baseData));
				}
			}
		}
	}

	return { skeletons, animations, binding };
}

export function recomputeParametricWidget(
	binding: ParametricBinding,
	nextParams: Record<string, unknown>,
	stepId = "live_param",
): WidgetCompileOutput {
	const merged = { ...binding.params, ...nextParams };
	const normalized = normalizeOp({ ...merged, op: binding.kind, id: binding.widgetId });
	const cleanParams = (normalized ?? merged) as Record<string, unknown>;
	if (binding.kind === "plot_2d") {
		return compilePlot2dWidget(binding.widgetId, stepId, binding.frameBox, cleanParams);
	}
	if (binding.kind === "physics_fbd") {
		return compilePhysicsFbdWidget(binding.widgetId, stepId, binding.frameBox, cleanParams);
	}
	if (binding.kind === "animate_fig") {
		return compileAnimateFigWidget(binding.widgetId, stepId, binding.frameBox, cleanParams);
	}
	return compileGeometryFigWidget(binding.widgetId, stepId, binding.frameBox, cleanParams);
}

/** Main entry: compile a normalized `RawBoardStep` into deterministic Excalidraw skeletons. */
export function compileBoardStep(
	rawStep: RawBoardStep,
	state: CompilerState,
	measureFormula: (latex: string, display: boolean, fontSize: number) => FormulaMeasurement,
	source: "teacher" | "standalone",
): CompiledStep {
	const seq = state.nextSeq++;
	const stepId = rawStep.id ?? `step_${seq}`;
	const skeletons: Array<Record<string, unknown>> = [];
	const eraseIds: string[] = [];
	const mathAssets: CompiledMathAsset[] = [];
	const animations: AnimationItem[] = [];
	const parametricWidgets: ParametricBinding[] = [];
	const dependencies: CompiledStep["dependencies"] = [];
	const focusIds: string[] = [];

	// If first op is not a frame and we have none yet, create Frame 1 automatically
	const firstOp = rawStep.ops[0];
	let { frame, created: initialFrameCreated } = ensureFrame(
		state,
		firstOp?.op === "frame" ? { id: firstOp.id, title: firstOp.title, place: firstOp.place, width: firstOp.width, height: firstOp.height } : undefined,
	);

	const emitFrameChrome = (f: FrameLayout) => {
		const frameElId = rawId("frm", stepId, f.id);
		skeletons.push({
			id: frameElId,
			type: "rectangle",
			x: f.x,
			y: f.y,
			width: f.width,
			height: f.height,
			strokeWidth: 1.5,
			strokeStyle: "solid",
			roundness: { type: 3 },
			roughness: 1,
			customData: { aiOwner: true, stepId, logicalId: f.id, colorRole: "muted", fillRole: "frame", isFrameBox: true },
		});
		const titleId = rawId("ftt", stepId, f.id);
		skeletons.push(makeTextSkeleton(titleId, f.x + 24, f.y + 16, f.title, 22, "yellow", { aiOwner: true, stepId, logicalId: `${f.id}_title` }));
		state.elementBoxes.set(f.id, { x: f.x, y: f.y, width: f.width, height: f.height, type: "rectangle" });
		focusIds.push(f.id);
	};

	if (initialFrameCreated) emitFrameChrome(frame);

	const registerBox = (logicalId: string, box: TypedBox) => {
		state.elementBoxes.set(logicalId, box);
		focusIds.push(logicalId);
	};

	const startYFor = (op: { below?: string }, f: FrameLayout): number => {
		if (op.below && state.elementBoxes.has(op.below)) {
			const b = state.elementBoxes.get(op.below)!;
			return b.y + b.height + ITEM_GAP_Y;
		}
		return f.cursorY;
	};

	const compileSingle = (op: BoardOp) => {
		switch (op.op) {
			case "frame": {
				const res = ensureFrame(state, { id: op.id, title: op.title, place: op.place, width: op.width, height: op.height });
				frame = res.frame;
				if (res.created) emitFrameChrome(frame);
				break;
			}
			case "heading": {
				const role = normalizeColorRole(op.color ?? "yellow");
				const sz = textSize(op.text, 24);
				const x = frame.x + PAD_X;
				const y = frame.cursorY;
				const id = rawId("hd", stepId, op.id);
				skeletons.push(makeTextSkeleton(id, x, y, op.text, 24, role, { aiOwner: true, stepId, logicalId: op.id }));
				animations.push({ elementId: id, kind: "text", colorRole: role, bbox: { x, y, width: sz.width, height: sz.height } });
				registerBox(op.id, { x, y, width: sz.width, height: sz.height, type: "text" });
				frame.cursorY = y + sz.height + 12;
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "note": {
				const role = normalizeColorRole(op.color ?? "ink");
				const maxW = Math.min(op.width ?? frame.width - PAD_X * 2, frame.width - PAD_X * 2);
				const sz = textSize(op.text, 19);
				const x = frame.x + PAD_X;
				const y = startYFor(op, frame);
				const h = Math.max(sz.height, Math.ceil(sz.width / Math.max(120, maxW)) * 25);
				const id = rawId("nt", stepId, op.id);
				skeletons.push(makeTextSkeleton(id, x, y, op.text, 19, role, { aiOwner: true, stepId, logicalId: op.id }));
				animations.push({ elementId: id, kind: "text", colorRole: role, bbox: { x, y, width: Math.min(sz.width, maxW), height: h } });
				registerBox(op.id, { x, y, width: Math.min(sz.width, maxW), height: h, type: "text" });
				frame.cursorY = Math.max(frame.cursorY, y + h + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "formula": {
				const role = normalizeColorRole(op.color ?? (op.box ? "yellow" : "ink"));
				const measured = measureFormula(op.latex, op.display !== false, op.fontSize ?? 28);
				const padBox = op.box ? 14 : 0;
				const maxAllowedW = frame.width - PAD_X * 2 - padBox * 2 - (op.tag ? 64 : 0);
				const scale = measured.widthPx > maxAllowedW ? maxAllowedW / measured.widthPx : 1;
				const w = Math.max(24, Math.round(measured.widthPx * scale));
				const h = Math.max(20, Math.round(measured.heightPx * scale));
				const x = frame.x + PAD_X + padBox;
				const y = startYFor(op, frame) + padBox;

				const imgId = rawId("eq", stepId, op.id);
				mathAssets.push({
					hash: measured.hash,
					svg: measured.svg,
					widthPx: measured.widthPx,
					heightPx: measured.heightPx,
					latex: measured.latex,
					display: measured.display,
					colorRole: role,
				});
				if (op.box) {
					skeletons.push({
						id: rawId("eqb", stepId, op.id),
						type: "rectangle",
						x: x - padBox,
						y: y - padBox,
						width: w + padBox * 2,
						height: h + padBox * 2,
						strokeWidth: 2,
						roundness: { type: 3 },
						roughness: 1,
						customData: { aiOwner: true, stepId, logicalId: `${op.id}_box`, colorRole: role, fillRole: role },
					});
				}
				skeletons.push({
					id: imgId,
					type: "image",
					x,
					y,
					width: w,
					height: h,
					fileId: `tex_${measured.hash}_chalk`,
					scale: [1, 1],
					status: "saved",
					customData: {
						aiOwner: true,
						stepId,
						logicalId: op.id,
						latex: measured.latex,
						mathHash: measured.hash,
						colorRole: role,
						...(op.dependsOn?.length ? { dependsOn: op.dependsOn } : {}),
						...(op.reason ? { reason: op.reason } : {}),
					},
				});
				if (op.tag) {
					skeletons.push(makeTextSkeleton(rawId("eqt", stepId, op.id), frame.x + frame.width - PAD_X - 48, y + Math.max(0, h / 2 - 11), op.tag, 17, "muted", { aiOwner: true, stepId, logicalId: `${op.id}_tag` }));
				}
				if (op.dependsOn?.length) {
					dependencies.push({ id: op.id, dependsOn: op.dependsOn, ...(op.reason ? { reason: op.reason } : {}) });
				}
				const bbox: RectBox = { x: x - padBox, y: y - padBox, width: w + padBox * 2, height: h + padBox * 2 };
				animations.push({
					elementId: imgId,
					kind: "formula",
					colorRole: role,
					bbox,
					latex: measured.latex,
					mathHash: measured.hash,
				});
				registerBox(op.id, { ...bbox, type: "rectangle" });
				frame.cursorY = Math.max(frame.cursorY, bbox.y + bbox.height + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "card": {
				const role = normalizeColorRole(op.color ?? "blue");
				const sz = textSize(op.text, 18);
				const w = Math.max(140, op.width ?? Math.min(frame.width - PAD_X * 2, sz.width + 44));
				const h = Math.max(58, sz.height + 28);
				let x = frame.x + PAD_X;
				let y = startYFor(op, frame);
				if (op.rightOf && state.elementBoxes.has(op.rightOf)) {
					const left = state.elementBoxes.get(op.rightOf)!;
					x = left.x + left.width + 52;
					y = left.y;
				}
				const cid = rawId("cd", stepId, op.id);
				skeletons.push({
					id: cid,
					type: "rectangle",
					x,
					y,
					width: w,
					height: h,
					strokeWidth: 2,
					roundness: { type: 3 },
					roughness: 1,
					label: { text: op.text, fontSize: 18 },
					customData: { aiOwner: true, stepId, logicalId: op.id, colorRole: role, fillRole: role },
				});
				animations.push({ elementId: cid, kind: "text", colorRole: role, bbox: { x, y, width: w, height: h } });
				registerBox(op.id, { x, y, width: w, height: h, type: "rectangle" });
				frame.cursorY = Math.max(frame.cursorY, y + h + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "connect": {
				const a = state.elementBoxes.get(op.fromId);
				const b = state.elementBoxes.get(op.toId);
				if (!a || !b) break;
				const role = normalizeColorRole(op.color ?? "blue");
				const p1 = boundaryPoint(a, centerOf(b), 6);
				const p2 = boundaryPoint(b, centerOf(a), 6);
				const aid = rawId("cn", stepId, op.id);
				skeletons.push(
					makeLinearSkeleton(aid, "arrow", [[p1.x, p1.y], [p2.x, p2.y]], role, {
						strokeWidth: 2.2,
						strokeStyle: op.dashed ? "dashed" : "solid",
						roughness: 1,
						...(op.label ? { label: op.label } : {}),
						customData: { aiOwner: true, stepId, logicalId: op.id },
					}),
				);
				animations.push({
					elementId: aid,
					kind: "stroke",
					colorRole: role,
					points: [[p1.x, p1.y], [p2.x, p2.y]],
					bbox: { x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y), width: Math.abs(p2.x - p1.x), height: Math.abs(p2.y - p1.y) },
				});
				break;
			}
			case "highlight": {
				const target = state.elementBoxes.get(op.targetId);
				if (!target) break;
				const role = normalizeColorRole(op.color ?? (op.diagnostic ? "green" : "yellow"));
				const pad = 10;
				const hbox: RectBox = { x: target.x - pad, y: target.y - pad, width: target.width + pad * 2, height: target.height + pad * 2 };
				const hid = rawId("hl", stepId, op.id ?? op.targetId);
				animations.push({
					elementId: hid,
					kind: "highlight",
					colorRole: role,
					style: op.style,
					bbox: hbox,
					ephemeral: Boolean(op.ephemeral),
					diagnostic: Boolean(op.diagnostic),
				});
				if (!op.ephemeral || op.note || op.diagnostic) {
					skeletons.push({
						id: hid,
						type: "ellipse",
						x: hbox.x,
						y: hbox.y,
						width: hbox.width,
						height: hbox.height,
						strokeWidth: 2.2,
						strokeStyle: op.diagnostic ? "dashed" : "solid",
						roughness: 1,
						customData: { aiOwner: true, stepId, logicalId: op.id ?? `${op.targetId}_hl`, colorRole: role, diagnostic: Boolean(op.diagnostic) },
					});
					if (op.note) {
						const nx = hbox.x + hbox.width + 20;
						const ny = hbox.y + 4;
						skeletons.push(makeTextSkeleton(rawId("hln", stepId, op.targetId), nx, ny, op.note, 16, role, { aiOwner: true, stepId, logicalId: `${op.targetId}_note`, diagnostic: Boolean(op.diagnostic) }));
						const arrowStart = anchorPoint(hbox, [1, 0.5]);
						skeletons.push(
							makeLinearSkeleton(rawId("hla", stepId, op.targetId), "arrow", [[nx - 4, ny + 10], [arrowStart.x + 2, arrowStart.y]], role, {
								strokeWidth: 1.8,
								strokeStyle: op.diagnostic ? "dashed" : "solid",
								roughness: 1,
								customData: { aiOwner: true, stepId, logicalId: `${op.targetId}_arrow` },
							}),
						);
					}
				}
				break;
			}
			case "erase": {
				eraseIds.push(...op.ids);
				for (const eid of op.ids) {
					state.elementBoxes.delete(eid);
					state.widgets.delete(eid);
				}
				break;
			}
			case "morph": {
				const prev = state.widgets.get(op.widgetId);
				if (!prev) {
					const inferredKind = Array.isArray(op.params.actors)
						? "animate_fig"
						: Array.isArray(op.params.curves)
							? "plot_2d"
							: Array.isArray(op.params.forces)
								? "physics_fbd"
								: Array.isArray(op.params.polygons) || Array.isArray(op.params.vertices) || Array.isArray(op.params.vectors)
									? "geometry_fig"
									: undefined;
					if (inferredKind) {
						const fallbackOp = normalizeOp({ ...op.params, op: inferredKind, id: op.widgetId });
						if (fallbackOp) {
							compileSingle(fallbackOp);
						}
					}
					break;
				}
				eraseIds.push(op.widgetId);
				const out = recomputeParametricWidget(prev, op.params, stepId);
				state.widgets.set(op.widgetId, out.binding);
				skeletons.push(...out.skeletons);
				animations.push(...out.animations);
				parametricWidgets.push(out.binding);
				focusIds.push(op.widgetId);
				break;
			}
			case "plot_2d": {
				const w = frame.width - PAD_X * 2;
				const h = 340;
				const x = frame.x + PAD_X;
				const y = startYFor(op, frame);
				const out = compilePlot2dWidget(op.id, stepId, { x, y, width: w, height: h }, op as unknown as Record<string, unknown>);
				skeletons.push(...out.skeletons);
				animations.push(...out.animations);
				state.widgets.set(op.id, out.binding);
				parametricWidgets.push(out.binding);
				registerBox(op.id, { x, y, width: w, height: h, type: "rectangle" });
				frame.cursorY = Math.max(frame.cursorY, y + h + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "physics_fbd": {
				const w = Math.min(540, frame.width - PAD_X * 2);
				const h = 340;
				const x = frame.x + Math.round((frame.width - w) / 2);
				const y = startYFor(op, frame);
				const out = compilePhysicsFbdWidget(op.id, stepId, { x, y, width: w, height: h }, op as unknown as Record<string, unknown>);
				skeletons.push(...out.skeletons);
				animations.push(...out.animations);
				state.widgets.set(op.id, out.binding);
				parametricWidgets.push(out.binding);
				registerBox(op.id, { x, y, width: w, height: h, type: "rectangle" });
				frame.cursorY = Math.max(frame.cursorY, y + h + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "geometry_fig": {
				const w = Math.min(560, frame.width - PAD_X * 2);
				const h = 340;
				const x = frame.x + Math.round((frame.width - w) / 2);
				const y = startYFor(op, frame);
				const out = compileGeometryFigWidget(op.id, stepId, { x, y, width: w, height: h }, op as unknown as Record<string, unknown>);
				skeletons.push(...out.skeletons);
				animations.push(...out.animations);
				state.widgets.set(op.id, out.binding);
				parametricWidgets.push(out.binding);
				registerBox(op.id, { x, y, width: w, height: h, type: "rectangle" });
				frame.cursorY = Math.max(frame.cursorY, y + h + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "animate_fig": {
				const w = frame.width - PAD_X * 2;
				const h = 380;
				const x = frame.x + PAD_X;
				const y = startYFor(op, frame);
				const out = compileAnimateFigWidget(op.id, stepId, { x, y, width: w, height: h }, op as unknown as Record<string, unknown>);
				skeletons.push(...out.skeletons);
				animations.push(...out.animations);
				state.widgets.set(op.id, out.binding);
				parametricWidgets.push(out.binding);
				registerBox(op.id, { x, y, width: w, height: h, type: "rectangle" });
				frame.cursorY = Math.max(frame.cursorY, y + h + ITEM_GAP_Y);
				expandFrameIfNeeded(frame, frame.cursorY);
				break;
			}
			case "line": {
				const sx = frame.width / 1000;
				const sy = (frame.height - PAD_TOP) / 600;
				const p1: [number, number] = [frame.x + op.x1 * sx, frame.y + PAD_TOP + op.y1 * sy];
				const p2: [number, number] = [frame.x + op.x2 * sx, frame.y + PAD_TOP + op.y2 * sy];
				const role = normalizeColorRole(op.color);
				const id = rawId("ln", stepId, op.id);
				skeletons.push(makeLinearSkeleton(id, op.arrow ? "arrow" : "line", [p1, p2], role, { strokeWidth: 2, strokeStyle: op.dashed ? "dashed" : "solid", roughness: 1, label: op.label, customData: { aiOwner: true, stepId, logicalId: op.id } }));
				animations.push({ elementId: id, kind: "stroke", colorRole: role, points: [p1, p2], bbox: { x: Math.min(p1[0], p2[0]), y: Math.min(p1[1], p2[1]), width: Math.abs(p2[0] - p1[0]), height: Math.abs(p2[1] - p1[1]) } });
				break;
			}
			case "rect": {
				const sx = frame.width / 1000;
				const sy = (frame.height - PAD_TOP) / 600;
				const x = frame.x + op.x * sx;
				const y = frame.y + PAD_TOP + op.y * sy;
				const w = op.w * sx;
				const h = op.h * sy;
				const role = normalizeColorRole(op.color);
				skeletons.push({
					id: rawId("rc", stepId, op.id),
					type: "rectangle",
					x,
					y,
					width: w,
					height: h,
					strokeWidth: 2,
					roughness: 1,
					...(op.label ? { label: { text: op.label, fontSize: 17 } } : {}),
					customData: { aiOwner: true, stepId, logicalId: op.id, colorRole: role, ...(op.fill ? { fillRole: normalizeColorRole(op.fill) } : {}) },
				});
				registerBox(op.id, { x, y, width: w, height: h, type: "rectangle" });
				break;
			}
			case "ellipse": {
				const sx = frame.width / 1000;
				const sy = (frame.height - PAD_TOP) / 600;
				const x = frame.x + (op.cx - op.rx) * sx;
				const y = frame.y + PAD_TOP + (op.cy - op.ry) * sy;
				const w = op.rx * 2 * sx;
				const h = op.ry * 2 * sy;
				const role = normalizeColorRole(op.color);
				skeletons.push({
					id: rawId("el", stepId, op.id),
					type: "ellipse",
					x,
					y,
					width: w,
					height: h,
					strokeWidth: 2,
					roughness: 1,
					...(op.label ? { label: { text: op.label, fontSize: 17 } } : {}),
					customData: { aiOwner: true, stepId, logicalId: op.id, colorRole: role, ...(op.fill ? { fillRole: normalizeColorRole(op.fill) } : {}) },
				});
				registerBox(op.id, { x, y, width: w, height: h, type: "ellipse" });
				break;
			}
			case "text": {
				const sx = frame.width / 1000;
				const sy = (frame.height - PAD_TOP) / 600;
				const x = frame.x + op.x * sx;
				const y = frame.y + PAD_TOP + op.y * sy;
				const role = normalizeColorRole(op.color);
				const fs = op.size ?? 20;
				const sz = textSize(op.text, fs);
				skeletons.push(makeTextSkeleton(rawId("tx", stepId, op.id), x, y, op.text, fs, role, { aiOwner: true, stepId, logicalId: op.id }));
				registerBox(op.id, { x, y, width: sz.width, height: sz.height, type: "text" });
				break;
			}
		}
	};

	for (const op of rawStep.ops) {
		if (op.op === "frame" && initialFrameCreated && op === firstOp) continue;
		compileSingle(op);
	}

	return {
		id: stepId,
		seq,
		title: rawStep.title,
		say: rawStep.say,
		source,
		...(rawStep.expression ? { expression: rawStep.expression } : {}),
		frameId: frame.id,
		focusIds: [...new Set(focusIds)],
		cameraMode: rawStep.cameraMode ?? "follow",
		skeletons,
		eraseIds: [...new Set(eraseIds)],
		mathAssets,
		animations,
		parametricWidgets,
		dependencies,
		createdAt: new Date().toISOString(),
	};
}
