/**
 * Excalidraw scene CRDT merge, tombstone pruning, fractional z-order,
 * cascading delete, student markup detection, and token-compact board description.
 * Adapted from yashagw/excalidraw-boards (MIT).
 */

import { generateNKeysBetween } from "fractional-indexing";
import { pointToBoxDistance, type RectBox } from "./geometry.ts";
import type {
	BoardStateDescription,
	BoardStepsMetadata,
	ExcalidrawElementLike,
	ExcalidrawSceneFile,
	StudentMarkupSummary,
} from "./types.ts";

export const TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function emptySceneFile(source = "learnharness-live-whiteboard"): ExcalidrawSceneFile {
	return {
		type: "excalidraw",
		version: 2,
		source,
		elements: [],
		appState: { viewBackgroundColor: "#162620" },
		files: {},
	};
}

/** Excalidraw reconcile rule: higher version wins; tie -> lower versionNonce wins. */
export function winsElement(a: ExcalidrawElementLike, b: ExcalidrawElementLike): boolean {
	return a.version > b.version || (a.version === b.version && a.versionNonce < b.versionNonce);
}

export function orderByIndex(elements: ExcalidrawElementLike[]): ExcalidrawElementLike[] {
	if (!elements.every((e) => typeof e.index === "string")) return elements;
	return [...elements].sort((a, b) => {
		const ai = a.index as string;
		const bi = b.index as string;
		if (ai !== bi) return ai < bi ? -1 : 1;
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	});
}

/**
 * Per-element merge: omitting an element never deletes it.
 * Elements leave a board only via a newer `isDeleted: true` tombstone.
 */
export function mergeElements(
	stored: readonly ExcalidrawElementLike[],
	incoming: readonly ExcalidrawElementLike[],
): { elements: ExcalidrawElementLike[]; tookStored: boolean } {
	const storedById = new Map(stored.map((e) => [e.id, e]));
	const incomingIds = new Set<string>();
	const out: ExcalidrawElementLike[] = [];
	let tookStored = false;

	for (const el of incoming) {
		incomingIds.add(el.id);
		const s = storedById.get(el.id);
		if (s && winsElement(s, el)) {
			out.push(s);
			tookStored = true;
		} else {
			out.push(el);
		}
	}
	for (const s of stored) {
		if (incomingIds.has(s.id)) continue;
		out.push(s);
		tookStored = true;
	}
	return { elements: orderByIndex(out), tookStored };
}

function nextNonce(): number {
	return Math.floor(Math.random() * 2_000_000_000);
}

export function bumpElement<T extends ExcalidrawElementLike>(el: T, changes: Partial<ExcalidrawElementLike> = {}): T {
	return {
		...el,
		...changes,
		version: (Number.isFinite(el.version) ? el.version : 0) + 1,
		versionNonce: nextNonce(),
		updated: Date.now(),
	};
}

/** Assign fractional indices strictly above the highest existing element index. */
export function placeOnTop(existing: readonly ExcalidrawElementLike[], added: ExcalidrawElementLike[]): void {
	let max: string | null = null;
	for (const e of existing) {
		if (typeof e.index === "string" && (max === null || e.index > max)) max = e.index;
	}
	try {
		const keys = generateNKeysBetween(max, null, added.length);
		for (let i = 0; i < added.length; i++) {
			added[i]!.index = keys[i] ?? null;
		}
	} catch {
		for (const e of added) e.index = null;
	}
}

/** Drop expired tombstones and unreferenced SVG/image binary files. */
export function pruneScene(scene: ExcalidrawSceneFile, now = Date.now()): ExcalidrawSceneFile {
	const elements = scene.elements.filter((e) => !(e.isDeleted && (e.updated ?? now) < now - TOMBSTONE_TTL_MS));
	const usedFiles = new Set<string>();
	for (const e of elements) {
		if (!e.isDeleted && typeof e.fileId === "string") usedFiles.add(e.fileId);
	}
	const files: ExcalidrawSceneFile["files"] = {};
	for (const [id, file] of Object.entries(scene.files ?? {})) {
		if (usedFiles.has(id)) files[id] = file;
	}
	return { ...scene, elements, files };
}

/**
 * Cascading tombstone deletion: deletes target logical/raw IDs, their bound text
 * (`containerId`), composite `groupIds` belonging to the same AI widget, and strips
 * dangling `boundElements` / `startBinding` / `endBinding` / `frameId` references.
 */
