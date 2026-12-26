/**
 * 3-Tier Whiteboard DSL for step-by-step math & physics derivations.
 * Includes tolerant normalization (missing-`op` inference adapted from whiteboard-ai-tutor).
 */

import { Type, type Static } from "typebox";
import { normalizeColorRole } from "./theme.ts";
import type { BoardExpression, ColorRole } from "./types.ts";

export interface PlotCurveSpec {
	id: string;
	expr: string;
	label?: string;
	color?: ColorRole;
	dashed?: boolean;
}

export interface PlotPointSpec {
	x: number;
	y?: number;
	curveId?: string;
	label?: string;
	color?: ColorRole;
}

export interface PlotTangentSpec {
	curveId: string;
	x: number;
	label?: string;
	color?: ColorRole;
}

export interface PlotIntegralSpec {
	curveId: string;
	from: number;
	to: number;
	color?: ColorRole;
	label?: string;
}

export interface ForceVectorSpec {
	id: string;
	label: string;
	angleDeg: number; // 0 = +x (right), 90 = +y (up), -90 = -y (down)
	magnitude: number; // relative units (e.g. 0.4..2.0)
	color?: ColorRole;
	decompose?: boolean;
	decomposeAngleDeg?: number; // axis angle for orthogonal projection (defaults to incline angle)
}

export interface GeometryVertexSpec {
	id: string;
	x: number;
	y: number;
	label?: string;
}

export interface GeometrySegmentSpec {
	from: string;
	to: string;
	color?: ColorRole;
	dashed?: boolean;
	arrow?: boolean;
	label?: string;
}

export interface GeometryVectorSpec {
	id: string;
	from: [number, number];
	to: [number, number];
	label?: string;
	color?: ColorRole;
}

export interface GeometryPolygonSpec {
	id?: string;
	points: Array<[number, number] | string>;
	color?: ColorRole;
	fill?: ColorRole;
	label?: string;
	dashed?: boolean;
}

export interface AnimateGuideSpec {
	points: Array<[number, number]>;
	closed?: boolean;
	dashed?: boolean;
	color?: ColorRole;
	label?: string;
}

export interface AnimateActorSpec {
	id: string;
	kind: "polygon" | "vector" | "circle";
	color?: ColorRole;
	fill?: ColorRole;
	label?: string;
	toLabel?: string;
	// polygon
	points?: Array<[number, number]>;
	toPoints?: Array<[number, number]>;
	translate?: [number, number];
	rotateDeg?: number;
	pivot?: [number, number];
	scaleFrom?: number;
	scale?: number;
	// vector
	from?: [number, number];
	to?: [number, number];
	toFrom?: [number, number];
	toTo?: [number, number];
	// circle
	cx?: number;
	cy?: number;
	r?: number;
	toCx?: number;
	toCy?: number;
	toR?: number;
	// timing & transition
	appear?: "fade" | "draw" | "grow" | "existing";
	fadeOut?: boolean;
	startT?: number;
	endT?: number;
}

