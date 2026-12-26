import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildTimeline,
	formatClock,
	locateTimelinePosition,
	snapPlaybackSpeed,
	syncFrameBoxHeights,
	type CompiledStep,
	type ExcalidrawElementLike,
} from "../src/core/index.ts";

function makeStep(id: string, seq: number, title: string, say: string): CompiledStep {
	return {
		id,
		seq,
		title,
		say,
		source: "standalone",
		frameId: "f1",
		focusIds: [],
		skeletons: [],
		eraseIds: [],
		mathAssets: [],
		animations: [],
		parametricWidgets: [],
		dependencies: [],
		createdAt: new Date().toISOString(),
	};
}

function makeEl(id: string, over: Partial<ExcalidrawElementLike>): ExcalidrawElementLike {
	return {
		id,
		type: "rectangle",
		x: 0,
		y: 0,
		width: 100,
		height: 40,
		version: 1,
		versionNonce: 1,
		isDeleted: false,
		...over,
	};
}

describe("video timeline engine & frame auto-height", () => {
	it("scales segment durations across playback speeds and honors measured overrides", () => {
		const steps = [
			makeStep("s1", 1, "勾股定理", "我们先画出直角三角形并标出三条边。"),
			makeStep("s2", 2, "面积拼图", "用四个全等直角三角形拼成一个大正方形。"),
		];
		const measured = new Map<string, number>([["s1", 4000]]);

		const tl1 = buildTimeline(steps, measured, 1);
		assert.equal(tl1.segments[0]!.durationMs, 4000);
		assert.equal(tl1.segments[1]!.startMs, 4000);
		assert.equal(tl1.totalDurationMs, tl1.segments[1]!.endMs);

		const tl15 = buildTimeline(steps, measured, 1.5);
		assert.ok(tl15.segments[0]!.durationMs < tl1.segments[0]!.durationMs);
		assert.equal(tl15.segments[0]!.durationMs, Math.round(4000 / 1.5));

		const tl075 = buildTimeline(steps, measured, 0.75);
		assert.equal(tl075.segments[0]!.durationMs, Math.round(4000 / 0.75));
	});

	it("locates start, mid-step draw progress, chapter boundary, and end cleanly", () => {
		const steps = [
			makeStep("s1", 1, "一", ""),
			makeStep("s2", 2, "二", ""),
		];
		const measured = new Map([["s1", 4000], ["s2", 4000]]);
		const { segments, totalDurationMs } = buildTimeline(steps, measured, 1);

		const atZero = locateTimelinePosition(segments, 0)!;
		assert.equal(atZero.stepIndex, 0);
		assert.equal(atZero.drawProgress, 0);
		assert.equal(atZero.atEnd, false);

		const midDraw = locateTimelinePosition(segments, 1000)!;
		assert.equal(midDraw.stepIndex, 0);
		assert.ok(midDraw.drawProgress > 0 && midDraw.drawProgress < 1);
		assert.equal(midDraw.stepProgress, 0.25);

		const boundary = locateTimelinePosition(segments, 4000)!;
		assert.equal(boundary.stepIndex, 1);
		assert.equal(boundary.localMs, 0);

		const end = locateTimelinePosition(segments, totalDurationMs + 500)!;
		assert.equal(end.stepIndex, 1);
		assert.equal(end.atEnd, true);
		assert.equal(end.drawProgress, 1);

		assert.equal(locateTimelinePosition([], 100), null);
	});

	it("formats clock labels and snaps playback speed", () => {
		assert.equal(formatClock(0), "00:00");
		assert.equal(formatClock(65_400), "01:05");
		assert.equal(snapPlaybackSpeed(1.22), 1.25);
		assert.equal(snapPlaybackSpeed(undefined), 1);
	});

	it("expands overflowing isFrameBox rectangles to enclose later elements", () => {
		const frame = makeEl("f1", {
			x: 100,
			y: 100,
			width: 860,
			height: 600,
			customData: { aiOwner: true, isFrameBox: true },
		});
		const insideTop = makeEl("eq1", {
			x: 150,
			y: 200,
			width: 200,
			height: 50,
			customData: { aiOwner: true },
		});
		const overflowBottom = makeEl("eq4", {
			x: 150,
			y: 920,
			width: 300,
			height: 60,
			customData: { aiOwner: true },
		});
		const otherCol = makeEl("other", {
			x: 1400,
			y: 1200,
			width: 200,
			height: 60,
			customData: { aiOwner: true },
		});
		const studentStroke = makeEl("stu", {
			x: 150,
			y: 1500,
			width: 40,
			height: 40,
		});

		const updated = syncFrameBoxHeights([frame, insideTop, overflowBottom, otherCol, studentStroke]);
		const fNext = updated.find((e) => e.id === "f1")!;
		// Must enclose eq4 bottom (980) + 44px padding - 100 = 924, NOT stretched by otherCol or student ink
		assert.equal(fNext.height, 924);
		assert.equal(fNext.version, 2);
		assert.equal(updated.find((e) => e.id === "eq4")!.version, 1);
	});

	it("gives manim_actor steps longer smooth drawDurationMs for playback and scrubbing", () => {
		const step = makeStep("anim_step", 1, "弦图动画", "观察平移");
		step.animations.push({
			elementId: "a1",
			kind: "manim_actor",
			colorRole: "blue",
			bbox: { x: 0, y: 0, width: 400, height: 300 },
		});
		const tl = buildTimeline([step], new Map(), 1);
		assert.ok(tl.segments[0]!.durationMs >= 3800);
		assert.ok(tl.segments[0]!.drawDurationMs >= 1800);
	});
});
