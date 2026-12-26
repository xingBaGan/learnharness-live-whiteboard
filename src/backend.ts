/**
 * Live Whiteboard backend entry (Node CJS).
 * Registers dot-notation RPC handlers, MathJax SVG rendering, macOS `/usr/bin/say`
 * 16kHz mono WAV TTS, Mode B streaming director, and Mode A native agent tools.
 */

import type { PluginBackendContext } from "learnharness-plugin-api";
import { describeBoard, type BoardSettings, type ExcalidrawBinaryFileLike, type ExcalidrawElementLike } from "./core/index.ts";
import { BoardStore } from "./server/board-store.ts";
import { LectureDirector, type LectureRequest } from "./server/lecture-director.ts";
import { renderMathToSvg } from "./server/math-svg.ts";
import { synthesizeSystemSay } from "./server/system-tts.ts";
import { registerWhiteboardAgentSupport } from "./server/whiteboard-tools.ts";

export function activate(ctx: PluginBackendContext): void {
	const store = new BoardStore(ctx.dataDirectory);
	const director = new LectureDirector(ctx, store);
	const unregAgent = registerWhiteboardAgentSupport(ctx, store);
	ctx.cleanup(unregAgent);

	const handles: Array<() => void> = [];
	const handle = (name: string, fn: (input: unknown) => unknown | Promise<unknown>) => {
		handles.push(ctx.handle(name, fn));
	};

	handle("settings.get", () => store.loadSettings());
	handle("settings.set", async (input) => {
		const patch = (input && typeof input === "object" ? input : {}) as Partial<BoardSettings>;
		const next = await store.saveSettings(patch);
		ctx.events.emit("settings.changed", next);
		return next;
	});

	handle("models.catalog", () => ctx.inference.catalog());

	handle("session.supportsImage", async (input) => {
		const { chatId } = (input ?? {}) as { chatId?: string };
		const sess = chatId ? ctx.learning.getSession(chatId) : null;
		const catalog = await ctx.inference.catalog();
		const target = sess?.settings?.model ?? catalog.defaults?.model ?? catalog.slots?.strong?.model ?? null;
		const entry = target
			? catalog.models.find((m) => m.provider === target.provider && m.id === target.id)
			: undefined;
		return {
			supportsImage: Boolean(entry?.input?.includes("image")),
			model: target,
		};
	});

	handle("board.get", async (input) => {
		const { chatId } = (input ?? {}) as { chatId?: string };
		if (!chatId || typeof chatId !== "string") throw new Error("chatId required");
		const loaded = await store.loadBoard(chatId);
		return {
			...loaded,
			description: describeBoard(loaded.scene, loaded.meta),
		};
	});

	handle("board.sync", async (input) => {
		const payload = (input ?? {}) as {
			chatId?: string;
			elements?: ExcalidrawElementLike[];
			files?: Record<string, ExcalidrawBinaryFileLike>;
			appState?: Record<string, unknown>;
		};
		if (!payload.chatId || !Array.isArray(payload.elements)) {
			throw new Error("chatId and elements[] required");
		}
		const res = await store.syncScene(payload.chatId, payload.elements, payload.files ?? {}, payload.appState ?? {});
		return {
			boardVersion: res.boardVersion,
			tookStored: res.tookStored,
			missingFileIds: res.missingFileIds,
		};
	});

	handle("board.clear", async (input) => {
		const { chatId } = (input ?? {}) as { chatId?: string };
		if (!chatId) throw new Error("chatId required");
		director.cancel(chatId);
		const res = await store.clearBoard(chatId);
		ctx.events.emit("board.cleared", { chatId });
		return { archived: Boolean(res.snapshotPath), meta: res.meta };
	});

	handle("board.lecture", async (input) => {
		const req = (input ?? {}) as LectureRequest;
		if (!req.chatId) throw new Error("chatId required");
		return director.startLecture({ ...req, mode: req.mode ?? "topic" });
	});

	handle("board.expandSelection", async (input) => {
		const req = (input ?? {}) as { chatId?: string; selectionMarkdown?: string };
		if (!req.chatId || !req.selectionMarkdown) throw new Error("chatId and selectionMarkdown required");
		return director.startLecture({ chatId: req.chatId, mode: "expand", selectionMarkdown: req.selectionMarkdown });
	});

	handle("board.interrupt", async (input) => {
		const req = (input ?? {}) as { chatId?: string; prompt?: string; boardSummary?: unknown };
		if (!req.chatId) throw new Error("chatId required");
		return director.startLecture({
			chatId: req.chatId,
			mode: "interrupt",
			prompt: req.prompt ?? "",
			boardSummary: req.boardSummary,
		});
	});

	handle("board.cancel", (input) => {
		const { chatId } = (input ?? {}) as { chatId?: string };
		if (chatId) director.cancel(chatId);
		return { ok: true };
	});

	handle("board.renderMath", (input) => {
		const { latex, display, fontSize } = (input ?? {}) as { latex?: string; display?: boolean; fontSize?: number };
		if (typeof latex !== "string") throw new Error("latex string required");
		return renderMathToSvg(latex, { display, fontSize });
	});

	handle("tts.say", async (input) => {
		const { text, rate } = (input ?? {}) as { text?: string; rate?: number };
		if (typeof text !== "string") return { fallback: "browser", reason: "empty" };
		return synthesizeSystemSay(text, { rate, signal: ctx.signal });
	});

	ctx.cleanup(() => {
		for (const off of handles.splice(0)) off();
	});
}