export type BoardOp =
	// Tier 1: semantic derivation flow
	| { op: "frame"; id: string; title: string; place?: "right" | "below" | "new_row"; width?: number; height?: number }
	| { op: "heading"; id: string; text: string; color?: ColorRole }
	| { op: "note"; id: string; text: string; color?: ColorRole; below?: string; width?: number }
	| {
			op: "formula";
			id: string;
			latex: string;
			display?: boolean;
			box?: boolean;
			tag?: string;
			color?: ColorRole;
			fontSize?: number;
			below?: string;
			dependsOn?: string[];
			reason?: string;
	  }
	| { op: "card"; id: string; text: string; color?: ColorRole; below?: string; rightOf?: string; width?: number }
	| { op: "connect"; id: string; fromId: string; toId: string; label?: string; dashed?: boolean; color?: ColorRole }
	| {
			op: "highlight";
			id?: string;
			targetId: string;
			style: "laser_circle" | "underline" | "pulse" | "strike";
			note?: string;
			color?: ColorRole;
			ephemeral?: boolean;
			diagnostic?: boolean;
	  }
	| { op: "erase"; ids: string[] }
	| { op: "morph"; widgetId: string; params: Record<string, unknown>; note?: string }
	// Tier 2: deterministic math/physics parametric templates
	| {
			op: "plot_2d";
			id: string;
			xRange: [number, number];
			yRange: [number, number];
			equalAspect?: boolean;
			title?: string;
			curves: PlotCurveSpec[];
			points?: PlotPointSpec[];
			tangent?: PlotTangentSpec;
			integral?: PlotIntegralSpec;
			intersections?: boolean;
			below?: string;
	  }
	| {
			op: "physics_fbd";
			id: string;
			surface: "horizontal" | "incline" | "free";
			inclineDeg?: number;
			mu?: number;
			bodyLabel?: string;
			title?: string;
			forces: ForceVectorSpec[];
			below?: string;
	  }
	| {
			op: "geometry_fig";
			id: string;
			title?: string;
			bounds?: [number, number, number, number];
			vertices?: GeometryVertexSpec[];
			polygons?: GeometryPolygonSpec[];
			segments?: GeometrySegmentSpec[];
			vectors?: GeometryVectorSpec[];
			circles?: Array<{ cx: number; cy: number; r: number; color?: ColorRole; dashed?: boolean; label?: string }>;
			rightAngles?: Array<{ vertex: string; a: string; b: string }>;
			altitudes?: Array<{ from: string; toA: string; toB: string; label?: string; color?: ColorRole }>;
			below?: string;
	  }
	| {
			op: "animate_fig";
			id: string;
			title?: string;
			bounds?: [number, number, number, number];
			guides?: AnimateGuideSpec[];
			actors: AnimateActorSpec[];
			below?: string;
	  }
	// Tier 3: frame-local freehand escape hatch (0..1000 x 0..600)
	| { op: "line"; id: string; x1: number; y1: number; x2: number; y2: number; color?: ColorRole; arrow?: boolean; dashed?: boolean; label?: string }
	| { op: "rect"; id: string; x: number; y: number; w: number; h: number; color?: ColorRole; fill?: ColorRole; label?: string }
	| { op: "ellipse"; id: string; cx: number; cy: number; rx: number; ry: number; color?: ColorRole; fill?: ColorRole; label?: string }
	| { op: "text"; id: string; x: number; y: number; text: string; size?: number; color?: ColorRole };

export interface RawBoardStep {
	id?: string;
	title: string;
	say: string;
	expression?: BoardExpression;
	cameraMode?: "follow" | "frame" | "overview";
	ops: BoardOp[];
}

const num = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const arr = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

let autoIdSeq = 1;
const genId = (prefix: string) => `${prefix}_${(autoIdSeq++).toString(36)}`;

function inferMissingOp(raw: Record<string, unknown>): string | undefined {
	if (typeof raw.op === "string" && raw.op.trim()) return raw.op.trim().toLowerCase();
	if (typeof raw.latex === "string") return "formula";
	if (Array.isArray(raw.curves)) return "plot_2d";
	if (Array.isArray(raw.forces)) return "physics_fbd";
	if (Array.isArray(raw.actors)) return "animate_fig";
	if (Array.isArray(raw.polygons) || Array.isArray(raw.vertices) || Array.isArray(raw.vectors)) return "geometry_fig";
	if (typeof raw.targetId === "string" && typeof raw.style === "string") return "highlight";
	if (typeof raw.fromId === "string" && typeof raw.toId === "string") return "connect";
	if (Array.isArray(raw.ids)) return "erase";
	if (typeof raw.widgetId === "string" && raw.params && typeof raw.params === "object") return "morph";
	if (typeof raw.x1 === "number" && typeof raw.y1 === "number") return "line";
	if (typeof raw.cx === "number" && typeof raw.cy === "number") return "ellipse";
	if (typeof raw.w === "number" && typeof raw.h === "number") return "rect";
	if (typeof raw.text === "string") return typeof raw.x === "number" && typeof raw.y === "number" ? "text" : "note";
	return undefined;
}