export function deleteElementsCascade(
	elements: readonly ExcalidrawElementLike[],
	targetIds: readonly string[],
	options: { protectStudentInk?: boolean } = {},
): { elements: ExcalidrawElementLike[]; deletedIds: string[] } {
	const targets = new Set(targetIds);
	const drop = new Set<string>();

	for (const e of elements) {
		if (e.isDeleted) continue;
		const isAi = Boolean(e.customData?.aiOwner);
		if (options.protectStudentInk && !isAi) continue;
		const logicalId = typeof e.customData?.logicalId === "string" ? e.customData.logicalId : undefined;
		const widgetId = typeof (e.customData?.parametric as { widgetId?: unknown } | undefined)?.widgetId === "string"
			? (e.customData!.parametric as { widgetId: string }).widgetId
			: undefined;
		if (targets.has(e.id) || (logicalId && targets.has(logicalId)) || (widgetId && targets.has(widgetId))) {
			drop.add(e.id);
		}
	}

	// Cascade into bound text elements and matching widget groupIds
	const dropGroups = new Set<string>();
	for (const e of elements) {
		if (!drop.has(e.id)) continue;
		const g = typeof e.customData?.widgetGroup === "string" ? e.customData.widgetGroup : undefined;
		if (g) dropGroups.add(g);
	}
	for (const e of elements) {
		if (e.isDeleted) continue;
		if (options.protectStudentInk && !e.customData?.aiOwner) continue;
		if (typeof e.containerId === "string" && drop.has(e.containerId)) drop.add(e.id);
		const wg = typeof e.customData?.widgetGroup === "string" ? e.customData.widgetGroup : undefined;
		if (wg && dropGroups.has(wg)) drop.add(e.id);
	}

	const next = elements.map((e) => {
		if (e.isDeleted) return e;
		if (drop.has(e.id)) return bumpElement(e, { isDeleted: true });
		const changes: Partial<ExcalidrawElementLike> = {};
		const refs = e.boundElements ?? [];
		if (refs.some((b) => drop.has(b.id))) {
			changes.boundElements = refs.filter((b) => !drop.has(b.id));
		}
		if (e.startBinding?.elementId && drop.has(e.startBinding.elementId)) {
			changes.startBinding = null;
		}
		if (e.endBinding?.elementId && drop.has(e.endBinding.elementId)) {
			changes.endBinding = null;
		}
		if (typeof e.frameId === "string" && drop.has(e.frameId)) {
			changes.frameId = null;
		}
		return Object.keys(changes).length > 0 ? bumpElement(e, changes) : e;
	});

	return { elements: next, deletedIds: [...drop] };
}

function elementBbox(e: ExcalidrawElementLike): RectBox {
	const pts = Array.isArray(e.points) ? (e.points as Array<[number, number]>) : null;
	if ((e.type === "freedraw" || e.type === "line" || e.type === "arrow") && pts && pts.length > 0) {
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const [px, py] of pts) {
			const ax = e.x + px;
			const ay = e.y + py;
			if (ax < minX) minX = ax;
			if (ay < minY) minY = ay;
			if (ax > maxX) maxX = ax;
			if (ay > maxY) maxY = ay;
		}
		return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
	}
	return {
		x: Number.isFinite(e.x) ? e.x : 0,
		y: Number.isFinite(e.y) ? e.y : 0,
		width: Math.max(1, Number.isFinite(e.width) ? e.width : 0),
		height: Math.max(1, Number.isFinite(e.height) ? e.height : 0),
	};
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function extractStudentMarkups(elements: readonly ExcalidrawElementLike[]): StudentMarkupSummary[] {
	const live = elements.filter((e) => !e.isDeleted);
	const aiItems: Array<{ id: string; box: RectBox }> = [];
	const studentItems: ExcalidrawElementLike[] = [];

	for (const e of live) {
		if (e.customData?.aiOwner) {
			const logicalId = typeof e.customData.logicalId === "string" ? e.customData.logicalId : e.id;
			aiItems.push({ id: logicalId, box: elementBbox(e) });
		} else if (!e.containerId) {
			studentItems.push(e);
		}
	}

	return studentItems.map((e) => {
		const box = elementBbox(e);
		const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const nearest = aiItems
			.map((ai) => ({ id: ai.id, dist: pointToBoxDistance(center, ai.box) }))
			.sort((a, b) => a.dist - b.dist)
			.filter((x, idx) => idx === 0 || x.dist <= 160)
			.slice(0, 3)
			.map((x) => x.id);
		const uniqueNearest = [...new Set(nearest)];
		return {
			id: e.id,
			type: e.type,
			x: r1(box.x),
			y: r1(box.y),
			width: r1(box.width),
			height: r1(box.height),
			...(e.type === "text" && typeof e.text === "string" ? { text: e.text } : {}),
			nearestAiIds: uniqueNearest,
		};
	});
}

/**
 * Token-compact semantic view of the whiteboard for LLM tools (`whiteboard_read_state`)
 * and Mode B interrupt/continue calls.
 */
