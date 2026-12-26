/**
 * Pure video-like timeline model for Live Whiteboard playback & scrubbing.
 * Runs identically in Node tests and the browser UI.
 */

import type { CompiledStep } from "./types.ts";

export const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export function snapPlaybackSpeed(value: number | undefined): PlaybackSpeed {
	if (typeof value !== "number" || !Number.isFinite(value)) return 1;
	let best: PlaybackSpeed = 1;
	let bestDiff = Infinity;
	for (const s of PLAYBACK_SPEEDS) {
		const d = Math.abs(s - value);
		if (d < bestDiff) {
			bestDiff = d;
			best = s;
		}
	}
	return best;
}

export function formatSpeedLabel(speed: number): string {
	if (speed === 1) return "1.0x";
	if (speed === 1.5) return "1.5x";
	return `${speed}x`;
}

/** Matches VoiceChoreographer's CJK/English speaking duration estimate at rate=1.0. */
export function estimateStepBaseMs(say: string): number {
	const clean = say.trim();
	if (!clean) return 2200;
	const zh = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
	const other = Math.max(0, clean.length - zh);
	const base = zh * 240 + other * 65 + 700;
	return Math.max(1800, Math.min(18_000, Math.round(base)));
}

export interface TimelineSegment {
	stepIndex: number;
	stepId: string;
	seq: number;
	title: string;
	say: string;
	startMs: number;
	endMs: number;
	durationMs: number;
	drawDurationMs: number;
}

export interface TimelineModel {
	segments: TimelineSegment[];
	totalDurationMs: number;
}

export function buildTimeline(
	steps: readonly CompiledStep[],
	measuredBaseMsByStepId: ReadonlyMap<string, number> = new Map(),
	speed = 1,
): TimelineModel {
	const safeSpeed = Math.max(0.5, speed);
	const segments: TimelineSegment[] = [];
	let cursor = 0;

	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		const hasManim = step.animations.some((a) => a.kind === "manim_actor");
		const rawBaseMs = measuredBaseMsByStepId.get(step.id) ?? estimateStepBaseMs(step.say);
		const baseMs = hasManim ? Math.max(3800, rawBaseMs) : rawBaseMs;
		const durationMs = Math.max(600, Math.round(baseMs / safeSpeed));
		const drawDurationMs = hasManim
			? Math.max(1800, Math.min(7000, Math.round(durationMs * 0.85)))
			: Math.max(500, Math.min(4500, Math.round(durationMs * 0.62)));
		segments.push({
			stepIndex: i,
			stepId: step.id,
			seq: step.seq,
			title: step.title,
			say: step.say,
			startMs: cursor,
			endMs: cursor + durationMs,
			durationMs,
			drawDurationMs,
		});
		cursor += durationMs;
	}

	return { segments, totalDurationMs: cursor };
}

export interface TimelineLocation {
	stepIndex: number;
	segment: TimelineSegment;
	localMs: number;
	stepProgress: number;
	drawProgress: number;
	atEnd: boolean;
}

export function locateTimelinePosition(
	segments: readonly TimelineSegment[],
	timeMs: number,
): TimelineLocation | null {
	if (segments.length === 0) return null;
	const last = segments[segments.length - 1]!;
	const totalMs = last.endMs;
	const t = Math.max(0, Math.min(totalMs, Number.isFinite(timeMs) ? timeMs : 0));

	if (t >= totalMs - 1) {
		return {
			stepIndex: last.stepIndex,
			segment: last,
			localMs: last.durationMs,
			stepProgress: 1,
			drawProgress: 1,
			atEnd: true,
		};
	}

	let seg = segments[0]!;
	for (let i = 0; i < segments.length; i++) {
		const s = segments[i]!;
		if (t >= s.startMs && t < s.endMs) {
			seg = s;
			break;
		}
	}
	const localMs = Math.max(0, Math.min(seg.durationMs, t - seg.startMs));
	const stepProgress = seg.durationMs > 0 ? localMs / seg.durationMs : 1;
	const drawProgress = seg.drawDurationMs > 0 ? Math.min(1, localMs / seg.drawDurationMs) : 1;
	return {
		stepIndex: seg.stepIndex,
		segment: seg,
		localMs,
		stepProgress,
		drawProgress,
		atEnd: false,
	};
}

export function formatClock(ms: number): string {
	const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
	const m = Math.floor(totalSec / 60);
	const s = totalSec % 60;
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
