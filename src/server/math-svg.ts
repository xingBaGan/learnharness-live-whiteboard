/**
 * Backend pure-vector MathJax TeX -> self-contained SVG compiler.
 * Forces `fontCache: "local"` so every SVG embeds its own `<defs>` and works
 * cleanly inside Excalidraw image elements and PNG exports.
 */

import { createHash } from "node:crypto";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

export interface RenderedMathSvg {
	hash: string;
	svg: string;
	widthPx: number;
	heightPx: number;
	latex: string;
	display: boolean;
}

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

const texInput = new TeX({ packages: AllPackages });
const svgOutput = new SVG({ fontCache: "local" });
const htmlDoc = mathjax.document("", { InputJax: texInput, OutputJax: svgOutput });

const MAX_CACHE = 512;
const cache = new Map<string, RenderedMathSvg>();

/** Base pixels per `ex` unit when fontSize = 24px (matches chalk/board scale). */
const EX_TO_PX_AT_24 = 12.2;

function parseExAttr(svg: string, attr: "width" | "height"): number {
	const match = svg.match(new RegExp(`\\b${attr}="([0-9.]+)ex"`));
	if (match?.[1]) {
		const n = Number.parseFloat(match[1]);
		if (Number.isFinite(n) && n > 0) return n;
	}
	return attr === "width" ? 6 : 2;
}

function normalizeSvgColors(rawSvg: string, widthPx: number, heightPx: number): string {
	// Ensure explicit pixel width/height and replace fixed black/inherit with currentColor
	let svg = rawSvg.trim();
	// Add xmlns if missing
	if (!svg.includes('xmlns="http://www.w3.org/2000/svg"')) {
		svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
	}
	// Replace ex width/height with crisp px dimensions for deterministic <img> sizing
	svg = svg.replace(/\bwidth="[0-9.]+ex"/, `width="${Math.round(widthPx)}"`);
	svg = svg.replace(/\bheight="[0-9.]+ex"/, `height="${Math.round(heightPx)}"`);
	// Strip inline vertical-align style which isn't meaningful in standalone <img>
	svg = svg.replace(/\sstyle="[^"]*"/, "");
	// Set explicit fill="currentColor" stroke="currentColor" so frontend can tint cleanly
	svg = svg.replace(/(<svg\b[^>]*?)>/, (_m, head: string) => {
		const cleaned = head.replace(/\s(fill|stroke|color)="[^"]*"/g, "");
		return `${cleaned} color="currentColor">`;
	});
	return svg;
}

export function renderMathToSvg(
	latex: string,
	options: { display?: boolean; fontSize?: number } = {},
): RenderedMathSvg {
	const cleanLatex = latex.trim();
	const display = options.display ?? true;
	const fontSize = Math.max(14, Math.min(64, options.fontSize ?? 28));
	const cacheKey = `${display ? "D" : "I"}:${fontSize}:${cleanLatex}`;
	const hit = cache.get(cacheKey);
	if (hit) return hit;

	const hash = createHash("sha256").update(cacheKey).digest("hex").slice(0, 16);
	const node = htmlDoc.convert(cleanLatex || "\\;", { display });
	const inner = adaptor.innerHTML(node);
	const rawSvgMatch = inner.match(/<svg[\s\S]*<\/svg>/);
	if (!rawSvgMatch) {
		throw new Error(`MathJax did not emit an SVG element for: ${cleanLatex.slice(0, 80)}`);
	}
	const rawSvg = rawSvgMatch[0];
	const scale = (fontSize / 24) * EX_TO_PX_AT_24;
	const widthPx = Math.max(24, Math.ceil(parseExAttr(rawSvg, "width") * scale));
	const heightPx = Math.max(20, Math.ceil(parseExAttr(rawSvg, "height") * scale));
	const svg = normalizeSvgColors(rawSvg, widthPx, heightPx);

	const result: RenderedMathSvg = {
		hash,
		svg,
		widthPx,
		heightPx,
		latex: cleanLatex,
		display,
	};
	if (cache.size >= MAX_CACHE) {
		const oldestKey = cache.keys().next().value;
		if (oldestKey !== undefined) cache.delete(oldestKey);
	}
	cache.set(cacheKey, result);
	return result;
}
