/**
 * Excalidraw scene adapter:
 * - Converts compiler skeletons to real Excalidraw elements with theme colors
 * - Forces Excalidraw `theme="light"` (avoids invert CSS filter breaking chalkboard!)
 * - Applies theme-suffixed `fileId` on MathJax SVG images to bypass ImageCache
 * - Context-preserving smart camera (`viewAfterAgent()` from excalidraw-boards)
 * - Canonical base64 PNG export (<= 1600px, no `data:` prefix) for submission interceptor
 */

import {
	CaptureUpdateAction,
	convertToExcalidrawElements,
	exportToBlob,
	getCommonBounds,
	reconcileElements,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import {
	deleteElementsCascade,
	getPalette,
	mathFileId,
	syncFrameBoxHeights,
	tintedMathDataUrl,
	type ColorRole,
	type CompiledMathAsset,
	type CompiledStep,
	type ExcalidrawBinaryFileLike,
	type ExcalidrawElementLike,
	type ResolvedPaletteKey,
} from "../core/index.ts";

export { syncFrameBoxHeights };

const VIEW_PADDING_PX = 56;
const MIN_CONTEXT_ZOOM = 0.4;

export interface CameraTarget {
	zoom: { value: number };
	scrollX: number;
	scrollY: number;
}

export function applyPaletteToSkeletons(
	skeletons: ReadonlyArray<Record<string, unknown>>,
	paletteKey: ResolvedPaletteKey,
): Array<Record<string, unknown>> {
	const palette = getPalette(paletteKey);
	return skeletons.map((raw) => {
		const cd = (raw.customData ?? {}) as Record<string, unknown>;
		const role = (typeof cd.colorRole === "string" ? cd.colorRole : "ink") as ColorRole;
		const fillRole = typeof cd.fillRole === "string" ? (cd.fillRole as ColorRole | "frame") : undefined;
		const strokeColor = cd.isFrameBox
			? palette.frameStroke
			: cd.diagnostic
				? palette.diagnosticColor
				: palette.colors[role] ?? palette.colors.ink;
		const backgroundColor = fillRole === "frame"
			? palette.frameFill
			: fillRole
				? palette.fills[fillRole] ?? "transparent"
				: "transparent";

		const out: Record<string, unknown> = {
			...raw,
			strokeColor,
			backgroundColor,
			fillStyle: "solid",
		};
		if (raw.type === "image" && typeof cd.mathHash === "string") {
			out.fileId = mathFileId(cd.mathHash, paletteKey);
		}
		if (raw.type === "text" && raw.fontFamily === undefined) {
			out.fontFamily = 6;
		}
		if (raw.label && typeof raw.label === "object") {
			const lblObj = raw.label as Record<string, unknown>;
			out.label = {
				...lblObj,
				// Explicit theme ink so Excalidraw never copies border stroke into label text
				strokeColor: palette.colors.ink,
				...(lblObj.fontFamily === undefined ? { fontFamily: 6 } : {}),
			};
		}
		return out;
	});
}

export function buildMathFilesForPalette(
	assets: readonly CompiledMathAsset[],
	paletteKey: ResolvedPaletteKey,
): ExcalidrawBinaryFileLike[] {
	const now = Date.now();
	return assets.map((a) => ({
		id: mathFileId(a.hash, paletteKey),
		mimeType: "image/svg+xml",
		dataURL: tintedMathDataUrl(a.svg, paletteKey, a.colorRole),
		created: now,
	}));
}

export function recolorExistingElements(
	elements: readonly ExcalidrawElementLike[],
	mathCache: Map<string, { svg: string; colorRole: ColorRole }>,
	paletteKey: ResolvedPaletteKey,
): { elements: ExcalidrawElementLike[]; files: ExcalidrawBinaryFileLike[] } {
	const palette = getPalette(paletteKey);
	const files: ExcalidrawBinaryFileLike[] = [];
	const seenFileIds = new Set<string>();
	const now = Date.now();

	const next = elements.map((el) => {
		const cd = el.customData;
		if (!cd?.aiOwner) return el;
		const role = (typeof cd.colorRole === "string" ? cd.colorRole : "ink") as ColorRole;
		const fillRole = typeof cd.fillRole === "string" ? (cd.fillRole as ColorRole | "frame") : undefined;
		const strokeColor = cd.isFrameBox
			? palette.frameStroke
			: cd.diagnostic
				? palette.diagnosticColor
				: palette.colors[role] ?? palette.colors.ink;
		const backgroundColor = fillRole === "frame"
			? palette.frameFill
			: fillRole
				? palette.fills[fillRole] ?? "transparent"
				: "transparent";

		if (el.type === "image" && typeof cd.mathHash === "string") {
			const fid = mathFileId(cd.mathHash, paletteKey);
			const cached = mathCache.get(cd.mathHash);
			if (cached && !seenFileIds.has(fid)) {
				seenFileIds.add(fid);
				files.push({
					id: fid,
					mimeType: "image/svg+xml",
					dataURL: tintedMathDataUrl(cached.svg, paletteKey, cached.colorRole),
					created: now,
				});
			}
			return {
				...el,
				fileId: fid,
				version: el.version + 1,
				versionNonce: Math.floor(Math.random() * 2_000_000_000),
			};
		}
		if (el.type === "text" && el.containerId) {
			return {
				...el,
				strokeColor: palette.colors.ink,
				version: el.version + 1,
				versionNonce: Math.floor(Math.random() * 2_000_000_000),
			};
		}
		return {
			...el,
			strokeColor,
			backgroundColor,
			version: el.version + 1,
			versionNonce: Math.floor(Math.random() * 2_000_000_000),
		};
	});

	return { elements: next, files };
}

export function convertSkeletons(
	skeletons: ReadonlyArray<Record<string, unknown>>,
	paletteKey: ResolvedPaletteKey,
): ExcalidrawElementLike[] {
	if (skeletons.length === 0) return [];
	const styled = applyPaletteToSkeletons(skeletons, paletteKey);
	const converted = convertToExcalidrawElements(styled as never, { regenerateIds: false }) as unknown as ExcalidrawElementLike[];
	// Preserve our customData & exact IDs after conversion
	const byId = new Map<string, Record<string, unknown>>();
	for (const s of styled) {
		if (typeof s.id === "string") byId.set(s.id, s);
	}
	return converted.map((el) => {
		const orig = byId.get(el.id);
		if (orig?.customData) {
			return { ...el, customData: { ...(el.customData ?? {}), ...(orig.customData as Record<string, unknown>) } };
		}
		return el;
	});
}

export function computeFitView(
	elements: readonly ExcalidrawElementLike[],
	viewportW: number,
	viewportH: number,
	insetBottomPx = 68,
): CameraTarget | null {
	const live = elements.filter((e) => !e.isDeleted);
	if (live.length === 0) return null;
	const [minX, minY, maxX, maxY] = getCommonBounds(live as never);
	const availW = Math.max(180, viewportW);
	const availH = Math.max(160, viewportH - insetBottomPx);
	const fit = Math.min(
		1.0,
		(availW - VIEW_PADDING_PX * 2) / Math.max(1, maxX - minX),
		(availH - VIEW_PADDING_PX * 2) / Math.max(1, maxY - minY),
	);
	const zoom = Math.max(0.15, fit);
	return {
		zoom: { value: zoom },
		scrollX: availW / 2 / zoom - (minX + maxX) / 2,
		scrollY: availH / 2 / zoom - (minY + maxY) / 2,
	};
}

/**
 * Context-preserving camera (`viewAfterAgent` adapted from excalidraw-boards):
 * - No-op if `targets` already sit inside the comfortable visible region.
 * - Otherwise try framing `[onScreen + targets]` so prior steps stay readable.
 * - Fall back to framing just `targets` if zoom would shrink below `0.4`.
 */
export function computeViewAfterAgent(
	targets: readonly ExcalidrawElementLike[],
	all: readonly ExcalidrawElementLike[],
	api: ExcalidrawImperativeAPI,
	insetBottomPx = 68,
): CameraTarget | null {
	const liveTargets = targets.filter((e) => !e.isDeleted);
	if (liveTargets.length === 0) return null;
	const appState = api.getAppState();
	const w = appState.width || 600;
	const h = appState.height || 500;
	const z = appState.zoom.value;
	const comfy = {
		left: -appState.scrollX + VIEW_PADDING_PX / z,
		top: -appState.scrollY + VIEW_PADDING_PX / z,
		right: -appState.scrollX + (w - VIEW_PADDING_PX) / z,
		bottom: -appState.scrollY + (h - insetBottomPx - VIEW_PADDING_PX) / z,
	};
	const [minX, minY, maxX, maxY] = getCommonBounds(liveTargets as never);
	if (minX >= comfy.left && minY >= comfy.top && maxX <= comfy.right && maxY <= comfy.bottom) {
		return null;
	}
	const screen = {
		left: -appState.scrollX,
		top: -appState.scrollY,
		right: -appState.scrollX + w / z,
		bottom: -appState.scrollY + (h - insetBottomPx) / z,
	};
	const onScreen = all.filter((e) => {
		if (e.isDeleted) return false;
		const [x1, y1, x2, y2] = getCommonBounds([e] as never);
		return x2 > screen.left && x1 < screen.right && y2 > screen.top && y1 < screen.bottom;
	});
	const both = computeFitView([...onScreen, ...liveTargets], w, h, insetBottomPx);
	return both && both.zoom.value >= MIN_CONTEXT_ZOOM ? both : computeFitView(liveTargets, w, h, insetBottomPx);
}

export function reconcileAndUpdate(
	api: ExcalidrawImperativeAPI,
	incoming: readonly ExcalidrawElementLike[],
	files: readonly ExcalidrawBinaryFileLike[] = [],
	camera?: CameraTarget | null,
	backgroundColor?: string,
): ExcalidrawElementLike[] {
	if (files.length > 0) {
		api.addFiles(files as never);
	}
	const local = api.getSceneElementsIncludingDeleted() as unknown as ExcalidrawElementLike[];
	const merged = syncFrameBoxHeights(
		reconcileElements(local as never, incoming as never, api.getAppState()) as unknown as ExcalidrawElementLike[],
	);
	const cur = api.getAppState();
	api.updateScene({
		elements: merged as never,
		...(camera || backgroundColor
			? {
					appState: {
						viewBackgroundColor: backgroundColor ?? cur.viewBackgroundColor,
						scrollX: camera ? camera.scrollX : cur.scrollX,
						scrollY: camera ? camera.scrollY : cur.scrollY,
						zoom: camera ? { value: camera.zoom.value as typeof cur.zoom.value } : cur.zoom,
					},
				}
			: {}),
		captureUpdate: CaptureUpdateAction.NEVER,
	});
	return merged;
}

/**
 * Reconstructs clean live AI elements & MathJax SVG files for `steps[0..inclusiveIndex]`.
 * Student ink is preserved separately by the caller.
 */
export function reconstructAiElementsForSteps(
	steps: readonly CompiledStep[],
	inclusiveIndex: number,
	paletteKey: ResolvedPaletteKey,
): { elements: ExcalidrawElementLike[]; files: ExcalidrawBinaryFileLike[] } {
	let elements: ExcalidrawElementLike[] = [];
	const fileMap = new Map<string, ExcalidrawBinaryFileLike>();
	const upper = Math.min(steps.length - 1, inclusiveIndex);

	for (let i = 0; i <= upper; i++) {
		const step = steps[i]!;
		if (step.eraseIds.length > 0) {
			elements = deleteElementsCascade(elements, step.eraseIds, { protectStudentInk: true }).elements;
		}
		const added = convertSkeletons(step.skeletons, paletteKey);
		elements = [...elements, ...added];
		for (const f of buildMathFilesForPalette(step.mathAssets, paletteKey)) {
			fileMap.set(f.id, f);
		}
	}

	const liveOnly = syncFrameBoxHeights(elements.filter((e) => !e.isDeleted));
	return { elements: liveOnly, files: [...fileMap.values()] };
}

/** Exports live board PNG as canonical base64 (NO `data:` prefix), capped at 1600px / 4.5 MiB. */
export async function exportBoardPngBase64(
	api: ExcalidrawImperativeAPI,
	backgroundColor: string,
): Promise<{ data: string; mimeType: "image/png" } | null> {
	const live = api.getSceneElements().filter((e) => !e.isDeleted);
	if (live.length === 0) return null;
	const blob = await exportToBlob({
		elements: live,
		files: api.getFiles(),
		appState: {
			exportBackground: true,
			viewBackgroundColor: backgroundColor,
			exportWithDarkMode: false,
		},
		mimeType: "image/png",
		maxWidthOrHeight: 1600,
	});
	if (blob.size > 4.4 * 1024 * 1024) return null;
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return { data: btoa(bin), mimeType: "image/png" };
}
