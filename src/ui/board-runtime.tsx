/**
 * Lazy-loaded Excalidraw Live Whiteboard engine & Settings UI.
 * Bundled exclusively into `dist/assets/whiteboard-engine.js` so `dist/main.js`
 * stays tiny and complies with LearnHarness's strict asset allowlist.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Excalidraw, CaptureUpdateAction, getCommonBounds } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { PluginFrontendContext, PluginModelValue, PluginThinkingPickerProps } from "learnharness-plugin-api";
type ThinkingLevel = NonNullable<PluginThinkingPickerProps["value"]>;
import {
	DEFAULT_BOARD_SETTINGS,
	PLAYBACK_SPEEDS,
	buildTimeline,
	deleteElementsCascade,
	describeBoard,
	extractStudentMarkups,
	formatClock,
	formatSpeedLabel,
	getPalette,
	locateTimelinePosition,
	recomputeParametricWidget,
	resolvePaletteKey,
	snapPlaybackSpeed,
	syncFrameBoxHeights,
	type BoardSettings,
	type BoardStepsMetadata,
	type BoardThemeMode,
	type ColorRole,
	type CompiledStep,
	type ExcalidrawElementLike,
	type ExcalidrawSceneFile,
	type ParametricBinding,
	type PlaybackSpeed,
	type ResolvedPaletteKey,
	type VoiceSourceMode,
} from "../core/index.ts";
import {
	buildMathFilesForPalette,
	computeFitView,
	computeViewAfterAgent,
	convertSkeletons,
	exportBoardPngBase64,
	recolorExistingElements,
	reconcileAndUpdate,
	reconstructAiElementsForSteps,
} from "./excalidraw-adapter.ts";
import { OverlayAnimator } from "./overlay-animator.ts";
import { VoiceChoreographer } from "./voice-choreographer.ts";

export interface LiveBoardHostHandle {
	pushSteps(steps: CompiledStep[]): void;
	clear(): void;
	jumpToStep(seq: number): void;
	hasPendingMarkup(): boolean;
	describeMarkupSummary(): string;
	exportPng(): Promise<{ data: string; mimeType: "image/png" } | null>;
	clearPending(): void;
}

export interface MountBoardOptions {
	ctx: PluginFrontendContext;
	chatId: string;
	container: HTMLElement;
	signal: AbortSignal;
	initialSettings: BoardSettings;
	onRegisterHandle: (chatId: string, handle: LiveBoardHostHandle | null) => void;
	onPendingChanged: () => void;
	onSettingsChanged: (next: BoardSettings) => void;
	jumpSeq?: number;
}

function detectHostIsDark(): boolean {
	if (typeof document === "undefined") return true;
	return document.documentElement.classList.contains("dark");
}

function WhiteboardApp({
	ctx,
	chatId,
	signal,
	initialSettings,
	onRegisterHandle,
	onPendingChanged,
	onSettingsChanged,
	jumpSeq: initialJumpSeq,
}: Omit<MountBoardOptions, "container">) {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
	const dictationSlotRef = useRef<HTMLDivElement | null>(null);
	const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
	const overlayRef = useRef<OverlayAnimator | null>(null);
	const closedRef = useRef(false);
	const syncTimerRef = useRef<number | null>(null);
	const hostDarkRef = useRef(detectHostIsDark());
	const mathCacheRef = useRef<Map<string, { svg: string; colorRole: ColorRole }>>(new Map());
	const stepQueueRef = useRef<CompiledStep[]>([]);
	const playingQueueRef = useRef(false);
	const isPlayingRef = useRef(false);
	const isHistoricalViewRef = useRef(false);
	const playSessionIdRef = useRef(0);
	const playheadRafRef = useRef(0);
	const measuredBaseMsRef = useRef<Map<string, number>>(new Map());
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		didDrag: boolean;
		wasPlaying: boolean;
		lastMs: number;
	} | null>(null);
	const userFreeCameraRef = useRef(false);
	const lastFocusElsRef = useRef<ExcalidrawElementLike[]>([]);
	const knownStudentIdsRef = useRef<Set<string>>(new Set());
	const pendingMarkupRef = useRef(false);
	const metaRef = useRef<BoardStepsMetadata>({
		version: 1,
		chatId,
		boardVersion: 0,
		updatedAt: new Date().toISOString(),
		frames: [],
		steps: [],
	});

	const [settings, setSettings] = useState<BoardSettings>(initialSettings);
	const [isCompact, setIsCompact] = useState(true);
	const [isDocked, setIsDocked] = useState(false);
	const [hostIsDark, setHostIsDark] = useState(hostDarkRef.current);
	const [loaded, setLoaded] = useState(false);
	const [initialScene, setInitialScene] = useState<ExcalidrawSceneFile | null>(null);
	const [steps, setSteps] = useState<CompiledStep[]>([]);
	const [activeStepIdx, setActiveStepIdx] = useState(-1);
	const [isPlaying, setIsPlaying] = useState(false);
	const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(() => snapPlaybackSpeed(initialSettings.speechRate));
	const [timelineVersion, setTimelineVersion] = useState(0);
	const [playheadMs, setPlayheadMs] = useState(0);
	const [isScrubbing, setIsScrubbing] = useState(false);
	const [hoverTimeMs, setHoverTimeMs] = useState<number | null>(null);
	const [showSubtitles, setShowSubtitles] = useState(true);
	const [voiceLabel, setVoiceLabel] = useState("系统语音");
	const [audioBlocked, setAudioBlocked] = useState(false);
	const [showReturnCam, setShowReturnCam] = useState(false);
	const [streamStatus, setStreamStatus] = useState<string | null>(null);
	const [followUp, setFollowUp] = useState("");
	const [selectedWidget, setSelectedWidget] = useState<ParametricBinding | null>(null);
	const [markupCount, setMarkupCount] = useState(0);
	const [activeTool, setActiveTool] = useState<"selection" | "freedraw" | "eraser" | "hand">("selection");
	const [activeDeps, setActiveDeps] = useState<Array<{ id: string; dependsOn: string[]; reason?: string }>>([]);

	isPlayingRef.current = isPlaying;
	const playbackSpeedRef = useRef<PlaybackSpeed>(playbackSpeed);
	playbackSpeedRef.current = playbackSpeed;

	const timeline = useMemo(
		() => buildTimeline(steps, measuredBaseMsRef.current, playbackSpeed),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[steps, playbackSpeed, timelineVersion],
	);
	const timelineRef = useRef(timeline);
	timelineRef.current = timeline;

	const paletteKey: ResolvedPaletteKey = useMemo(
		() => resolvePaletteKey(settings.themeMode, hostIsDark),
		[settings.themeMode, hostIsDark],
	);
	const paletteKeyRef = useRef<ResolvedPaletteKey>(paletteKey);
	paletteKeyRef.current = paletteKey;
	const settingsRef = useRef(settings);
	settingsRef.current = settings;
	const palette = getPalette(paletteKey);

	const choreographer = useMemo(
		() =>
			new VoiceChoreographer({
				callSay: (text, rate) => ctx.call("tts.say", { text, rate }),
				onAudioBlocked: (b) => setAudioBlocked(b),
				onEngineChange: (lbl) => setVoiceLabel(lbl),
			}),
		[ctx],
	);

	// Observe host dark/light class for `system` theme mode
	useEffect(() => {
		if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
		const obs = new MutationObserver(() => {
			const dark = detectHostIsDark();
			hostDarkRef.current = dark;
			setHostIsDark(dark);
		});
		obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
		return () => obs.disconnect();
	}, []);

	// Track container width for compact (352px right panel) vs wide fullscreen chrome & docked state
	useEffect(() => {
		const el = rootRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const update = () => {
			setIsCompact(el.getBoundingClientRect().width < 680);
			setIsDocked(Boolean(el.closest("[data-right-panel-entry]")));
		};
		update();
		const obs = new ResizeObserver(update);
		obs.observe(el);
		return () => obs.disconnect();
	}, []);

	// Mount host dictation button for voice follow-up
	useEffect(() => {
		const slot = dictationSlotRef.current;
		if (!slot) return;
		try {
			const handle = ctx.ui.mountDictation(
				slot,
				{
					onTranscript: (text) => setFollowUp((prev) => (prev ? `${prev} ${text}` : text)),
				},
				{ signal },
			);
			return () => handle.dispose();
		} catch {
			return undefined;
		}
	}, [ctx, signal]);

	// Initialize overlay animator
	useEffect(() => {
		const canvas = overlayCanvasRef.current;
		if (!canvas) return;
		const ov = new OverlayAnimator(canvas, {
			getViewport: () => {
				const api = apiRef.current;
				if (!api) return null;
				const st = api.getAppState();
				return { scrollX: st.scrollX, scrollY: st.scrollY, zoom: st.zoom.value };
			},
			getPaletteKey: () => paletteKeyRef.current,
		});
		overlayRef.current = ov;
		return () => {
			ov.dispose();
			overlayRef.current = null;
		};
	}, [loaded]);

	// Persist scene changes via debounced CRDT sync (closedRef & isHistoricalViewRef prevent partial/empty wipes!)
	const scheduleSync = () => {
		if (closedRef.current || isHistoricalViewRef.current || syncTimerRef.current !== null) return;
		syncTimerRef.current = window.setTimeout(() => {
			syncTimerRef.current = null;
			if (closedRef.current || isHistoricalViewRef.current) return;
			const api = apiRef.current;
			if (!api) return;
			const els = syncFrameBoxHeights(api.getSceneElementsIncludingDeleted() as unknown as ExcalidrawElementLike[]);
			const files = api.getFiles() as Record<string, unknown>;
			void ctx
				.call("board.sync", {
					chatId,
					elements: els,
					files,
					appState: { viewBackgroundColor: getPalette(paletteKeyRef.current).background },
				})
				.catch(() => {});
		}, 600);
	};

	const cacheMathFromSteps = (stepList: readonly CompiledStep[]) => {
		for (const s of stepList) {
			for (const m of s.mathAssets) {
				mathCacheRef.current.set(m.hash, { svg: m.svg, colorRole: m.colorRole });
			}
		}
	};

	// Load initial board from backend
	useEffect(() => {
		let cancelled = false;
		void ctx
			.call<{ scene: ExcalidrawSceneFile; meta: BoardStepsMetadata }>("board.get", { chatId })
			.then((res) => {
				if (cancelled || closedRef.current) return;
				cacheMathFromSteps(res.meta.steps);
				metaRef.current = res.meta;
				const fixedScene: ExcalidrawSceneFile = {
					...res.scene,
					elements: syncFrameBoxHeights(res.scene.elements),
				};
				setInitialScene(fixedScene);
				setSteps(res.meta.steps);
				if (res.meta.steps.length > 0) {
					const idx = initialJumpSeq ? res.meta.steps.findIndex((s) => s.seq === initialJumpSeq) : res.meta.steps.length - 1;
					const resolvedIdx = idx >= 0 ? idx : res.meta.steps.length - 1;
					setActiveStepIdx(resolvedIdx);
					setActiveDeps(res.meta.steps[resolvedIdx]?.dependencies ?? []);
					const initTl = buildTimeline(res.meta.steps, measuredBaseMsRef.current, playbackSpeedRef.current);
					setPlayheadMs(
						initialJumpSeq && initTl.segments[resolvedIdx]
							? initTl.segments[resolvedIdx]!.startMs
							: initTl.totalDurationMs,
					);
				}
				const existingMarkups = extractStudentMarkups(fixedScene.elements);
				knownStudentIdsRef.current = new Set(existingMarkups.map((m) => m.id));
				setMarkupCount(existingMarkups.length);
				setLoaded(true);
			})
			.catch(() => {
				if (!cancelled) setLoaded(true);
			});
		return () => {
			cancelled = true;
		};
	}, [ctx, chatId, initialJumpSeq]);

	// Recolor existing AI elements & re-tint MathJax SVGs when theme toggles
	useEffect(() => {
		const api = apiRef.current;
		if (!api || !loaded) return;
		const els = api.getSceneElementsIncludingDeleted() as unknown as ExcalidrawElementLike[];
		const { elements, files } = recolorExistingElements(els, mathCacheRef.current, paletteKey);
		if (files.length > 0) api.addFiles(files as never);
		api.updateScene({
			elements: elements as never,
			appState: { viewBackgroundColor: getPalette(paletteKey).background },
			captureUpdate: CaptureUpdateAction.NEVER,
		});
		scheduleSync();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [paletteKey]);

	const commitStepElements = (step: CompiledStep, jumpCamera: boolean) => {
		const api = apiRef.current;
		if (!api || closedRef.current) return;
		const key = paletteKeyRef.current;
		const files = buildMathFilesForPalette(step.mathAssets, key);
		let current = api.getSceneElementsIncludingDeleted() as unknown as ExcalidrawElementLike[];
		if (step.eraseIds.length > 0) {
			const res = deleteElementsCascade(current, step.eraseIds, { protectStudentInk: true });
			current = res.elements;
			api.updateScene({ elements: current as never, captureUpdate: CaptureUpdateAction.NEVER });
		}
		const added = convertSkeletons(step.skeletons, key);
		const focusEls = added.filter((e) => {
			const lid = typeof e.customData?.logicalId === "string" ? e.customData.logicalId : e.id;
			return step.focusIds.includes(lid) || step.focusIds.includes(e.id);
		});
		const camTargets = focusEls.length > 0 ? focusEls : added;
		lastFocusElsRef.current = camTargets;

		const camera =
			jumpCamera && !userFreeCameraRef.current
				? step.cameraMode === "overview"
					? computeFitView([...current, ...added], api.getAppState().width || 600, api.getAppState().height || 500)
					: computeViewAfterAgent(camTargets, [...current, ...added], api)
				: null;

		reconcileAndUpdate(api, added, files, camera, getPalette(key).background);
		scheduleSync();

		if (step.parametricWidgets.length > 0) {
			setSelectedWidget(step.parametricWidgets[step.parametricWidgets.length - 1]!);
		}
		setActiveDeps(step.dependencies);
	};

	const stopPlayheadTicker = () => {
		if (playheadRafRef.current !== 0) {
			window.cancelAnimationFrame(playheadRafRef.current);
			playheadRafRef.current = 0;
		}
	};

	const stopPlayback = (opts: { commitActive?: boolean; cancelBackend?: boolean } = {}) => {
		playSessionIdRef.current += 1;
		stepQueueRef.current = [];
		playingQueueRef.current = false;
		stopPlayheadTicker();
		choreographer.stop();
		overlayRef.current?.cancelActive({ commit: opts.commitActive ?? false });
		setIsPlaying(false);
		if (opts.cancelBackend) {
			void ctx.call("board.cancel", { chatId }).catch(() => {});
		}
	};

	const applyReconstructedScene = (
		inclusiveIndex: number,
		opts: { preloadStepIndex?: number; focusStepIndex?: number; moveCamera: boolean; eraseIds?: readonly string[] },
	) => {
		const api = apiRef.current;
		if (!api || closedRef.current) return;
		const key = paletteKeyRef.current;
		const list = metaRef.current.steps;
		const studentEls = (api.getSceneElements() as unknown as ExcalidrawElementLike[]).filter(
			(e) => !e.customData?.aiOwner,
		);
		const recon = inclusiveIndex >= 0
			? reconstructAiElementsForSteps(list, inclusiveIndex, key)
			: { elements: [] as ExcalidrawElementLike[], files: [] };

		// Pre-erase previous widget replaced by the incoming step's `morph` so old/new never stack!
		const baseAiElements = opts.eraseIds && opts.eraseIds.length > 0
			? deleteElementsCascade(recon.elements, opts.eraseIds, { protectStudentInk: true }).elements.filter((e) => !e.isDeleted)
			: recon.elements;

		const allFiles = [...recon.files];
		if (opts.preloadStepIndex !== undefined && opts.preloadStepIndex > inclusiveIndex) {
			const preloadStep = list[opts.preloadStepIndex];
			if (preloadStep) {
				allFiles.push(...buildMathFilesForPalette(preloadStep.mathAssets, key));
			}
		}
		if (allFiles.length > 0) api.addFiles(allFiles as never);

		const merged = [...baseAiElements, ...studentEls];
		let camera: ReturnType<typeof computeFitView> = null;
		if (opts.moveCamera && !userFreeCameraRef.current) {
			const focusIdx = opts.focusStepIndex ?? inclusiveIndex;
			const focusStep = list[focusIdx];
			let targets: ExcalidrawElementLike[] = [];
			if (focusStep) {
				targets = baseAiElements.filter((e) => e.customData?.stepId === focusStep.id);
				if (targets.length === 0 && focusStep.skeletons.length > 0) {
					targets = convertSkeletons(focusStep.skeletons, key);
				}
				lastFocusElsRef.current = targets;
			}
			if (targets.length > 0) {
				camera = computeViewAfterAgent(targets, merged, api);
			}
		}

		const cur = api.getAppState();
		api.updateScene({
			elements: merged as never,
			appState: {
				viewBackgroundColor: getPalette(key).background,
				scrollX: camera ? camera.scrollX : cur.scrollX,
				scrollY: camera ? camera.scrollY : cur.scrollY,
				zoom: camera ? { value: camera.zoom.value as typeof cur.zoom.value } : cur.zoom,
			},
			captureUpdate: CaptureUpdateAction.NEVER,
		});
	};

	const renderBoardAtTime = (targetMs: number, opts: { moveCamera: boolean; isPlayingStep?: boolean }) => {
		const list = metaRef.current.steps;
		const tl = buildTimeline(list, measuredBaseMsRef.current, playbackSpeedRef.current);
		const loc = locateTimelinePosition(tl.segments, targetMs);
		if (!loc) return;

		setPlayheadMs(Math.max(0, Math.min(tl.totalDurationMs, targetMs)));
		setActiveStepIdx(loc.stepIndex);
		setActiveDeps(list[loc.stepIndex]?.dependencies ?? []);

		if (loc.atEnd) {
			isHistoricalViewRef.current = false;
			overlayRef.current?.clearStaticProgress();
			applyReconstructedScene(list.length - 1, { focusStepIndex: loc.stepIndex, moveCamera: opts.moveCamera });
			return;
		}

		isHistoricalViewRef.current = true;
		const committedIdx = loc.drawProgress >= 0.99 ? loc.stepIndex : loc.stepIndex - 1;
		applyReconstructedScene(committedIdx, {
			preloadStepIndex: loc.stepIndex,
			focusStepIndex: loc.stepIndex,
			moveCamera: opts.moveCamera,
			...(committedIdx < loc.stepIndex ? { eraseIds: list[loc.stepIndex]?.eraseIds } : {}),
		});

		if (!opts.isPlayingStep) {
			const step = list[loc.stepIndex];
			if (step && loc.drawProgress < 0.99 && step.animations.length > 0) {
				overlayRef.current?.renderStaticProgress(step.animations, loc.drawProgress);
			} else {
				overlayRef.current?.clearStaticProgress();
			}
		}
	};

	const playStepAt = (stepIdx: number, localOffsetMs: number, myRunId: number) => {
		if (closedRef.current || playSessionIdRef.current !== myRunId) return;
		const list = metaRef.current.steps;
		const speed = playbackSpeedRef.current;
		const tl = buildTimeline(list, measuredBaseMsRef.current, speed);
		const seg = tl.segments[stepIdx];
		const step = list[stepIdx];

		if (!seg || !step) {
			stopPlayheadTicker();
			isHistoricalViewRef.current = false;
			playingQueueRef.current = false;
			setIsPlaying(false);
			setPlayheadMs(tl.totalDurationMs);
			overlayRef.current?.clearStaticProgress();
			choreographer.finishQueue();
			scheduleSync();
			return;
		}

		playingQueueRef.current = true;
		setIsPlaying(true);
		setActiveStepIdx(stepIdx);
		setActiveDeps(step.dependencies);

		const clampedOffset = Math.max(0, Math.min(seg.durationMs, localOffsetMs));
		const initDrawProgress = seg.drawDurationMs > 0 ? Math.min(1, clampedOffset / seg.drawDurationMs) : 1;
		isHistoricalViewRef.current = stepIdx < list.length - 1 || initDrawProgress < 0.99;

		// Render exact prior canvas state (erasing previous morph widget so shapes never double-stack!)
		applyReconstructedScene(initDrawProgress >= 0.99 ? stepIdx : stepIdx - 1, {
			preloadStepIndex: stepIdx,
			focusStepIndex: stepIdx,
			moveCamera: true,
			...(initDrawProgress < 0.99 ? { eraseIds: step.eraseIds } : {}),
		});
		overlayRef.current?.clearStaticProgress();

		// Lookahead prefetch next step audio
		const nextStep = list[stepIdx + 1];
		if (nextStep?.say) {
			choreographer.prefetch(nextStep.say, settingsRef.current.voiceSource, speed);
		}

		// Smooth 60fps playhead ticker
		stopPlayheadTicker();
		const startedAt = performance.now();
		let expectedDurationMs = seg.durationMs;
		const tick = (now: number) => {
			if (closedRef.current || playSessionIdRef.current !== myRunId) return;
			const curTl = buildTimeline(metaRef.current.steps, measuredBaseMsRef.current, playbackSpeedRef.current);
			const curSeg = curTl.segments[stepIdx];
			if (!curSeg) return;
			const elapsed = now - startedAt;
			const pos = Math.min(curSeg.endMs, curSeg.startMs + clampedOffset + elapsed);
			setPlayheadMs(pos);
			if (clampedOffset + elapsed < expectedDurationMs) {
				playheadRafRef.current = window.requestAnimationFrame(tick);
			}
		};
		playheadRafRef.current = window.requestAnimationFrame(tick);

		let stepCommitted = initDrawProgress >= 0.99;
		const commitCurrent = () => {
			if (stepCommitted || closedRef.current || playSessionIdRef.current !== myRunId) return;
			stepCommitted = true;
			commitStepElements(step, false);
			if (stepIdx >= metaRef.current.steps.length - 1) {
				isHistoricalViewRef.current = false;
			}
		};

		let drawStarted = stepCommitted;
		const hasManim = step.animations.some((a) => a.kind === "manim_actor");
		const startDraw = (drawMs: number) => {
			if (drawStarted || closedRef.current || playSessionIdRef.current !== myRunId) return;
			drawStarted = true;
			const ov = overlayRef.current;
			if (ov && step.animations.length > 0) {
				const effectiveDrawMs = hasManim ? Math.max(drawMs, seg.drawDurationMs) : drawMs;
				void ov.playStep(step.animations, effectiveDrawMs, commitCurrent, initDrawProgress);
			} else {
				commitCurrent();
			}
		};

		const handle = choreographer.speak(
			{
				stepId: step.id,
				text: step.say,
				expression: step.expression,
				mode: settingsRef.current.voiceSource,
				rate: speed,
				animationSpeed: speed,
				startOffsetMs: clampedOffset,
				onActualDuration: (baseMs) => {
					if (baseMs > 0) {
						expectedDurationMs = Math.max(600, Math.round(baseMs / Math.max(0.5, speed)));
						const prev = measuredBaseMsRef.current.get(step.id);
						if (prev === undefined || Math.abs(prev - baseMs) > 150) {
							measuredBaseMsRef.current.set(step.id, baseMs);
							setTimelineVersion((v) => v + 1);
						}
					}
				},
			},
			startDraw,
		);

		void handle.done.then(() => {
			if (closedRef.current || playSessionIdRef.current !== myRunId) return;
			stopPlayheadTicker();
			if (!drawStarted) {
				commitCurrent();
			} else {
				overlayRef.current?.cancelActive({ commit: true });
				commitCurrent();
			}
			playStepAt(stepIdx + 1, 0, myRunId);
		});
	};

	const playFromTime = (startMs: number) => {
		const list = metaRef.current.steps;
		if (list.length === 0 || closedRef.current) return;
		const tl = buildTimeline(list, measuredBaseMsRef.current, playbackSpeedRef.current);
		const safeStart = startMs >= tl.totalDurationMs - 80 ? 0 : Math.max(0, startMs);
		const loc = locateTimelinePosition(tl.segments, safeStart);
		if (!loc) return;

		playSessionIdRef.current += 1;
		const myRunId = playSessionIdRef.current;
		stopPlayheadTicker();
		choreographer.stop();
		overlayRef.current?.cancelActive({ commit: false });
		setPlayheadMs(safeStart);
		playStepAt(loc.stepIndex, loc.localMs, myRunId);
	};

	const enqueueSteps = (incoming: CompiledStep[]) => {
		if (incoming.length === 0 || closedRef.current) return;
		cacheMathFromSteps(incoming);
		const existingIds = new Set(metaRef.current.steps.map((s) => s.id));
		const fresh = incoming.filter((s) => !existingIds.has(s.id));
		if (fresh.length === 0) return;
		const firstNewIdx = metaRef.current.steps.length;
		metaRef.current = {
			...metaRef.current,
			steps: [...metaRef.current.steps, ...fresh],
		};
		setSteps(metaRef.current.steps);
		if (!playingQueueRef.current) {
			const tl = buildTimeline(metaRef.current.steps, measuredBaseMsRef.current, playbackSpeedRef.current);
			const startMs = tl.segments[firstNewIdx]?.startMs ?? 0;
			playFromTime(startMs);
		}
	};

	const handlePauseStop = () => {
		stopPlayback({ commitActive: false, cancelBackend: true });
		renderBoardAtTime(playheadMs, { moveCamera: false });
	};

	const handlePlayToggle = () => {
		if (isPlaying) {
			stopPlayback({ commitActive: false, cancelBackend: false });
			renderBoardAtTime(playheadMs, { moveCamera: false });
		} else {
			playFromTime(playheadMs);
		}
	};

	const handleCycleSpeed = () => {
		const idx = PLAYBACK_SPEEDS.indexOf(playbackSpeedRef.current);
		const nextSpeed = PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length]!;
		const oldTl = timelineRef.current;
		const loc = locateTimelinePosition(oldTl.segments, playheadMs);
		setPlaybackSpeed(nextSpeed);
		playbackSpeedRef.current = nextSpeed;
		const newTl = buildTimeline(metaRef.current.steps, measuredBaseMsRef.current, nextSpeed);
		const newSeg = loc ? newTl.segments[loc.stepIndex] : undefined;
		const rescaledMs = newSeg ? newSeg.startMs + loc!.stepProgress * newSeg.durationMs : 0;
		setPlayheadMs(rescaledMs);
		const nextSettings = { ...settings, speechRate: nextSpeed, animationSpeed: nextSpeed };
		setSettings(nextSettings);
		onSettingsChanged(nextSettings);
		void ctx.call("settings.set", { speechRate: nextSpeed, animationSpeed: nextSpeed }).catch(() => {});
		if (isPlayingRef.current) {
			playFromTime(rescaledMs);
		}
	};

	const handleJumpToStep = (targetIdx: number) => {
		const list = metaRef.current.steps;
		const clamped = Math.max(0, Math.min(list.length - 1, targetIdx));
		const tl = buildTimeline(list, measuredBaseMsRef.current, playbackSpeedRef.current);
		const seg = tl.segments[clamped];
		if (!seg) return;
		const wasPlaying = isPlayingRef.current;
		userFreeCameraRef.current = false;
		setShowReturnCam(false);
		stopPlayback({ commitActive: false, cancelBackend: false });
		renderBoardAtTime(seg.startMs, { moveCamera: true });
		if (wasPlaying) {
			playFromTime(seg.startMs);
		}
	};

	const handleLiveParamChange = (binding: ParametricBinding, patch: Record<string, unknown>) => {
		const api = apiRef.current;
		if (!api) return;
		const out = recomputeParametricWidget(binding, patch);
		const current = api.getSceneElementsIncludingDeleted() as unknown as ExcalidrawElementLike[];
		const cleared = deleteElementsCascade(current, [binding.widgetId], { protectStudentInk: true }).elements;
		const nextEls = convertSkeletons(out.skeletons, paletteKeyRef.current);
		api.updateScene({ elements: cleared as never, captureUpdate: CaptureUpdateAction.NEVER });
		reconcileAndUpdate(api, nextEls, [], null, getPalette(paletteKeyRef.current).background);
		setSelectedWidget(out.binding);
		scheduleSync();
	};

	// Register live handle with thin main.ts loader (for auto-open, SSE push, submission interceptor)
	useEffect(() => {
		const handle: LiveBoardHostHandle = {
			pushSteps: (list) => enqueueSteps(list),
			clear: () => {
				stopPlayback({ commitActive: false, cancelBackend: true });
				measuredBaseMsRef.current.clear();
				isHistoricalViewRef.current = false;
				metaRef.current = { ...metaRef.current, frames: [], steps: [] };
				setSteps([]);
				setActiveStepIdx(-1);
				setPlayheadMs(0);
				setSelectedWidget(null);
				setActiveDeps([]);
				knownStudentIdsRef.current.clear();
				pendingMarkupRef.current = false;
				setMarkupCount(0);
				const api = apiRef.current;
				if (api) {
					api.updateScene({
						elements: [],
						appState: { viewBackgroundColor: getPalette(paletteKeyRef.current).background },
						captureUpdate: CaptureUpdateAction.NEVER,
					});
				}
				onPendingChanged();
			},
			jumpToStep: (seq) => {
				const idx = metaRef.current.steps.findIndex((s) => s.seq === seq);
				if (idx >= 0) handleJumpToStep(idx);
			},
			hasPendingMarkup: () => settingsRef.current.sendWithAnswer && pendingMarkupRef.current,
			describeMarkupSummary: () => {
				const api = apiRef.current;
				if (!api) return "黑板快照";
				const markups = extractStudentMarkups(api.getSceneElements() as unknown as ExcalidrawElementLike[]);
				const nearest = [...new Set(markups.flatMap((m) => m.nearestAiIds))].slice(0, 3);
				return nearest.length > 0
					? `红笔标记了 ${markups.length} 处（靠近 ${nearest.join(", ")}）`
					: `黑板快照（含 ${markups.length} 处手绘标记）`;
			},
			exportPng: async () => {
				const api = apiRef.current;
				if (!api) return null;
				return exportBoardPngBase64(api, getPalette(paletteKeyRef.current).background);
			},
			clearPending: () => {
				pendingMarkupRef.current = false;
				onPendingChanged();
			},
		};
		onRegisterHandle(chatId, handle);
		return () => {
			onRegisterHandle(chatId, null);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [chatId]);

	// Listen for plugin stream status notifications
	useEffect(() => {
		const off = ctx.onNotification((ev) => {
			if (ev.pluginId !== ctx.manifest.id) return;
			const data = (ev.data ?? {}) as { chatId?: string; error?: string; stepCount?: number };
			if (data.chatId && data.chatId !== chatId) return;
			if (ev.topic === "board.stream-done") {
				setStreamStatus(data.error ? `提示：${data.error}` : null);
			}
		});
		return () => off();
	}, [ctx, chatId]);

	// Clean unmount lock (BoardSession.close invariant from excalidraw-boards!)
	useEffect(() => {
		return () => {
			closedRef.current = true;
			stopPlayheadTicker();
			if (syncTimerRef.current !== null) {
				window.clearTimeout(syncTimerRef.current);
				syncTimerRef.current = null;
			}
			choreographer.dispose();
			overlayRef.current?.dispose();
		};
	}, [choreographer]);

	const handleToggleTool = (tool: "selection" | "freedraw" | "eraser" | "hand") => {
		setActiveTool(tool);
		const api = apiRef.current;
		if (!api) return;
		if (tool === "freedraw") {
			api.setActiveTool({ type: "freedraw" });
			api.updateScene({ appState: { currentItemStrokeColor: palette.studentInk, currentItemStrokeWidth: 2 } });
		} else {
			api.setActiveTool({ type: tool });
		}
	};

	const handleCycleTheme = () => {
		const order: BoardThemeMode[] = ["chalkboard", "whiteboard", "system"];
		const nextMode = order[(order.indexOf(settings.themeMode) + 1) % order.length]!;
		const next = { ...settings, themeMode: nextMode };
		setSettings(next);
		onSettingsChanged(next);
		void ctx.call("settings.set", { themeMode: nextMode }).catch(() => {});
	};

	const handleToggleSendWithAnswer = () => {
		const nextVal = !settings.sendWithAnswer;
		const next = { ...settings, sendWithAnswer: nextVal };
		setSettings(next);
		onSettingsChanged(next);
		void ctx.call("settings.set", { sendWithAnswer: nextVal }).catch(() => {});
		onPendingChanged();
	};

	const handleSubmitFollowUp = async () => {
		const q = followUp.trim();
		const api = apiRef.current;
		if (!q && markupCount === 0) return;
		setStreamStatus("正在生成板书…");
		setFollowUp("");
		const els = (api?.getSceneElements() ?? []) as unknown as ExcalidrawElementLike[];
		const sceneSnap = {
			type: "excalidraw" as const,
			version: 2 as const,
			source: "live-whiteboard",
			elements: els,
			appState: {},
			files: {},
		};
		const boardSummary = describeBoard(sceneSnap, metaRef.current);
		const mode = metaRef.current.steps.length > 0 ? "board.interrupt" : "board.lecture";
		try {
			const res = await ctx.call<{ model?: string; provider?: string }>(mode, {
				chatId,
				mode: mode === "board.lecture" ? "topic" : "interrupt",
				prompt: q || "请解释我在黑板上用红笔圈画的部分",
				boardSummary,
			});
			if (res?.model) {
				setStreamStatus(`正在用 ${res.model} 生成板书…`);
			}
		} catch (err) {
			setStreamStatus(err instanceof Error ? err.message : "启动失败");
		}
	};

	const handleHoverDepChip = (depIds: string[]) => {
		const ov = overlayRef.current;
		const api = apiRef.current;
		if (!ov || !api) return;
		if (depIds.length === 0) {
			ov.setCausalGlowBoxes([]);
			return;
		}
		const els = api.getSceneElements() as unknown as ExcalidrawElementLike[];
		const boxes: Array<{ x: number; y: number; width: number; height: number }> = [];
		for (const id of depIds) {
			const match = els.filter((e) => e.customData?.logicalId === id);
			if (match.length > 0) {
				const [minX, minY, maxX, maxY] = getCommonBounds(match as never);
				boxes.push({ x: minX, y: minY, width: Math.max(12, maxX - minX), height: Math.max(12, maxY - minY) });
			}
		}
		ov.setCausalGlowBoxes(boxes);
	};

	const handleReturnCamera = () => {
		userFreeCameraRef.current = false;
		setShowReturnCam(false);
		const api = apiRef.current;
		if (!api) return;
		const target = lastFocusElsRef.current.length > 0 ? lastFocusElsRef.current : (api.getSceneElements() as unknown as ExcalidrawElementLike[]);
		const cam = computeFitView(target, api.getAppState().width || 600, api.getAppState().height || 500);
		if (cam) {
			api.updateScene({
				appState: { zoom: { value: cam.zoom.value as never }, scrollX: cam.scrollX, scrollY: cam.scrollY },
				captureUpdate: CaptureUpdateAction.NEVER,
			});
		}
	};

	const handleFitAll = () => {
		const api = apiRef.current;
		if (!api) return;
		const cam = computeFitView(api.getSceneElements() as unknown as ExcalidrawElementLike[], api.getAppState().width || 600, api.getAppState().height || 500);
		if (cam) {
			api.updateScene({
				appState: { zoom: { value: cam.zoom.value as never }, scrollX: cam.scrollX, scrollY: cam.scrollY },
				captureUpdate: CaptureUpdateAction.NEVER,
			});
		}
	};

	const themeBadge = settings.themeMode === "chalkboard" ? "黑板" : settings.themeMode === "whiteboard" ? "白板" : "系统";
	const borderCol = paletteKey === "chalk" ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.12)";
	const barBg = paletteKey === "chalk" ? "#111e19" : "#f1efe8";
	const chipBg = paletteKey === "chalk" ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";

	return (
		<div
			ref={rootRef}
			className={`lh-live-whiteboard ${isCompact ? "lh-wb-compact" : ""} ${paletteKey === "chalk" ? "lh-wb-chalk-bg" : "lh-wb-paper-bg"}`}
			// Escape Guard + Spacebar Play/Pause shortcut
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Escape") {
					e.preventDefault();
					return;
				}
				if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey && metaRef.current.steps.length > 0) {
					const target = e.target as HTMLElement | null;
					const editable = target?.closest?.(
						"input, textarea, select, [contenteditable='true'], [contenteditable=''], .excalidraw-wysiwyg",
					);
					if (!editable) {
						e.preventDefault();
						handlePlayToggle();
					}
				}
			}}
		>
			{/* Top Toolbar */}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 4,
					height: 36,
					padding: isDocked ? "0 8px" : "0 76px 0 8px",
					borderBottom: `1px solid ${borderCol}`,
					backgroundColor: barBg,
					fontSize: 12,
					flexShrink: 0,
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
					{(
						[
							["selection", "选择"],
							["freedraw", "红笔"],
							["eraser", "橡皮"],
							["hand", "平移"],
						] as const
					).map(([tool, lbl]) => (
						<button
							key={tool}
							type="button"
							onClick={() => handleToggleTool(tool)}
							style={{
								padding: "2px 7px",
								borderRadius: 6,
								border: `1px solid ${activeTool === tool ? palette.colors.yellow : borderCol}`,
								backgroundColor: activeTool === tool ? chipBg : "transparent",
								color: tool === "freedraw" ? palette.studentInk : palette.colors.ink,
								cursor: "pointer",
								fontSize: 11,
								whiteSpace: "nowrap",
							}}
						>
							{lbl}
						</button>
					))}
				</div>

				<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
					<button
						type="button"
						onClick={handleCycleTheme}
						title="切换黑板 / 浅色白板 / 跟随系统"
						style={{ padding: "2px 6px", borderRadius: 6, border: `1px solid ${borderCol}`, backgroundColor: chipBg, color: palette.colors.ink, cursor: "pointer", fontSize: 11 }}
					>
						{themeBadge}
					</button>
					<button
						type="button"
						onClick={handleFitAll}
						title="总览全板"
						style={{ padding: "2px 6px", borderRadius: 6, border: `1px solid ${borderCol}`, backgroundColor: "transparent", color: palette.colors.ink, cursor: "pointer", fontSize: 11 }}
					>
						总览
					</button>
					<button
						type="button"
						onClick={() => void ctx.call("board.clear", { chatId })}
						title="归档并清空黑板"
						style={{ padding: "2px 6px", borderRadius: 6, border: `1px solid ${borderCol}`, backgroundColor: "transparent", color: palette.colors.muted, cursor: "pointer", fontSize: 11 }}
					>
						清空
					</button>
					{audioBlocked ? (
						<button
							type="button"
							onClick={() => choreographer.unlockAudio()}
							style={{ padding: "2px 6px", borderRadius: 6, border: `1px solid ${palette.colors.yellow}`, backgroundColor: chipBg, color: palette.colors.yellow, cursor: "pointer", fontSize: 11 }}
						>
							开启语音
						</button>
					) : (
						<span style={{ fontSize: 10, color: palette.colors.muted, padding: "0 4px", whiteSpace: "nowrap" }}>{voiceLabel}</span>
					)}
				</div>
			</div>

			{/* Main Infinite Canvas + 60fps Overlay Animator */}
			<div
				className="lh-wb-canvas-wrap"
				onPointerDown={() => {
					if (isPlaying) {
						userFreeCameraRef.current = true;
						setShowReturnCam(true);
					}
				}}
				onWheel={() => {
					if (isPlaying) {
						userFreeCameraRef.current = true;
						setShowReturnCam(true);
					}
				}}
			>
				{loaded && (
					<Excalidraw
						excalidrawAPI={(api) => {
							apiRef.current = api;
						}}
						// CRITICAL: ALWAYS keep Excalidraw in "light" mode so CSS invert(93%) never corrupts chalkboard colors!
						theme="light"
						initialData={{
							elements: (initialScene?.elements ?? []) as never,
							files: (initialScene?.files ?? {}) as never,
							scrollToContent: true,
							appState: {
								viewBackgroundColor: palette.background,
								currentItemStrokeColor: palette.studentInk,
								currentItemFontFamily: 6,
								currentItemRoughness: 1,
							},
						}}
						UIOptions={{
							canvasActions: {
								changeViewBackgroundColor: false,
								loadScene: false,
								toggleTheme: false,
								clearCanvas: false,
								saveAsImage: true,
								export: { saveFileToDisk: true },
							},
						}}
						onChange={(elements) => {
							if (closedRef.current) return;
							scheduleSync();
							const markups = extractStudentMarkups(elements as unknown as ExcalidrawElementLike[]);
							let addedNew = false;
							for (const m of markups) {
								if (!knownStudentIdsRef.current.has(m.id)) {
									knownStudentIdsRef.current.add(m.id);
									addedNew = true;
								}
							}
							if (addedNew) {
								pendingMarkupRef.current = true;
								setMarkupCount(markups.length);
								onPendingChanged();
							}
							// Show live parametric sliders if user selects a Tier 2 widget
							const st = apiRef.current?.getAppState();
							if (st?.selectedElementIds) {
								const sel = elements.find(
									(e) => st.selectedElementIds[e.id] && (e.customData as Record<string, unknown> | undefined)?.parametric,
								);
								if (sel) {
									setSelectedWidget((sel.customData as { parametric: ParametricBinding }).parametric);
								}
							}
						}}
					/>
				)}
				<canvas ref={overlayCanvasRef} className="lh-wb-overlay-canvas" />

				{/* Return to teacher camera pill */}
				{showReturnCam && (
					<button
						type="button"
						onClick={handleReturnCamera}
						style={{
							position: "absolute",
							right: 12,
							bottom: 12,
							zIndex: 8,
							padding: "5px 10px",
							borderRadius: 9999,
							border: `1px solid ${palette.colors.yellow}`,
							backgroundColor: barBg,
							color: palette.colors.yellow,
							fontSize: 11,
							cursor: "pointer",
						}}
					>
						回到讲解位置 ▶
					</button>
				)}

				{/* Stream status pill */}
				{streamStatus && (
					<div
						style={{
							position: "absolute",
							top: 10,
							left: "50%",
							transform: "translateX(-50%)",
							zIndex: 8,
							padding: "4px 10px",
							borderRadius: 9999,
							border: `1px solid ${borderCol}`,
							backgroundColor: barBg,
							color: palette.colors.yellow,
							fontSize: 11,
						}}
					>
						{streamStatus}
					</div>
				)}

				{/* Live Parametric Slider Popover (Zero LLM latency!) */}
				{selectedWidget && (selectedWidget.kind === "plot_2d" || selectedWidget.kind === "physics_fbd") && (
					<div
						style={{
							position: "absolute",
							left: 10,
							bottom: 10,
							zIndex: 8,
							padding: "6px 10px",
							borderRadius: 8,
							border: `1px solid ${borderCol}`,
							backgroundColor: barBg,
							fontSize: 11,
							display: "flex",
							flexDirection: "column",
							gap: 4,
							minWidth: 168,
						}}
					>
						<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", color: palette.colors.yellow }}>
							<span>{selectedWidget.kind === "plot_2d" ? "活参数函数" : "活参数受力"}</span>
							<button
								type="button"
								onClick={() => setSelectedWidget(null)}
								style={{ background: "none", border: "none", color: palette.colors.muted, cursor: "pointer", fontSize: 11 }}
							>
								×
							</button>
						</div>
						{selectedWidget.kind === "plot_2d" && Boolean(selectedWidget.params.tangent) && (
							<label style={{ display: "flex", alignItems: "center", gap: 6 }}>
								<span>x₀={Number((selectedWidget.params.tangent as { x: number }).x).toFixed(1)}</span>
								<input
									type="range"
									min={((selectedWidget.params.xRange as [number, number]) ?? [-4, 4])[0]}
									max={((selectedWidget.params.xRange as [number, number]) ?? [-4, 4])[1]}
									step={0.1}
									value={Number((selectedWidget.params.tangent as { x: number }).x)}
									onChange={(e) =>
										handleLiveParamChange(selectedWidget, {
											tangent: { ...(selectedWidget.params.tangent as Record<string, unknown>), x: Number(e.target.value) },
										})
									}
									style={{ width: 92 }}
								/>
							</label>
						)}
						{selectedWidget.kind === "plot_2d" && Boolean(selectedWidget.params.integral) && (
							<label style={{ display: "flex", alignItems: "center", gap: 6 }}>
								<span>b={Number((selectedWidget.params.integral as { to: number }).to).toFixed(1)}</span>
								<input
									type="range"
									min={Number((selectedWidget.params.integral as { from: number }).from) + 0.1}
									max={((selectedWidget.params.xRange as [number, number]) ?? [-4, 4])[1]}
									step={0.1}
									value={Number((selectedWidget.params.integral as { to: number }).to)}
									onChange={(e) =>
										handleLiveParamChange(selectedWidget, {
											integral: { ...(selectedWidget.params.integral as Record<string, unknown>), to: Number(e.target.value) },
										})
									}
									style={{ width: 92 }}
								/>
							</label>
						)}
						{selectedWidget.kind === "physics_fbd" && selectedWidget.params.surface === "incline" && (
							<label style={{ display: "flex", alignItems: "center", gap: 6 }}>
								<span>θ={Math.round(Number(selectedWidget.params.inclineDeg ?? 30))}°</span>
								<input
									type="range"
									min={10}
									max={65}
									step={1}
									value={Number(selectedWidget.params.inclineDeg ?? 30)}
									onChange={(e) => handleLiveParamChange(selectedWidget, { inclineDeg: Number(e.target.value) })}
									style={{ width: 92 }}
								/>
							</label>
						)}
						{selectedWidget.kind === "physics_fbd" && typeof selectedWidget.params.mu === "number" && (
							<label style={{ display: "flex", alignItems: "center", gap: 6 }}>
								<span>μ={Number(selectedWidget.params.mu).toFixed(2)}</span>
								<input
									type="range"
									min={0}
									max={1.2}
									step={0.05}
									value={Number(selectedWidget.params.mu)}
									onChange={(e) => handleLiveParamChange(selectedWidget, { mu: Number(e.target.value) })}
									style={{ width: 92 }}
								/>
							</label>
						)}
					</div>
				)}
			</div>

			{/* Toggleable Teacher Subtitle Bar */}
			{showSubtitles && steps.length > 0 && steps[activeStepIdx]?.say && (
				<div
					style={{
						padding: "5px 12px",
						borderTop: `1px solid ${borderCol}`,
						backgroundColor: paletteKey === "chalk" ? "rgba(17, 30, 25, 0.94)" : "rgba(241, 239, 232, 0.96)",
						fontSize: 12,
						lineHeight: 1.45,
						display: "flex",
						alignItems: "baseline",
						gap: 8,
						flexShrink: 0,
					}}
				>
					<span
						style={{
							fontSize: 10,
							fontWeight: 600,
							color: palette.colors.yellow,
							whiteSpace: "nowrap",
							flexShrink: 0,
						}}
					>
						第 {activeStepIdx + 1} 步 · {steps[activeStepIdx]!.title}
					</span>
					<span
						style={{
							color: palette.colors.ink,
							display: "-webkit-box",
							WebkitLineClamp: 2,
							WebkitBoxOrient: "vertical",
							overflow: "hidden",
						}}
					>
						{steps[activeStepIdx]!.say}
					</span>
				</div>
			)}

			{/* Video-like Interactive Scrubber, Transport & Causal Dependency Chips */}
			{(steps.length > 0 || activeDeps.length > 0) && (() => {
				const totalMs = Math.max(1, timeline.totalDurationMs);
				const progressPct = Math.max(0, Math.min(100, (playheadMs / totalMs) * 100));
				const atEnd = steps.length > 0 && playheadMs >= timeline.totalDurationMs - 80;
				const hoverLoc = hoverTimeMs !== null ? locateTimelinePosition(timeline.segments, hoverTimeMs) : null;
				const hoverPct = hoverTimeMs !== null ? Math.max(0, Math.min(100, (hoverTimeMs / totalMs) * 100)) : 0;
				const msFromEvent = (clientX: number, rect: DOMRect) => {
					const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
					return Math.round(ratio * timeline.totalDurationMs);
				};

				return (
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							gap: 4,
							padding: "6px 10px 5px",
							borderTop: `1px solid ${borderCol}`,
							backgroundColor: barBg,
							fontSize: 11,
							flexShrink: 0,
						}}
					>
						{steps.length > 0 && (
							<div
								role="slider"
								aria-label="板书讲解进度"
								aria-valuemin={0}
								aria-valuemax={Math.round(timeline.totalDurationMs / 1000)}
								aria-valuenow={Math.round(playheadMs / 1000)}
								style={{
									position: "relative",
									height: 18,
									display: "flex",
									alignItems: "center",
									cursor: isScrubbing ? "grabbing" : "pointer",
									userSelect: "none",
									touchAction: "none",
								}}
								onPointerDown={(e) => {
									const rect = e.currentTarget.getBoundingClientRect();
									const targetMs = msFromEvent(e.clientX, rect);
									dragRef.current = {
										pointerId: e.pointerId,
										startX: e.clientX,
										didDrag: false,
										wasPlaying: isPlayingRef.current,
										lastMs: targetMs,
									};
									stopPlayback({ commitActive: false, cancelBackend: false });
									setIsScrubbing(true);
									setHoverTimeMs(targetMs);
									renderBoardAtTime(targetMs, { moveCamera: true });
									try {
										e.currentTarget.setPointerCapture(e.pointerId);
									} catch {
										/* ignore */
									}
								}}
								onPointerMove={(e) => {
									const rect = e.currentTarget.getBoundingClientRect();
									const targetMs = msFromEvent(e.clientX, rect);
									setHoverTimeMs(targetMs);
									if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
										if (Math.abs(e.clientX - dragRef.current.startX) > 4) {
											dragRef.current.didDrag = true;
										}
										dragRef.current.lastMs = targetMs;
										renderBoardAtTime(targetMs, { moveCamera: true });
									}
								}}
								onPointerUp={(e) => {
									const drag = dragRef.current;
									if (!drag || drag.pointerId !== e.pointerId) return;
									dragRef.current = null;
									setIsScrubbing(false);
									try {
										e.currentTarget.releasePointerCapture(e.pointerId);
									} catch {
										/* ignore */
									}
									if (drag.wasPlaying || !drag.didDrag) {
										playFromTime(drag.lastMs);
									}
								}}
								onPointerCancel={() => {
									dragRef.current = null;
									setIsScrubbing(false);
								}}
								onPointerLeave={() => {
									if (!dragRef.current) setHoverTimeMs(null);
								}}
							>
								{/* Hover tooltip */}
								{hoverLoc && hoverTimeMs !== null && (
									<div
										style={{
											position: "absolute",
											bottom: 22,
											left: `clamp(64px, ${hoverPct}%, calc(100% - 64px))`,
											transform: "translateX(-50%)",
											padding: "2px 7px",
											borderRadius: 5,
											border: `1px solid ${borderCol}`,
											backgroundColor: paletteKey === "chalk" ? "#0d1612" : "#1f1f1f",
											color: "#f5f5ef",
											fontSize: 10,
											whiteSpace: "nowrap",
											pointerEvents: "none",
											zIndex: 12,
											boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
										}}
									>
										第 {hoverLoc.stepIndex + 1} 步 · {hoverLoc.segment.title} · {formatClock(hoverTimeMs)}
									</div>
								)}
								{/* Track rail */}
								<div
									style={{
										position: "relative",
										width: "100%",
										height: 6,
										borderRadius: 999,
										backgroundColor: paletteKey === "chalk" ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.12)",
									}}
								>
									{/* Filled progress */}
									<div
										style={{
											position: "absolute",
											left: 0,
											top: 0,
											bottom: 0,
											width: `${progressPct}%`,
											borderRadius: 999,
											backgroundColor: palette.colors.yellow,
										}}
									/>
									{/* Step chapter divider ticks */}
									{timeline.segments.slice(1).map((seg) => (
										<div
											key={seg.stepId}
											style={{
												position: "absolute",
												left: `${(seg.startMs / totalMs) * 100}%`,
												top: -1,
												bottom: -1,
												width: 2,
												backgroundColor: barBg,
												pointerEvents: "none",
											}}
										/>
									))}
									{/* Playhead thumb */}
									<div
										style={{
											position: "absolute",
											left: `${progressPct}%`,
											top: "50%",
											width: isScrubbing ? 14 : 12,
											height: isScrubbing ? 14 : 12,
											borderRadius: "50%",
											backgroundColor: palette.colors.yellow,
											border: `2px solid ${barBg}`,
											transform: "translate(-50%, -50%)",
											boxShadow: "0 1px 4px rgba(0,0,0,0.45)",
											pointerEvents: "none",
										}}
									/>
								</div>
							</div>
						)}

						<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
							<div style={{ display: "flex", alignItems: "center", gap: 5 }}>
								<button
									type="button"
									onClick={() => handleJumpToStep(activeStepIdx - 1)}
									disabled={activeStepIdx <= 0}
									title="上一步"
									style={{ padding: "1px 6px", borderRadius: 4, border: `1px solid ${borderCol}`, background: "transparent", color: palette.colors.ink, cursor: "pointer" }}
								>
									‹
								</button>
								<button
									type="button"
									onClick={handlePlayToggle}
									title="播放 / 暂停（空格键）"
									style={{
										padding: "1px 8px",
										borderRadius: 4,
										border: `1px solid ${palette.colors.yellow}`,
										background: chipBg,
										color: palette.colors.yellow,
										cursor: "pointer",
										fontWeight: 600,
										whiteSpace: "nowrap",
									}}
								>
									{isPlaying ? "⏸ 暂停" : atEnd ? "↻ 重播" : "▶ 播放"}
								</button>
								<button
									type="button"
									onClick={() => handleJumpToStep(activeStepIdx + 1)}
									disabled={activeStepIdx >= steps.length - 1}
									title="下一步"
									style={{ padding: "1px 6px", borderRadius: 4, border: `1px solid ${borderCol}`, background: "transparent", color: palette.colors.ink, cursor: "pointer" }}
								>
									›
								</button>
								<span style={{ color: palette.colors.ink, fontVariantNumeric: "tabular-nums", fontSize: 11 }}>
									{formatClock(playheadMs)} / {formatClock(timeline.totalDurationMs)}
								</span>
								<span style={{ color: palette.colors.muted, whiteSpace: "nowrap" }}>
									{steps.length > 0 ? `第 ${Math.max(1, activeStepIdx + 1)}/${steps.length} 步` : ""}
								</span>
							</div>

							<div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
								{activeDeps.map((d) => (
									<span
										key={d.id}
										onMouseEnter={() => handleHoverDepChip(d.dependsOn)}
										onMouseLeave={() => handleHoverDepChip([])}
										title={d.reason ? `依据：${d.reason}` : `依赖：${d.dependsOn.join(", ")}`}
										style={{ padding: "1px 6px", borderRadius: 9999, border: `1px solid ${palette.colors.blue}`, color: palette.colors.blue, cursor: "help", fontSize: 10 }}
									>
										依据 {d.dependsOn.join("+")}
									</span>
								))}
								<button
									type="button"
									onClick={() => setShowSubtitles((v) => !v)}
									title={showSubtitles ? "隐藏口播字幕" : "显示口播字幕"}
									style={{
										padding: "1px 6px",
										borderRadius: 4,
										border: `1px solid ${showSubtitles ? palette.colors.green : borderCol}`,
										backgroundColor: showSubtitles ? chipBg : "transparent",
										color: showSubtitles ? palette.colors.green : palette.colors.muted,
										cursor: "pointer",
										fontSize: 10,
										whiteSpace: "nowrap",
									}}
								>
									字幕
								</button>
								<button
									type="button"
									onClick={handleCycleSpeed}
									title="切换讲解倍速（0.75x / 1.0x / 1.25x / 1.5x）"
									style={{
										padding: "1px 6px",
										borderRadius: 4,
										border: `1px solid ${borderCol}`,
										backgroundColor: chipBg,
										color: palette.colors.ink,
										cursor: "pointer",
										fontSize: 10,
										fontVariantNumeric: "tabular-nums",
										whiteSpace: "nowrap",
									}}
								>
									{formatSpeedLabel(playbackSpeed)}
								</button>
							</div>
						</div>
					</div>
				);
			})()}

			{/* Follow-Up / Interrupt Bar */}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 4,
					padding: "6px 8px",
					borderTop: `1px solid ${borderCol}`,
					backgroundColor: barBg,
					flexShrink: 0,
				}}
			>
				<div ref={dictationSlotRef} style={{ display: "flex", alignItems: "center" }} />
				<input
					type="text"
					value={followUp}
					onChange={(e) => setFollowUp(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.nativeEvent.isComposing) {
							e.preventDefault();
							void handleSubmitFollowUp();
						}
					}}
					placeholder={steps.length > 0 ? "圈画或输入追问…" : "输入数学/物理主题开讲…"}
					style={{
						flex: 1,
						minWidth: 0,
						height: 28,
						padding: "0 8px",
						borderRadius: 6,
						border: `1px solid ${borderCol}`,
						backgroundColor: paletteKey === "chalk" ? "rgba(0,0,0,0.28)" : "#fff",
						color: palette.colors.ink,
						fontSize: 12,
					}}
				/>
				<button
					type="button"
					onClick={() => void handleSubmitFollowUp()}
					style={{ height: 28, padding: "0 10px", borderRadius: 6, border: "none", backgroundColor: palette.colors.yellow, color: "#141d19", fontWeight: 600, fontSize: 11, cursor: "pointer", whiteSpace: "nowrap" }}
				>
					{steps.length > 0 ? "追问此处" : "开讲"}
				</button>
				<button
					type="button"
					onClick={handleToggleSendWithAnswer}
					title="下次发送主对话回答时自动附带黑板截图（仅视觉模型附加 PNG）"
					style={{
						height: 28,
						padding: "0 6px",
						borderRadius: 6,
						border: `1px solid ${settings.sendWithAnswer ? palette.colors.green : borderCol}`,
						backgroundColor: settings.sendWithAnswer ? chipBg : "transparent",
						color: settings.sendWithAnswer ? palette.colors.green : palette.colors.muted,
						fontSize: 10,
						cursor: "pointer",
						whiteSpace: "nowrap",
					}}
				>
					{settings.sendWithAnswer ? "已随答" : "随答"}
				</button>
			</div>
		</div>
	);
}

