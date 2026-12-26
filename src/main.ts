/**
 * Live Whiteboard lightweight loader shell (`dist/main.js`).
 * Lazy-imports `dist/assets/whiteboard-engine.js` ONLY when the user or agent
 * opens the board or its settings page, respecting LearnHarness's strict
 * root allowlist and keeping initial app startup instantaneous.
 */

import type {
	PluginFrontendContext,
	PluginPageWindowRegistration,
	PluginSubmission,
	PluginSurfaceTarget,
} from "learnharness-plugin-api";
import { DEFAULT_BOARD_SETTINGS, type BoardSettings, type CompiledStep } from "./core/index.ts";
import type { LiveBoardHostHandle, MountBoardOptions } from "./ui/board-runtime.tsx";

const BOARD_ICON =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m7 12 3-3 2 2 5-5"/></svg>';

interface EngineModule {
	mountWhiteboardPanel(opts: MountBoardOptions): () => void;
	mountWhiteboardSettings(
		ctx: PluginFrontendContext,
		container: HTMLElement,
		signal: AbortSignal,
		initialSettings?: BoardSettings,
	): () => void;
}

export async function activate(ctx: PluginFrontendContext): Promise<void> {
	const assetsBase = new URL("./assets/", import.meta.url).href;
	if (typeof window !== "undefined") {
		(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = assetsBase;
	}
	const engineUrl = new URL("./assets/whiteboard-engine.js", import.meta.url).href;
	let enginePromise: Promise<EngineModule> | null = null;
	const loadEngine = (): Promise<EngineModule> => {
		if (!enginePromise) {
			enginePromise = import(/* @vite-ignore */ engineUrl) as Promise<EngineModule>;
		}
		return enginePromise;
	};

	let settings: BoardSettings = { ...DEFAULT_BOARD_SETTINGS };
	const refreshSettings = async () => {
		try {
			const res = await ctx.call<BoardSettings>("settings.get");
			if (res && typeof res === "object") settings = { ...DEFAULT_BOARD_SETTINGS, ...res };
		} catch {
			/* ignore */
		}
	};
	await refreshSettings();

	const pageTargets = new Map<string, PluginSurfaceTarget>();
	const liveHandles = new Map<string, LiveBoardHostHandle>();
	const pendingJumpSeq = new Map<string, number>();
	const bufferedSteps = new Map<string, CompiledStep[]>();
	let currentSessionId: string | null = null;
	let pageWindow: PluginPageWindowRegistration | null = null;

	const openForSession = (chatId: string, explicitTarget?: PluginSurfaceTarget) => {
		if (!pageWindow) return;
		const target = explicitTarget ?? pageTargets.get(chatId);
		if (!target) return;
		try {
			pageWindow.open(target);
		} catch {
			// Target may have expired after navigation — silently ignore
		}
	};

	const registerHandle = (chatId: string, handle: LiveBoardHostHandle | null) => {
		if (handle) {
			liveHandles.set(chatId, handle);
			const buffered = bufferedSteps.get(chatId);
			if (buffered && buffered.length > 0) {
				bufferedSteps.delete(chatId);
				handle.pushSteps(buffered);
			}
			ctx.refreshSubmissions();
		} else {
			liveHandles.delete(chatId);
		}
	};

	const cleanups: Array<() => void> = [];

	// 1. Register dockable PageWindow (352px compact right split <-> fullscreen surface)
	if (typeof ctx.registerPageWindow === "function") {
		pageWindow = ctx.registerPageWindow({
			id: "live-whiteboard",
			title: "Live Whiteboard",
			presentation: "surface",
			background: "opaque",
			dockable: true,
			mount(container, context) {
				const chatId = context.surface === "session" ? context.sessionId : currentSessionId;
				if (!chatId) {
					container.textContent = "请在学习或练习会话中打开 Live Whiteboard。";
					return () => {};
				}
				if (context.surface === "session") {
					pageTargets.set(chatId, context.surfaceTarget);
					currentSessionId = chatId;
				}
				let unmount: (() => void) | null = null;
				let departed = false;
				const loadingEl = container.ownerDocument.createElement("div");
				loadingEl.style.cssText = "padding:16px;font-size:13px;opacity:0.75;";
				loadingEl.textContent = "正在加载 Excalidraw 黑板引擎…";
				container.append(loadingEl);

				void loadEngine()
					.then((mod) => {
						if (departed || context.signal.aborted) return;
						loadingEl.remove();
						const jumpSeq = pendingJumpSeq.get(chatId);
						pendingJumpSeq.delete(chatId);
						unmount = mod.mountWhiteboardPanel({
							ctx,
							chatId,
							container,
							signal: context.signal,
							initialSettings: settings,
							onRegisterHandle: registerHandle,
							onPendingChanged: () => ctx.refreshSubmissions(),
							onSettingsChanged: (next) => {
								settings = next;
							},
							...(jumpSeq !== undefined ? { jumpSeq } : {}),
						});
					})
					.catch((err: unknown) => {
						if (!departed) {
							loadingEl.textContent = `黑板引擎加载失败：${err instanceof Error ? err.message : String(err)}`;
						}
					});

				return () => {
					departed = true;
					loadingEl.remove();
					unmount?.();
					unmount = null;
				};
			},
		});
		cleanups.push(() => pageWindow?.dispose());
	}

	// 2. Keyboard shortcut action (Alt+W — avoids Alt+C used by live2d-companion & Mod+Shift+D by drawing-pad)
	cleanups.push(
		ctx.registerAction({
			id: "toggle-whiteboard",
			name: "Live Whiteboard",
			icon: BOARD_ICON,
			shortcut: {
				scope: { sessions: ["teaching", "practice"] },
				defaultBinding: "alt+w",
			},
			run(context) {
				if (context.surface === "session") {
					pageTargets.set(context.sessionId, context.surfaceTarget);
					currentSessionId = context.sessionId;
					openForSession(context.sessionId, context.surfaceTarget);
				}
			},
		}),
	);

	// 3. Single compact top-bar pill button (width 84px) that also tracks exact session targets
	cleanups.push(
		ctx.registerTopBarItem({
			id: "wb-topbar-toggle",
			label: "黑板",
			sessions: ["teaching", "practice"],
			width: 84,
			mount(container, mountCtx) {
				const doc = container.ownerDocument;
				const btn = doc.createElement("button");
				btn.type = "button";
				btn.dataset.testid = "whiteboard-topbar-toggle";
				btn.title = "打开 Live Whiteboard (Alt+W)";
				btn.style.cssText =
					"display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;padding:0 10px;border-radius:9999px;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;border:1px solid var(--border);background:transparent;color:var(--muted-foreground);transition:background-color 150ms,color 150ms,border-color 150ms;";
				const iconSpan = doc.createElement("span");
				iconSpan.style.cssText = "display:inline-flex;width:14px;height:14px;flex-shrink:0;";
				iconSpan.innerHTML = BOARD_ICON;
				const labelSpan = doc.createElement("span");
				labelSpan.textContent = "黑板";
				btn.append(iconSpan, labelSpan);

				const capture = () => {
					const top = mountCtx.readContext();
					if (top && top.surface === "session") {
						currentSessionId = top.sessionId;
						pageTargets.set(top.sessionId, top.surfaceTarget);
						return top;
					}
					return undefined;
				};
				capture();

				btn.addEventListener("click", (e) => {
					(e.currentTarget as HTMLButtonElement | null)?.blur();
					const top = capture();
					if (top) {
						openForSession(top.sessionId, top.surfaceTarget);
					} else if (currentSessionId) {
						openForSession(currentSessionId);
					}
				});

				container.style.cssText = "display:flex;align-items:center;justify-content:center;height:100%;";
				container.append(btn);

				const unsub = ctx.onAppEvent((ev) => {
					if (ev.type === "turn-started" || ev.type === "turn-settled") capture();
				});
				return () => {
					unsub();
					btn.remove();
				};
			},
		}),
	);

	// 4. Transcript Entry Action: "板书精讲" (backend recovers raw Markdown with intact LaTeX!)
	const transcriptAction = ctx.registerTranscriptEntryAction({
		id: "board-lecture-message",
		button(entry) {
			if (entry.kind !== "message" || entry.author !== "tutor" || entry.streaming) return null;
			return {
				label: "板书精讲",
				icon: "presentation",
			};
		},
		async run(actionCtx) {
			const sessionId = actionCtx.entry.sessionId;
			pageTargets.set(sessionId, actionCtx.surfaceTarget);
			currentSessionId = sessionId;
			openForSession(sessionId, actionCtx.surfaceTarget);
			await ctx.call("board.lecture", {
				chatId: sessionId,
				mode: "message",
				displayText: actionCtx.text ?? "",
			});
		},
	});
	cleanups.push(() => transcriptAction.dispose());

	// 5. Selection Action: "黑板展开" (uses pristine `selection.markdown` with full TeX, fallback to `text`)
	cleanups.push(
		ctx.registerSelectionAction({
			id: "board-expand-selection",
			name: "黑板展开",
			ariaLabel: "在 Live Whiteboard 上显微展开选中推导",
			icon: BOARD_ICON,
			visible: (sel) => sel.text.trim().length > 0,
			async run(sel) {
				const chatId = sel.sessionId;
				pageTargets.set(chatId, sel.surfaceTarget);
				currentSessionId = chatId;
				openForSession(chatId, sel.surfaceTarget);
				await ctx.call("board.expandSelection", {
					chatId,
					selectionMarkdown: sel.markdown?.trim() ? sel.markdown : sel.text,
				});
			},
		}),
	);

	// 6. Tool Renderer for Mode A cards (shows live `input-streaming` step count + jump/replay button!)
	const mountToolCard = (container: HTMLElement, tool: { input: unknown; state: string; details?: unknown; result?: { details?: unknown } }) => {
		const doc = container.ownerDocument;
		const card = doc.createElement("div");
		card.style.cssText =
			"display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border-radius:8px;border:1px solid color-mix(in oklab, var(--primary) 35%, var(--border));background:color-mix(in oklab, var(--primary) 8%, transparent);font-size:12px;";
		const left = doc.createElement("div");
		left.style.cssText = "display:flex;flex-direction:column;gap:2px;min-width:0;";

		const details = (tool.result?.details ?? {}) as { chatId?: string; titles?: string[]; stepSeqs?: number[]; targetId?: string; note?: string };
		const rawInput = (tool.input ?? {}) as { steps?: Array<{ title?: string }>; targetId?: string };
		const streamingCount = Array.isArray(rawInput.steps) ? rawInput.steps.length : 0;

		const titleEl = doc.createElement("span");
		titleEl.style.cssText = "font-weight:600;";
		if (tool.state === "input-streaming") {
			titleEl.textContent = `正在实时板书…（已生成 ${streamingCount} 步）`;
		} else if (details.titles?.length) {
			titleEl.textContent = `黑板已更新 ${details.titles.length} 步`;
		} else if (details.targetId) {
			titleEl.textContent = `已批注：${details.targetId}`;
		} else {
			titleEl.textContent = "Live Whiteboard 板书步骤";
		}

		const subEl = doc.createElement("span");
		subEl.style.cssText = "opacity:0.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
		subEl.textContent = details.titles?.join(" · ") || details.note || rawInput.steps?.map((s) => s.title).filter(Boolean).join(" · ") || "";

		left.append(titleEl, subEl);
		card.append(left);

		const chatId = details.chatId ?? currentSessionId;
		if (chatId) {
			const btn = doc.createElement("button");
			btn.type = "button";
			btn.textContent = "定位 / 重播";
			btn.style.cssText =
				"padding:4px 10px;border-radius:6px;border:1px solid var(--border);background:var(--background);color:var(--foreground);cursor:pointer;font-size:11px;white-space:nowrap;";
			btn.addEventListener("click", () => {
				const seq = details.stepSeqs?.[0];
				if (seq !== undefined) pendingJumpSeq.set(chatId, seq);
				openForSession(chatId);
				if (seq !== undefined) liveHandles.get(chatId)?.jumpToStep(seq);
			});
			card.append(btn);
		}
		container.append(card);
		return () => card.remove();
	};

	cleanups.push(ctx.registerToolRenderer({ toolName: "whiteboard_present_steps", backgroundPresentation: "card", mount: mountToolCard }));
	cleanups.push(ctx.registerToolRenderer({ toolName: "whiteboard_annotate", backgroundPresentation: "card", mount: mountToolCard }));

	// 7. Submission Interceptor: 1-line readable annotation (NO raw JSON!) + vision capability check + 5 union branches
	cleanups.push(
		ctx.registerSubmissionInterceptor({
			id: "live-whiteboard-markup",
			priority: 10,
			hasPendingInput(target) {
				const handle = liveHandles.get(target.sessionId);
				return Boolean(handle?.hasPendingMarkup());
			},
			async intercept(input: PluginSubmission, context) {
				const handle = liveHandles.get(context.sessionId);
				if (!handle || !handle.hasPendingMarkup()) return;
				context.signal.throwIfAborted();

				// Probe whether the active session's resolved model accepts images; degrade gracefully for text-only models
				let supportsImage = false;
				try {
					const vision = await ctx.call<{ supportsImage: boolean }>("session.supportsImage", { chatId: context.sessionId });
					supportsImage = Boolean(vision?.supportsImage);
				} catch {
					supportsImage = false;
				}
				const png = supportsImage ? await handle.exportPng() : null;
				const note = `> [附带黑板快照：${handle.describeMarkupSummary()}，请先调用 whiteboard_read_state 查看详情再批注]`;
				context.onAccepted(() => handle.clearPending());

				if (input.type === "text") {
					return {
						type: "text",
						content: {
							text: input.content.text ? `${input.content.text}\n\n${note}` : note,
							images: png ? [...input.content.images, { type: "image", data: png.data, mimeType: png.mimeType }] : [...input.content.images],
						},
					};
				}
				if (input.type === "thinking") {
					return {
						type: "thinking",
						content: {
							text: input.content.text ? `${input.content.text}\n\n${note}` : note,
							images: png ? [...input.content.images, { type: "image", data: png.data, mimeType: png.mimeType }] : [...input.content.images],
						},
					};
				}
				if (input.type === "answer") {
					return {
						type: "answer",
						answer: {
							...input.answer,
							images: png ? [...input.answer.images, { type: "image", data: png.data, mimeType: png.mimeType }] : [...input.answer.images],
						},
						thinking: {
							text: input.thinking.text ? `${input.thinking.text}\n\n${note}` : note,
							images: [...input.thinking.images],
						},
						readingThinking: input.readingThinking,
					};
				}
				if (input.type === "plugin-question-answer") {
					return {
						...input,
						answerImages: png
							? [...input.answerImages, { type: "image", data: png.data, mimeType: png.mimeType }]
							: [...input.answerImages],
					};
				}
				if (input.type === "plugin-problem-submission") {
					return {
						...input,
						submissionImages: png
							? [...input.submissionImages, { type: "image", data: png.data, mimeType: png.mimeType }]
							: [...input.submissionImages],
					};
				}
				return undefined;
			},
		}),
	);

	// 8. Dedicated lazy Settings UI
	cleanups.push(
		ctx.registerSettings((container, signal) => {
			let unmount: (() => void) | null = null;
			let departed = false;
			void loadEngine().then((mod) => {
				if (departed || signal.aborted) return;
				unmount = mod.mountWhiteboardSettings(ctx, container, signal, settings);
			});
			return () => {
				departed = true;
				unmount?.();
				unmount = null;
			};
		}),
	);

	// 9. Exact-session SSE notifications (never pop whiteboard onto wrong session!)
	cleanups.push(
		ctx.onNotification((ev) => {
			if (ev.pluginId !== ctx.manifest.id) return;
			if (ev.topic === "settings.changed" && ev.data && typeof ev.data === "object") {
				settings = { ...DEFAULT_BOARD_SETTINGS, ...(ev.data as Partial<BoardSettings>) };
				return;
			}
			const data = (ev.data ?? {}) as { chatId?: string; step?: CompiledStep; steps?: CompiledStep[]; autoOpen?: boolean };
			const chatId = data.chatId;
			if (!chatId) return;

			if (ev.topic === "board.cleared") {
				bufferedSteps.delete(chatId);
				liveHandles.get(chatId)?.clear();
				return;
			}
			if (ev.topic === "board.step" && data.step) {
				const handle = liveHandles.get(chatId);
				if (handle) {
					handle.pushSteps([data.step]);
				} else {
					bufferedSteps.set(chatId, [...(bufferedSteps.get(chatId) ?? []), data.step]);
					if (data.autoOpen && chatId === currentSessionId) openForSession(chatId);
				}
				return;
			}
			if (ev.topic === "board.steps" && Array.isArray(data.steps)) {
				const handle = liveHandles.get(chatId);
				if (handle) {
					handle.pushSteps(data.steps);
				} else {
					bufferedSteps.set(chatId, [...(bufferedSteps.get(chatId) ?? []), ...data.steps]);
					if (data.autoOpen && chatId === currentSessionId) openForSession(chatId);
				}
			}
		}),
	);

	cleanups.push(ctx.onResync(() => void refreshSettings()));
	ctx.cleanup(() => {
		for (const off of cleanups.splice(0)) off();
		liveHandles.clear();
		pageTargets.clear();
		bufferedSteps.clear();
	});
}
