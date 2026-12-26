/**
 * Voice & animation beat choreographer.
 * Priority:
 *  1) Optional `window.__lhLive2dBridge` (with speech lock mutex so Live2D never double-speaks!)
 *  2) Built-in macOS `/usr/bin/say` 16kHz mono WAV (real AudioBuffer.duration sync)
 *  3) Cross-platform browser `window.speechSynthesis` (<= 60-char chunked + watchdog)
 * Handles suspended AudioContext gracefully without deadlocking animations.
 */

import type { BoardExpression, VoiceSourceMode } from "../core/types.ts";

export interface LhLive2dCompanionBridge {
	readonly version: 1;
	isAvailable(): boolean;
	acquireSpeechLock(owner: string): boolean;
	releaseSpeechLock(owner: string): void;
	prefetchStep(text: string): Promise<void>;
	speakStep(req: {
		stepId: string;
		text: string;
		expression?: BoardExpression;
		onStart?: (info: { durationMs: number; engine: string }) => void;
		onEnd?: () => void;
		onError?: (reason: string) => void;
	}): { cancel(): void };
	stop(stepId?: string): void;
	react(expression: BoardExpression, bubble?: string): void;
}

declare global {
	interface Window {
		__lhLive2dBridge?: LhLive2dCompanionBridge;
	}
}

export interface PlaybackHandle {
	cancel(): void;
	done: Promise<void>;
}

const LOCK_OWNER = "live-whiteboard";

function base64ToArrayBuffer(b64: string): ArrayBuffer {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out.buffer;
}

function splitShortSentences(text: string, maxLen = 60): string[] {
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return [];
	const parts = clean.split(/(?<=[。！？；.!?;，,])\s*/);
	const chunks: string[] = [];
	let cur = "";
	for (const p of parts) {
		if (!p) continue;
		if ((cur + p).length <= maxLen) {
			cur += p;
		} else {
			if (cur) chunks.push(cur);
			cur = p.length > maxLen ? p.slice(0, maxLen) : p;
			if (p.length > maxLen) {
				let rest = p.slice(maxLen);
				while (rest.length > 0) {
					chunks.push(rest.slice(0, maxLen));
					rest = rest.slice(maxLen);
				}
				cur = "";
			}
		}
	}
	if (cur) chunks.push(cur);
	return chunks;
}

export function estimateSpeechMs(text: string, rate = 1.0): number {
	const zh = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
	const other = Math.max(0, text.length - zh);
	const base = zh * 240 + other * 65 + 700;
	return Math.max(1200, Math.min(18_000, Math.round(base / Math.max(0.7, rate))));
}

export class VoiceChoreographer {
	private callSay: (text: string, rate: number) => Promise<{ audioBase64?: string; contentType?: string; fallback?: string }>;
	private onAudioBlocked: (blocked: boolean) => void;
	private onEngineChange: (label: string) => void;
	private audioCtx: AudioContext | null = null;
	private activeSource: AudioBufferSourceNode | null = null;
	private activeBridgeCancel: (() => void) | null = null;
	private activeTimer: number | null = null;
	private lockedBridge = false;
	private gen = 0;
	private wavCache = new Map<string, Promise<AudioBuffer | null>>();

	constructor(opts: {
		callSay: (text: string, rate: number) => Promise<{ audioBase64?: string; contentType?: string; fallback?: string }>;
		onAudioBlocked: (blocked: boolean) => void;
		onEngineChange: (label: string) => void;
	}) {
		this.callSay = opts.callSay;
		this.onAudioBlocked = opts.onAudioBlocked;
		this.onEngineChange = opts.onEngineChange;
	}

	private getBridge(mode: VoiceSourceMode): LhLive2dCompanionBridge | null {
		if (mode === "system" || mode === "muted") return null;
		const bridge = typeof window !== "undefined" ? window.__lhLive2dBridge : undefined;
		if (bridge && bridge.version === 1 && bridge.isAvailable()) return bridge;
		return null;
	}