export function describeBoard(
	scene: ExcalidrawSceneFile,
	meta: BoardStepsMetadata,
): BoardStateDescription {
	const live = scene.elements.filter((e) => !e.isDeleted);
	const byId = new Map(live.map((e) => [e.id, e]));
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	const seenWidgets = new Set<string>();
	const out: Array<Record<string, unknown>> = [];

	for (const e of live) {
		const box = elementBbox(e);
		minX = Math.min(minX, box.x);
		minY = Math.min(minY, box.y);
		maxX = Math.max(maxX, box.x + box.width);
		maxY = Math.max(maxY, box.y + box.height);

		// Skip bound label text (folded into parent container)
		if (e.type === "text" && typeof e.containerId === "string" && byId.has(e.containerId)) continue;

		// Collapse parametric composite widgets to ONE compact record
		const param = e.customData?.parametric as { widgetId: string; kind: string; params: Record<string, unknown>; frameBox: RectBox } | undefined;
		if (param?.widgetId) {
			if (seenWidgets.has(param.widgetId)) continue;
			seenWidgets.add(param.widgetId);
			out.push({
				id: param.widgetId,
				type: "widget",
				kind: param.kind,
				params: param.params,
				x: r1(param.frameBox.x),
				y: r1(param.frameBox.y),
				width: r1(param.frameBox.width),
				height: r1(param.frameBox.height),
			});
			continue;
		}

		// Collapse LaTeX formula images
		if (e.type === "image" && typeof e.customData?.latex === "string") {
			out.push({
				id: typeof e.customData.logicalId === "string" ? e.customData.logicalId : e.id,
				type: "formula",
				latex: e.customData.latex,
				x: r1(box.x),
				y: r1(box.y),
				width: r1(box.width),
				height: r1(box.height),
				...(typeof e.customData.stepId === "string" ? { stepId: e.customData.stepId } : {}),
			});
			continue;
		}

		const logicalId = typeof e.customData?.logicalId === "string" ? e.customData.logicalId : e.id;
		const entry: Record<string, unknown> = {
			id: logicalId,
			type: e.type,
			x: r1(box.x),
			y: r1(box.y),
			width: r1(box.width),
			height: r1(box.height),
		};
		if (!e.customData?.aiOwner) entry.studentDrawn = true;
		if (e.type === "text" && typeof e.text === "string") entry.text = e.text;
		const labelRef = e.boundElements?.find((b) => b.type === "text");
		const labelEl = labelRef ? byId.get(labelRef.id) : undefined;
		if (labelEl && typeof labelEl.text === "string") entry.label = labelEl.text;
		if (e.startBinding?.elementId) entry.start = e.startBinding.elementId;
		if (e.endBinding?.elementId) entry.end = e.endBinding.elementId;
		// Strip freedraw points array completely — bbox is enough
		out.push(entry);
	}

	return {
		chatId: meta.chatId,
		boardVersion: meta.boardVersion,
		count: out.length,
		bounds: live.length > 0 ? { x: r1(minX), y: r1(minY), width: r1(maxX - minX), height: r1(maxY - minY) } : null,
		frames: meta.frames.map((f) => ({ id: f.id, title: f.title, x: r1(f.x), y: r1(f.y), width: r1(f.width), height: r1(f.height) })),
		elements: out,
		studentMarkups: extractStudentMarkups(live),
		stepCount: meta.steps.length,
	};
}

/**
 * Ensures every outer `isFrameBox` rectangle expands vertically to enclose all
 * live AI elements belonging to that horizontal column below the frame's top edge.
 */
export function syncFrameBoxHeights(
	elements: readonly ExcalidrawElementLike[],
): ExcalidrawElementLike[] {
	const live = elements.filter((e) => !e.isDeleted);
	const frames = live.filter((e) => Boolean(e.customData?.isFrameBox));
	if (frames.length === 0) return [...elements];

	const neededById = new Map<string, number>();
	for (const f of frames) {
		let maxBottom = f.y + f.height;
		for (const e of live) {
			if (e.id === f.id || !e.customData?.aiOwner || e.customData?.isFrameBox) continue;
			const box = elementBbox(e);
			const cx = box.x + box.width / 2;
			if (cx >= f.x - 12 && cx <= f.x + f.width + 12 && box.y >= f.y - 8) {
				maxBottom = Math.max(maxBottom, box.y + box.height);
			}
		}
		const neededHeight = Math.ceil(maxBottom + 44 - f.y);
		if (neededHeight > f.height + 2) {
			neededById.set(f.id, neededHeight);
		}
	}
	if (neededById.size === 0) return [...elements];

	return elements.map((e) => {
		const nextH = neededById.get(e.id);
		if (nextH === undefined) return e;
		return bumpElement(e, { height: nextH });
	});
}