export function normalizeOp(input: unknown): BoardOp | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const raw = input as Record<string, unknown>;
	const op = inferMissingOp(raw);
	if (!op) return null;

	switch (op) {
		case "frame":
			return {
				op: "frame",
				id: str(raw.id, genId("f")),
				title: str(raw.title, "推导"),
				place: raw.place === "below" || raw.place === "new_row" ? raw.place : "right",
				...(typeof raw.width === "number" && raw.width >= 360 ? { width: raw.width } : {}),
				...(typeof raw.height === "number" && raw.height >= 280 ? { height: raw.height } : {}),
			};
		case "heading":
			return {
				op: "heading",
				id: str(raw.id, genId("h")),
				text: str(raw.text, "").trim() || "核心步骤",
				color: normalizeColorRole(raw.color ?? "yellow"),
			};
		case "note":
		case "write":
			return {
				op: "note",
				id: str(raw.id, genId("n")),
				text: str(raw.text, "").trim(),
				color: normalizeColorRole(raw.color),
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
				...(typeof raw.width === "number" ? { width: raw.width } : {}),
			};
		case "formula":
		case "eq":
		case "equation":
			return {
				op: "formula",
				id: str(raw.id, genId("eq")),
				latex: str(raw.latex, "").trim(),
				display: raw.display !== false,
				box: Boolean(raw.box),
				...(typeof raw.tag === "string" && raw.tag.trim() ? { tag: raw.tag.trim() } : {}),
				color: normalizeColorRole(raw.color ?? (raw.box ? "yellow" : "ink")),
				...(typeof raw.fontSize === "number" ? { fontSize: raw.fontSize } : {}),
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
				...(Array.isArray(raw.dependsOn) ? { dependsOn: raw.dependsOn.filter((x): x is string => typeof x === "string") } : {}),
				...(typeof raw.reason === "string" && raw.reason.trim() ? { reason: raw.reason.trim() } : {}),
			};
		case "card":
			return {
				op: "card",
				id: str(raw.id, genId("card")),
				text: str(raw.text, "").trim(),
				color: normalizeColorRole(raw.color ?? "blue"),
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
				...(typeof raw.rightOf === "string" ? { rightOf: raw.rightOf } : {}),
				...(typeof raw.width === "number" ? { width: raw.width } : {}),
			};
		case "connect":
			if (typeof raw.fromId !== "string" || typeof raw.toId !== "string") return null;
			return {
				op: "connect",
				id: str(raw.id, genId("conn")),
				fromId: raw.fromId,
				toId: raw.toId,
				...(typeof raw.label === "string" ? { label: raw.label } : {}),
				dashed: Boolean(raw.dashed),
				color: normalizeColorRole(raw.color ?? "blue"),
			};
		case "highlight":
		case "annotate": {
			const targetId = str(raw.targetId, "");
			if (!targetId) return null;
			const style = raw.style === "underline" || raw.style === "pulse" || raw.style === "strike" ? raw.style : "laser_circle";
			return {
				op: "highlight",
				id: str(raw.id, genId("hl")),
				targetId,
				style,
				...(typeof raw.note === "string" && raw.note.trim() ? { note: raw.note.trim() } : {}),
				color: normalizeColorRole(raw.color ?? (raw.diagnostic ? "green" : "yellow")),
				ephemeral: Boolean(raw.ephemeral ?? (!raw.note && !raw.diagnostic)),
				diagnostic: Boolean(raw.diagnostic),
			};
		}
		case "erase":
			return {
				op: "erase",
				ids: arr(raw.ids).filter((x): x is string => typeof x === "string" && x.length > 0),
			};
		case "morph": {
			if (typeof raw.widgetId !== "string" || !raw.params || typeof raw.params !== "object") return null;
			return {
				op: "morph",
				widgetId: raw.widgetId,
				params: raw.params as Record<string, unknown>,
				...(typeof raw.note === "string" ? { note: raw.note } : {}),
			};
		}
		case "plot_2d": {
			const xR = arr<number>(raw.xRange);
			const yR = arr<number>(raw.yRange);
			const curves: PlotCurveSpec[] = arr<Record<string, unknown>>(raw.curves)
				.filter((c) => c && typeof c.expr === "string")
				.map((c, idx) => ({
					id: str(c.id, `c${idx + 1}`),
					expr: str(c.expr),
					...(typeof c.label === "string" ? { label: c.label } : {}),
					color: normalizeColorRole(c.color ?? (idx === 0 ? "blue" : idx === 1 ? "red" : "green")),
					dashed: Boolean(c.dashed),
				}));
			if (curves.length === 0) return null;
			const xMin = num(xR[0], -5);
			const xMax = num(xR[1], 5);
			const yMin = num(yR[0], -5);
			const yMax = num(yR[1], 5);
			const tangentRaw = raw.tangent && typeof raw.tangent === "object" ? (raw.tangent as Record<string, unknown>) : undefined;
			const integralRaw = raw.integral && typeof raw.integral === "object" ? (raw.integral as Record<string, unknown>) : undefined;
			return {
				op: "plot_2d",
				id: str(raw.id, genId("plot")),
				xRange: xMax > xMin ? [xMin, xMax] : [-5, 5],
				yRange: yMax > yMin ? [yMin, yMax] : [-5, 5],
				equalAspect: Boolean(raw.equalAspect),
				...(typeof raw.title === "string" ? { title: raw.title } : {}),
				curves,
				points: arr<Record<string, unknown>>(raw.points).map((p) => ({
					x: num(p.x, 0),
					...(typeof p.y === "number" ? { y: p.y } : {}),
					...(typeof p.curveId === "string" ? { curveId: p.curveId } : {}),
					...(typeof p.label === "string" ? { label: p.label } : {}),
					color: normalizeColorRole(p.color ?? "yellow"),
				})),
				...(tangentRaw && typeof tangentRaw.x === "number"
					? {
							tangent: {
								curveId: str(tangentRaw.curveId, curves[0]!.id),
								x: tangentRaw.x,
								...(typeof tangentRaw.label === "string" ? { label: tangentRaw.label } : {}),
								color: normalizeColorRole(tangentRaw.color ?? "yellow"),
							},
						}
					: {}),
				...(integralRaw && typeof integralRaw.from === "number" && typeof integralRaw.to === "number"
					? {
							integral: {
								curveId: str(integralRaw.curveId, curves[0]!.id),
								from: integralRaw.from,
								to: integralRaw.to,
								...(typeof integralRaw.label === "string" ? { label: integralRaw.label } : {}),
								color: normalizeColorRole(integralRaw.color ?? "green"),
							},
						}
					: {}),
				intersections: Boolean(raw.intersections),
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
			};
		}
		case "physics_fbd": {
			const surface = raw.surface === "incline" || raw.surface === "free" ? raw.surface : "horizontal";
			const forces: ForceVectorSpec[] = arr<Record<string, unknown>>(raw.forces)
				.filter((f) => f && typeof f.label === "string")
				.map((f, idx) => ({
					id: str(f.id, `F${idx + 1}`),
					label: str(f.label),
					angleDeg: num(f.angleDeg, -90),
					magnitude: Math.max(0.3, Math.min(2.5, num(f.magnitude, 1))),
					color: normalizeColorRole(f.color ?? (idx === 0 ? "red" : idx === 1 ? "blue" : "green")),
					decompose: Boolean(f.decompose),
					...(typeof f.decomposeAngleDeg === "number" ? { decomposeAngleDeg: f.decomposeAngleDeg } : {}),
				}));
			if (forces.length === 0) return null;
			return {
				op: "physics_fbd",
				id: str(raw.id, genId("fbd")),
				surface,
				...(typeof raw.inclineDeg === "number" ? { inclineDeg: Math.max(5, Math.min(75, raw.inclineDeg)) } : {}),
				...(typeof raw.mu === "number" ? { mu: Math.max(0, Math.min(2, raw.mu)) } : {}),
				...(typeof raw.bodyLabel === "string" ? { bodyLabel: raw.bodyLabel } : {}),
				...(typeof raw.title === "string" ? { title: raw.title } : {}),
				forces,
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
			};
		}
		case "geometry_fig": {
			const bRaw = arr<number>(raw.bounds);
			const bounds: [number, number, number, number] | undefined =
				bRaw.length === 4 && bRaw.every((v) => typeof v === "number" && Number.isFinite(v)) && bRaw[2]! > bRaw[0]! && bRaw[3]! > bRaw[1]!
					? [bRaw[0]!, bRaw[1]!, bRaw[2]!, bRaw[3]!]
					: undefined;
			return {
				op: "geometry_fig",
				id: str(raw.id, genId("geo")),
				...(typeof raw.title === "string" ? { title: raw.title } : {}),
				...(bounds ? { bounds } : {}),
				vertices: arr<Record<string, unknown>>(raw.vertices)
					.filter((v) => v && typeof v.x === "number" && typeof v.y === "number")
					.map((v, idx) => ({ id: str(v.id, `V${idx}`), x: num(v.x), y: num(v.y), ...(typeof v.label === "string" ? { label: v.label } : {}) })),
				polygons: arr<Record<string, unknown>>(raw.polygons)
					.filter((p) => p && Array.isArray(p.points) && p.points.length >= 3)
					.map((p, idx) => ({
						id: str(p.id, `poly${idx}`),
						points: arr<unknown>(p.points)
							.map((pt) => {
								if (typeof pt === "string") return pt;
								if (Array.isArray(pt) && pt.length >= 2) return [num(pt[0]), num(pt[1])] as [number, number];
								if (pt && typeof pt === "object" && !Array.isArray(pt)) {
									const o = pt as { x?: unknown; y?: unknown };
									if (typeof o.x === "number" && Number.isFinite(o.x) && typeof o.y === "number" && Number.isFinite(o.y)) {
										return [o.x, o.y] as [number, number];
									}
								}
								return null;
							})
							.filter((pt): pt is [number, number] | string => pt !== null),
						color: normalizeColorRole(p.color ?? "blue"),
						...(p.fill !== undefined ? { fill: normalizeColorRole(p.fill) } : { fill: normalizeColorRole(p.color ?? "blue") }),
						...(typeof p.label === "string" ? { label: p.label } : {}),
						dashed: Boolean(p.dashed),
					}))
					.filter((p) => p.points.length >= 3),
				segments: arr<Record<string, unknown>>(raw.segments)
					.filter((s) => s && typeof s.from === "string" && typeof s.to === "string")
					.map((s) => ({
						from: str(s.from),
						to: str(s.to),
						color: normalizeColorRole(s.color ?? "ink"),
						dashed: Boolean(s.dashed),
						arrow: Boolean(s.arrow),
						...(typeof s.label === "string" ? { label: s.label } : {}),
					})),
				vectors: arr<Record<string, unknown>>(raw.vectors)
					.filter((v) => v && Array.isArray(v.from) && Array.isArray(v.to))
					.map((v, idx) => ({
						id: str(v.id, `v${idx}`),
						from: [num((v.from as unknown[])[0]), num((v.from as unknown[])[1])],
						to: [num((v.to as unknown[])[0]), num((v.to as unknown[])[1])],
						...(typeof v.label === "string" ? { label: v.label } : {}),
						color: normalizeColorRole(v.color ?? "blue"),
					})),
				circles: arr<Record<string, unknown>>(raw.circles)
					.filter((c) => c && typeof c.cx === "number" && typeof c.cy === "number" && typeof c.r === "number")
					.map((c) => ({
						cx: num(c.cx),
						cy: num(c.cy),
						r: Math.max(0.1, num(c.r)),
						color: normalizeColorRole(c.color ?? "blue"),
						dashed: Boolean(c.dashed),
						...(typeof c.label === "string" ? { label: c.label } : {}),
					})),
				rightAngles: arr<Record<string, unknown>>(raw.rightAngles)
					.filter((r) => r && typeof r.vertex === "string" && typeof r.a === "string" && typeof r.b === "string")
					.map((r) => ({ vertex: str(r.vertex), a: str(r.a), b: str(r.b) })),
				altitudes: arr<Record<string, unknown>>(raw.altitudes)
					.filter((a) => a && typeof a.from === "string" && typeof a.toA === "string" && typeof a.toB === "string")
					.map((a) => ({
						from: str(a.from),
						toA: str(a.toA),
						toB: str(a.toB),
						...(typeof a.label === "string" ? { label: a.label } : {}),
						color: normalizeColorRole(a.color ?? "yellow"),
					})),
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
			};
		}
		case "animate_fig": {
			const clamp01 = (v: unknown, fb: number) => Math.max(0, Math.min(1, num(v, fb)));
			const parsePair = (v: unknown): [number, number] | undefined => {
				if (Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && Number.isFinite(v[0]) && typeof v[1] === "number" && Number.isFinite(v[1])) {
					return [v[0], v[1]];
				}
				if (v && typeof v === "object" && !Array.isArray(v)) {
					const o = v as { x?: unknown; y?: unknown };
					if (typeof o.x === "number" && Number.isFinite(o.x) && typeof o.y === "number" && Number.isFinite(o.y)) {
						return [o.x, o.y];
					}
				}
				return undefined;
			};
			const parsePts = (v: unknown): Array<[number, number]> | undefined => {
				if (!Array.isArray(v)) return undefined;
				const pts = v.map(parsePair).filter((p): p is [number, number] => p !== undefined);
				return pts.length >= 2 ? pts : undefined;
			};
			const bRaw = arr<number>(raw.bounds);
			const bounds: [number, number, number, number] | undefined =
				bRaw.length === 4 && bRaw.every((v) => typeof v === "number" && Number.isFinite(v)) && bRaw[2]! > bRaw[0]! && bRaw[3]! > bRaw[1]!
					? [bRaw[0]!, bRaw[1]!, bRaw[2]!, bRaw[3]!]
					: undefined;
			const guides: AnimateGuideSpec[] = [];
			for (const g of arr<Record<string, unknown>>(raw.guides)) {
				const pts = parsePts(g?.points);
				if (!pts) continue;
				guides.push({
					points: pts,
					closed: Boolean(g.closed),
					dashed: g.dashed !== false,
					color: normalizeColorRole(g.color ?? "muted"),
					...(typeof g.label === "string" ? { label: g.label } : {}),
				});
			}

			const rawActors = arr<Record<string, unknown>>(raw.actors);
			const actors: AnimateActorSpec[] = [];
			for (let idx = 0; idx < rawActors.length; idx++) {
				const a = rawActors[idx];
				if (!a) continue;
				const kind =
					a.kind === "vector" || a.kind === "circle" || a.kind === "polygon"
						? a.kind
						: a.from && a.to
							? "vector"
							: typeof a.cx === "number" && typeof a.cy === "number" && typeof a.r === "number"
								? "circle"
								: "polygon";
				const appear = a.appear === "draw" || a.appear === "grow" || a.appear === "existing" ? a.appear : "fade";
				const startT = clamp01(a.startT, 0);
				const endT = Math.max(Math.min(1, startT + 0.08), clamp01(a.endT, 1));
				const base: AnimateActorSpec = {
					id: str(a.id, `act${idx}`),
					kind,
					color: normalizeColorRole(a.color ?? "blue"),
					...(a.fill !== undefined ? { fill: normalizeColorRole(a.fill) } : kind !== "vector" ? { fill: normalizeColorRole(a.color ?? "blue") } : {}),
					...(typeof a.label === "string" ? { label: a.label } : {}),
					...(typeof a.toLabel === "string" ? { toLabel: a.toLabel } : {}),
					appear,
					...(a.fadeOut ? { fadeOut: true } : {}),
					startT,
					endT,
				};
				if (kind === "polygon") {
					const pts = parsePts(a.points ?? a.vertices);
					if (!pts || pts.length < 3) continue;
					const toPts = parsePts(a.toPoints);
					const tr = parsePair(a.translate);
					const pivot = parsePair(a.pivot);
					actors.push({
						...base,
						points: pts,
						...(toPts && toPts.length === pts.length ? { toPoints: toPts } : {}),
						...(tr ? { translate: tr } : {}),
						...(typeof a.rotateDeg === "number" && Number.isFinite(a.rotateDeg) ? { rotateDeg: a.rotateDeg } : {}),
						...(pivot ? { pivot } : {}),
						...(typeof a.scaleFrom === "number" && Number.isFinite(a.scaleFrom) ? { scaleFrom: Math.max(0.05, a.scaleFrom) } : {}),
						...(typeof a.scale === "number" && Number.isFinite(a.scale) ? { scale: Math.max(0.05, a.scale) } : {}),
					});
				} else if (kind === "vector") {
					const f = parsePair(a.from);
					const t = parsePair(a.to);
					if (!f || !t) continue;
					const tf = parsePair(a.toFrom);
					const tt = parsePair(a.toTo);
					const tr = parsePair(a.translate);
					actors.push({
						...base,
						from: f,
						to: t,
						...(tf ? { toFrom: tf } : {}),
						...(tt ? { toTo: tt } : {}),
						...(tr ? { translate: tr } : {}),
					});
				} else {
					if (typeof a.cx !== "number" || typeof a.cy !== "number" || typeof a.r !== "number") continue;
					actors.push({
						...base,
						cx: a.cx,
						cy: a.cy,
						r: Math.max(0.05, a.r),
						...(typeof a.toCx === "number" ? { toCx: a.toCx } : {}),
						...(typeof a.toCy === "number" ? { toCy: a.toCy } : {}),
						...(typeof a.toR === "number" ? { toR: Math.max(0.05, a.toR) } : {}),
					});
				}
			}
			if (actors.length === 0) return null;
			return {
				op: "animate_fig",
				id: str(raw.id, genId("anim")),
				...(typeof raw.title === "string" ? { title: raw.title } : {}),
				...(bounds ? { bounds } : {}),
				guides,
				actors,
				...(typeof raw.below === "string" ? { below: raw.below } : {}),
			};
		}
		case "line":
			return {
				op: "line",
				id: str(raw.id, genId("ln")),
				x1: num(raw.x1),
				y1: num(raw.y1),
				x2: num(raw.x2),
				y2: num(raw.y2),
				color: normalizeColorRole(raw.color),
				arrow: Boolean(raw.arrow),
				dashed: Boolean(raw.dashed),
				...(typeof raw.label === "string" ? { label: raw.label } : {}),
			};
		case "rect":
			return {
				op: "rect",
				id: str(raw.id, genId("rc")),
				x: num(raw.x),
				y: num(raw.y),
				w: Math.max(10, num(raw.w, 120)),
				h: Math.max(10, num(raw.h, 60)),
				color: normalizeColorRole(raw.color),
				...(raw.fill ? { fill: normalizeColorRole(raw.fill) } : {}),
				...(typeof raw.label === "string" ? { label: raw.label } : {}),
			};
		case "ellipse":
			return {
				op: "ellipse",
				id: str(raw.id, genId("el")),
				cx: num(raw.cx),
				cy: num(raw.cy),
				rx: Math.max(5, num(raw.rx, 40)),
				ry: Math.max(5, num(raw.ry, 40)),
				color: normalizeColorRole(raw.color),
				...(raw.fill ? { fill: normalizeColorRole(raw.fill) } : {}),
				...(typeof raw.label === "string" ? { label: raw.label } : {}),
			};
		case "text":
			return {
				op: "text",
				id: str(raw.id, genId("tx")),
				x: num(raw.x),
				y: num(raw.y),
				text: str(raw.text, ""),
				size: num(raw.size, 22),
				color: normalizeColorRole(raw.color),
			};
		default:
			return null;
	}
}