export function mountWhiteboardPanel(opts: MountBoardOptions): () => void {
	const wrapper = opts.container.ownerDocument.createElement("div");
	wrapper.style.cssText = "display:contents;";
	opts.container.append(wrapper);
	const root: Root = createRoot(wrapper);
	root.render(React.createElement(WhiteboardApp, opts));
	return () => {
		try {
			root.unmount();
		} catch {
			/* ignore */
		}
		wrapper.remove();
	};
}

function SettingsApp({
	ctx,
	signal,
	initialSettings,
}: {
	ctx: PluginFrontendContext;
	signal: AbortSignal;
	initialSettings: BoardSettings;
}) {
	const [s, setS] = useState<BoardSettings>(initialSettings);
	const [savedNote, setSavedNote] = useState<string | null>(null);
	const modelSlotRef = useRef<HTMLDivElement | null>(null);
	const thinkSlotRef = useRef<HTMLDivElement | null>(null);
	const thinkHandleRef = useRef<{ update(p: Partial<{ model: PluginModelValue | undefined; value: ThinkingLevel | undefined }>): void; dispose(): void } | null>(null);

	const savePatch = (patch: Partial<BoardSettings>) => {
		const next = { ...s, ...patch };
		setS(next);
		void ctx.call("settings.set", patch).then(() => {
			setSavedNote("已保存");
			window.setTimeout(() => setSavedNote(null), 1500);
		}).catch(() => {});
	};

	useEffect(() => {
		const mSlot = modelSlotRef.current;
		const tSlot = thinkSlotRef.current;
		if (!mSlot || !tSlot) return;
		const modelVal = s.lectureModel ? { provider: s.lectureModel.provider, id: s.lectureModel.id } : undefined;
		const mHandle = ctx.ui.mountModelPicker(
			mSlot,
			{
				value: modelVal,
				onChange: (val) => {
					savePatch({ lectureModel: val ? { provider: val.provider, id: val.id } : null });
					thinkHandleRef.current?.update({ model: val });
				},
			},
			{ signal },
		);
		const tHandle = ctx.ui.mountThinkingPicker(
			tSlot,
			{
				model: modelVal,
				value: (s.lectureThinkingLevel ?? undefined) as ThinkingLevel | undefined,
				onChange: (lvl) => savePatch({ lectureThinkingLevel: lvl ?? null }),
			},
			{ signal },
		);
		thinkHandleRef.current = tHandle;
		return () => {
			mHandle.dispose();
			tHandle.dispose();
			thinkHandleRef.current = null;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [ctx, signal]);

	return (
		<div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14, maxWidth: 560, fontSize: 13 }}>
			<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
				<h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Live Whiteboard 设置</h3>
				{savedNote && <span style={{ fontSize: 12, color: "var(--primary)" }}>{savedNote}</span>}
			</div>

			<label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
				<span>默认外观</span>
				<select
					value={s.themeMode}
					onChange={(e) => savePatch({ themeMode: e.target.value as BoardThemeMode })}
					style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--border)" }}
				>
					<option value="chalkboard">深炭绿黑板（推荐）</option>
					<option value="whiteboard">浅色学术白板</option>
					<option value="system">跟随 LearnHarness 主题</option>
				</select>
			</label>

			<label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
				<span>数学/物理推导时自动展开右侧黑板（Mode A）</span>
				<input type="checkbox" checked={s.autoOpenOnDerivation} onChange={(e) => savePatch({ autoOpenOnDerivation: e.target.checked })} />
			</label>

			<label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
				<span>语音来源</span>
				<select
					value={s.voiceSource}
					onChange={(e) => savePatch({ voiceSource: e.target.value as VoiceSourceMode })}
					style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--border)" }}
				>
					<option value="auto">自动（优先联动 Live2D Companion，否则系统语音）</option>
					<option value="system">强制系统内置语音</option>
					<option value="muted">静音（仅动画）</option>
				</select>
			</label>

			<label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
				<span>语速 ({s.speechRate.toFixed(1)}×)</span>
				<input type="range" min={0.7} max={1.5} step={0.1} value={s.speechRate} onChange={(e) => savePatch({ speechRate: Number(e.target.value) })} />
			</label>

			<label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
				<span>笔迹动画速度 ({s.animationSpeed.toFixed(1)}×)</span>
				<input type="range" min={0.6} max={1.8} step={0.1} value={s.animationSpeed} onChange={(e) => savePatch({ animationSpeed: Number(e.target.value) })} />
			</label>

			<div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
				<span style={{ fontWeight: 500 }}>Mode B「板书精讲」指定模型（留空默认跟随当前会话强模型）</span>
				<div ref={modelSlotRef} />
				<div ref={thinkSlotRef} />
			</div>
		</div>
	);
}

export function mountWhiteboardSettings(
	ctx: PluginFrontendContext,
	container: HTMLElement,
	signal: AbortSignal,
	initialSettings: BoardSettings = DEFAULT_BOARD_SETTINGS,
): () => void {
	const wrapper = container.ownerDocument.createElement("div");
	container.append(wrapper);
	const root: Root = createRoot(wrapper);
	root.render(React.createElement(SettingsApp, { ctx, signal, initialSettings }));
	return () => {
		try {
			root.unmount();
		} catch {
			/* ignore */
		}
		wrapper.remove();
	};
}