	private ensureAudioContext(): AudioContext | null {
		if (typeof window === "undefined") return null;
		const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!Ctor) return null;
		if (!this.audioCtx || this.audioCtx.state === "closed") {
			this.audioCtx = new Ctor();
		}
		if (this.audioCtx.state === "suspended") {
			void this.audioCtx.resume().catch(() => {});
		}
		return this.audioCtx;
	}

	unlockAudio(): void {
		const ctx = this.ensureAudioContext();
		if (ctx && ctx.state === "running") {
			this.onAudioBlocked(false);
		} else if (ctx) {
			void ctx.resume().then(() => {
				if (ctx.state === "running") this.onAudioBlocked(false);
			}).catch(() => {});
		}
	}

	private releaseLock(): void {
		if (this.lockedBridge) {
			this.lockedBridge = false;
			try {
				window.__lhLive2dBridge?.releaseSpeechLock(LOCK_OWNER);
			} catch {
				/* ignore */
			}
		}
	}

	prefetch(text: string, mode: VoiceSourceMode, rate: number): void {
		if (mode === "muted" || !text.trim()) return;
		const bridge = this.getBridge(mode);
		if (bridge) {
			void bridge.prefetchStep(text).catch(() => {});
			return;
		}
		void this.fetchSayBuffer(text, rate);
	}

	private fetchSayBuffer(text: string, rate: number): Promise<AudioBuffer | null> {
		const key = `${rate.toFixed(2)}:${text}`;
		const hit = this.wavCache.get(key);
		if (hit) return hit;
		const p = this.callSay(text, rate)
			.then(async (res) => {
				if (!res?.audioBase64) return null;
				const ctx = this.ensureAudioContext();
				if (!ctx) return null;
				return await ctx.decodeAudioData(base64ToArrayBuffer(res.audioBase64));
			})
			.catch(() => null);
		if (this.wavCache.size > 16) {
			const first = this.wavCache.keys().next().value;
			if (first !== undefined) this.wavCache.delete(first);
		}
		this.wavCache.set(key, p);
		return p;
	}

	speak(
		req: {
			stepId: string;
			text: string;
			expression?: BoardExpression;
			mode: VoiceSourceMode;
			rate: number;
			animationSpeed: number;
			startOffsetMs?: number;
			onActualDuration?: (baseDurationMs: number) => void;
		},
		onDrawDuration: (drawMs: number) => void,
	): PlaybackHandle {
		this.stop();
		const myGen = this.gen;
		const text = req.text.trim();
		const startOffsetMs = Math.max(0, req.startOffsetMs ?? 0);
		const estMs = estimateSpeechMs(text, req.rate);
		const beatDraw = (totalMs: number) =>
			Math.max(500, Math.min(4500, Math.round((totalMs * 0.62) / Math.max(0.5, req.animationSpeed))));

		if (req.mode === "muted" || !text) {
			this.onEngineChange("静音");
			const d = Math.max(1200, Math.round(2200 / Math.max(0.5, req.animationSpeed)));
			const remaining = Math.max(250, d - startOffsetMs);
			onDrawDuration(Math.round(d * 0.62));
			const done = new Promise<void>((resolve) => {
				this.activeTimer = window.setTimeout(() => {
					this.activeTimer = null;
					resolve();
				}, remaining);
			});
			return { cancel: () => this.stop(), done };
		}

		const bridge = this.getBridge(req.mode);
		if (bridge) {
			this.onEngineChange("Live2D 联动");
			if (!this.lockedBridge) {
				this.lockedBridge = bridge.acquireSpeechLock(LOCK_OWNER);
			}
			let spokenText = text;
			if (startOffsetMs > 0) {
				const clauses = splitShortSentences(text, 35);
				if (clauses.length > 1) {
					const frac = Math.min(0.95, startOffsetMs / Math.max(1, estMs));
					const skip = Math.min(clauses.length - 1, Math.floor(frac * clauses.length));
					spokenText = clauses.slice(skip).join("");
				}
			}
			let settled = false;
			const done = new Promise<void>((resolve) => {
				const finish = () => {
					if (settled) return;
					settled = true;
					this.activeBridgeCancel = null;
					resolve();
				};
				let started = false;
				const fallbackTimer = window.setTimeout(() => {
					if (!started && this.gen === myGen) {
						onDrawDuration(beatDraw(estMs));
					}
				}, 900);
				const handle = bridge.speakStep({
					stepId: req.stepId,
					text: spokenText,
					expression: req.expression,
					onStart: (info) => {
						window.clearTimeout(fallbackTimer);
						started = true;
						if (this.gen !== myGen) return;
						if (startOffsetMs === 0 && info.durationMs > 0) {
							req.onActualDuration?.(Math.round(info.durationMs * req.rate));
						}
						onDrawDuration(beatDraw(info.durationMs || estMs));
					},
					onEnd: () => {
						window.clearTimeout(fallbackTimer);
						finish();
					},
					onError: () => {
						window.clearTimeout(fallbackTimer);
						if (this.gen !== myGen) {
							finish();
							return;
						}
						this.playBrowserFallback(text, req.rate, myGen, startOffsetMs, () => {
							onDrawDuration(beatDraw(estMs));
							finish();
						});
					},
				});
				this.activeBridgeCancel = () => {
					window.clearTimeout(fallbackTimer);
					handle.cancel();
					finish();
				};
			});
			return { cancel: () => this.stop(), done };
		}

		// Built-in system voice: macOS `/usr/bin/say` WAV -> WebAudio, else browser SpeechSynthesis
		const done = new Promise<void>((resolve) => {
			void this.fetchSayBuffer(text, req.rate).then((buffer) => {
				if (this.gen !== myGen) {
					resolve();
					return;
				}
				const ctx = this.ensureAudioContext();
				if (buffer && ctx) {
					const totalMs = Math.round(buffer.duration * 1000);
					req.onActualDuration?.(Math.round(totalMs * req.rate));
					const offsetSec = Math.min(Math.max(0, startOffsetMs / 1000), Math.max(0, buffer.duration - 0.12));
					if (ctx.state === "suspended") {
						this.onAudioBlocked(true);
						this.onEngineChange("待开启语音");
						onDrawDuration(beatDraw(totalMs));
						const remMs = Math.max(250, Math.round((buffer.duration - offsetSec) * 1000));
						this.activeTimer = window.setTimeout(() => {
							this.activeTimer = null;
							resolve();
						}, remMs);
						return;
					}
					this.onAudioBlocked(false);
					this.onEngineChange("系统语音");
					onDrawDuration(beatDraw(totalMs));
					const src = ctx.createBufferSource();
					src.buffer = buffer;
					src.connect(ctx.destination);
					this.activeSource = src;
					src.onended = () => {
						if (this.activeSource === src) this.activeSource = null;
						resolve();
					};
					try {
						src.start(0, offsetSec);
					} catch {
						this.activeSource = null;
						resolve();
					}
					return;
				}
				// Cross-platform browser speechSynthesis fallback
				this.onEngineChange("浏览器语音");
				onDrawDuration(beatDraw(estMs));
				this.playBrowserFallback(text, req.rate, myGen, startOffsetMs, resolve);
			});
		});

		return { cancel: () => this.stop(), done };
	}

	private playBrowserFallback(
		text: string,
		rate: number,
		myGen: number,
		startOffsetMs: number,
		onDone: () => void,
	): void {
		const synth =
			typeof window !== "undefined"
				? (window as Window & { speechSynthesis?: SpeechSynthesis }).speechSynthesis
				: undefined;
		if (!synth) {
			const ms = Math.max(250, estimateSpeechMs(text, rate) - startOffsetMs);
			this.activeTimer = globalThis.setTimeout(() => {
				this.activeTimer = null;
				onDone();
			}, ms) as unknown as number;
			return;
		}
		const chunks = splitShortSentences(text, 60);
		if (chunks.length === 0) {
			onDone();
			return;
		}
		const estMs = estimateSpeechMs(text, rate);
		let idx =
			startOffsetMs > 0 && chunks.length > 1
				? Math.min(chunks.length - 1, Math.floor((startOffsetMs / Math.max(1, estMs)) * chunks.length))
				: 0;
		const speakNext = () => {
			if (this.gen !== myGen || idx >= chunks.length) {
				onDone();
				return;
			}
			const chunk = chunks[idx++]!;
			const utter = new SpeechSynthesisUtterance(chunk);
			utter.rate = Math.max(0.7, Math.min(1.6, rate));
			utter.lang = /[\u4e00-\u9fff]/.test(chunk) ? "zh-CN" : "en-US";
			let finished = false;
			const finish = () => {
				if (finished) return;
				finished = true;
				if (this.activeTimer !== null) {
					globalThis.clearTimeout(this.activeTimer);
					this.activeTimer = null;
				}
				speakNext();
			};
			// Watchdog prevents Chromium long-utterance hang
			this.activeTimer = globalThis.setTimeout(
				finish,
				Math.max(4000, estimateSpeechMs(chunk, rate) + 2500),
			) as unknown as number;
			utter.onend = finish;
			utter.onerror = finish;
			try {
				synth.speak(utter);
			} catch {
				finish();
			}
		};
		try {
			synth.cancel();
		} catch {
			/* ignore */
		}
		speakNext();
	}

	finishQueue(): void {
		this.releaseLock();
	}

	stop(): void {
		this.gen += 1;
		if (this.activeBridgeCancel) {
			const c = this.activeBridgeCancel;
			this.activeBridgeCancel = null;
			c();
		}
		if (this.activeSource) {
			try {
				this.activeSource.onended = null;
				this.activeSource.stop();
				this.activeSource.disconnect();
			} catch {
				/* ignore */
			}
			this.activeSource = null;
		}
		if (this.activeTimer !== null) {
			window.clearTimeout(this.activeTimer);
			this.activeTimer = null;
		}
		if (typeof window !== "undefined" && "speechSynthesis" in window) {
			try {
				window.speechSynthesis.cancel();
			} catch {
				/* ignore */
			}
		}
		this.releaseLock();
	}

	dispose(): void {
		this.stop();
		this.wavCache.clear();
		if (this.audioCtx) {
			void this.audioCtx.close().catch(() => {});
			this.audioCtx = null;
		}
	}
}