export function normalizeRawStep(input: unknown): RawBoardStep | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const raw = input as Record<string, unknown>;
	const rawOps = Array.isArray(raw.ops) ? raw.ops : [];
	const ops = rawOps.map(normalizeOp).filter((x): x is BoardOp => x !== null && !(x.op === "formula" && !x.latex) && !(x.op === "note" && !x.text));
	const title = str(raw.title, "").trim() || "推导步骤";
	const say = str(raw.say, "").trim();
	if (ops.length === 0 && !say) return null;
	const expression: BoardExpression | undefined =
		raw.expression === "happy" || raw.expression === "thinking" || raw.expression === "encourage" || raw.expression === "neutral"
			? raw.expression
			: undefined;
	const cameraMode =
		raw.cameraMode === "frame" || raw.cameraMode === "overview" || raw.cameraMode === "follow" ? raw.cameraMode : undefined;
	return {
		...(typeof raw.id === "string" && raw.id.trim() ? { id: raw.id.trim() } : {}),
		title,
		say,
		...(expression ? { expression } : {}),
		...(cameraMode ? { cameraMode } : {}),
		ops,
	};
}

/** TypeBox schema used for LearnHarness `registerTools` definitions. */
export const WhiteboardStepSchema = Type.Object({
	id: Type.Optional(Type.String({ description: "Optional unique step id" })),
	title: Type.String({ description: "Short step title shown in timeline" }),
	say: Type.String({ description: "1-2 concise spoken sentences synchronized with this board step" }),
	expression: Type.Optional(Type.Union([Type.Literal("neutral"), Type.Literal("happy"), Type.Literal("thinking"), Type.Literal("encourage")])),
	cameraMode: Type.Optional(Type.Union([Type.Literal("follow"), Type.Literal("frame"), Type.Literal("overview")])),
	ops: Type.Array(
		Type.Object({}, { additionalProperties: true }),
		{
			description:
				"Board operations. Tier 1: frame, heading, note, formula({id,latex,box?,tag?,dependsOn?,reason?}), card, connect({id,fromId,toId,label?}), highlight({targetId,style,note?,ephemeral?,diagnostic?}), erase({ids}), morph({widgetId,params}). Tier 2: plot_2d({id,xRange,yRange,equalAspect?,curves,points?,tangent?,integral?,intersections?}), physics_fbd({id,surface,inclineDeg?,mu?,bodyLabel?,forces}), geometry_fig({id,bounds?,vertices?,polygons?,segments?,vectors?,circles?,rightAngles?,altitudes?}), animate_fig({id,title?,bounds?,guides?,actors:[{id,kind:'polygon'|'vector'|'circle',points?,toPoints?,translate?,rotateDeg?,pivot?,scaleFrom?,scale?,from?,to?,toFrom?,toTo?,cx?,cy?,r?,toCx?,toCy?,toR?,color,fill?,label?,toLabel?,appear?:'fade'|'draw'|'grow'|'existing',fadeOut?,startT?,endT?}]}). Tier 3: line, rect, ellipse, text.",
		},
	),
});

export type WhiteboardStepInput = Static<typeof WhiteboardStepSchema>;
