import type { BoardThemeMode, ColorRole, ResolvedPaletteKey } from "./types.ts";

export interface BoardPalette {
	key: ResolvedPaletteKey;
	background: string;
	frameStroke: string;
	frameFill: string;
	gridColor: string;
	colors: Record<ColorRole, string>;
	fills: Record<ColorRole, string>;
	diagnosticColor: string;
	laserColor: string;
	studentInk: string;
}

export const CHALKBOARD_PALETTE: BoardPalette = {
	key: "chalk",
	background: "#162620",
	frameStroke: "#3e5c50",
	frameFill: "rgba(255, 255, 255, 0.02)",
	gridColor: "rgba(245, 245, 239, 0.06)",
	colors: {
		ink: "#f5f5ef",
		yellow: "#ffd166",
		blue: "#7bdff2",
		red: "#ff7b7b",
		green: "#8ce99a",
		muted: "#9bb3a8",
		purple: "#d0bfff",
	},
	fills: {
		ink: "rgba(245, 245, 239, 0.09)",
		yellow: "rgba(255, 209, 102, 0.16)",
		blue: "rgba(123, 223, 242, 0.16)",
		red: "rgba(255, 123, 123, 0.16)",
		green: "rgba(140, 233, 154, 0.16)",
		muted: "rgba(155, 179, 168, 0.12)",
		purple: "rgba(208, 191, 255, 0.16)",
	},
	diagnosticColor: "#69db7c",
	laserColor: "#ffd43b",
	studentInk: "#ff6b6b",
};

export const WHITEBOARD_PALETTE: BoardPalette = {
	key: "paper",
	background: "#faf9f5",
	frameStroke: "#cbd5e1",
	frameFill: "rgba(15, 23, 42, 0.02)",
	gridColor: "rgba(30, 30, 30, 0.06)",
	colors: {
		ink: "#1e1e1e",
		yellow: "#b45309",
		blue: "#2563eb",
		red: "#dc2626",
		green: "#15803d",
		muted: "#64748b",
		purple: "#7c3aed",
	},
	fills: {
		ink: "rgba(30, 30, 30, 0.06)",
		yellow: "rgba(251, 191, 36, 0.22)",
		blue: "rgba(59, 130, 246, 0.16)",
		red: "rgba(239, 68, 68, 0.15)",
		green: "rgba(34, 197, 94, 0.18)",
		muted: "rgba(100, 116, 139, 0.12)",
		purple: "rgba(139, 92, 246, 0.15)",
	},
	diagnosticColor: "#15803d",
	laserColor: "#f59e0b",
	studentInk: "#dc2626",
};

export function resolvePaletteKey(mode: BoardThemeMode, hostIsDark: boolean): ResolvedPaletteKey {
	if (mode === "chalkboard") return "chalk";
	if (mode === "whiteboard") return "paper";
	return hostIsDark ? "chalk" : "paper";
}

export function getPalette(key: ResolvedPaletteKey): BoardPalette {
	return key === "chalk" ? CHALKBOARD_PALETTE : WHITEBOARD_PALETTE;
}

export function normalizeColorRole(input: unknown): ColorRole {
	if (typeof input === "string") {
		const v = input.trim().toLowerCase();
		if (v === "yellow" || v === "amber" || v === "orange" || v === "gold") return "yellow";
		if (v === "blue" || v === "cyan") return "blue";
		if (v === "red" || v === "pink" || v === "coral") return "red";
		if (v === "green" || v === "mint") return "green";
		if (v === "gray" || v === "grey" || v === "muted") return "muted";
		if (v === "purple" || v === "violet") return "purple";
	}
	return "ink";
}

/**
 * Generates a unique Excalidraw fileId per theme key so Excalidraw's internal
 * ImageCache never serves a stale white-ink SVG on paper (or black ink on chalk).
 */
export function mathFileId(hash: string, paletteKey: ResolvedPaletteKey): string {
	return `tex_${hash}_${paletteKey}`;
}

export function tintMathSvg(rawSvg: string, hexColor: string): string {
	return rawSvg.replaceAll("currentColor", hexColor);
}

export function svgToDataUrl(svg: string): string {
	if (typeof btoa === "function") {
		const utf8Bytes = new TextEncoder().encode(svg);
		let bin = "";
		for (let i = 0; i < utf8Bytes.length; i++) {
			bin += String.fromCharCode(utf8Bytes[i]!);
		}
		return `data:image/svg+xml;base64,${btoa(bin)}`;
	}
	return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

export function tintedMathDataUrl(rawSvg: string, paletteKey: ResolvedPaletteKey, colorRole: ColorRole): string {
	const palette = getPalette(paletteKey);
	return svgToDataUrl(tintMathSvg(rawSvg, palette.colors[colorRole]));
}
