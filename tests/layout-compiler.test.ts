import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileBoardStep, createCompilerState, normalizeRawStep } from "../src/core/index.ts";

const fakeMeasure = (latex: string, display: boolean, fontSize: number) => ({
	hash: `h_${latex.length}_${display ? "d" : "i"}`,
	svg: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><defs/><text>${latex}</text></svg>`,
	widthPx: Math.max(60, latex.length * (fontSize / 2)),
	heightPx: display ? 48 : 30,
	latex,
	display,
});

describe("layout-compiler deterministic math & physics widgets", () => {
	it("places frames right/below/new_row and propagates formula dependsOn", () => {
		const state = createCompilerState();
		const s1 = normalizeRawStep({
			title: "框架与公式",
			say: "列出基本方程",
			ops: [
				{ op: "frame", id: "f1", title: "一、推导", place: "right" },
				{ op: "formula", id: "eq1", latex: "F=ma", tag: "(1)" },
				{ op: "formula", id: "eq2", latex: "a=\\frac{F}{m}", dependsOn: ["eq1"], reason: "两边同除以 m" },
			],
		})!;
		const c1 = compileBoardStep(s1, state, fakeMeasure, "teacher");
		assert.equal(c1.dependencies.length, 1);
		assert.deepEqual(c1.dependencies[0], { id: "eq2", dependsOn: ["eq1"], reason: "两边同除以 m" });

		const s2 = normalizeRawStep({
			title: "第二栏",
			say: "向右展开",
			ops: [{ op: "frame", id: "f2", title: "二、右栏", place: "right" }],
		})!;
		const c2 = compileBoardStep(s2, state, fakeMeasure, "teacher");
		assert.ok(c2.frameId === "f2");
		assert.ok(state.frames[1]!.x > state.frames[0]!.x);

		const s3 = normalizeRawStep({
			title: "新行",
			say: "另起一行",
			ops: [{ op: "frame", id: "f3", title: "三、总结", place: "new_row" }],
		})!;
		compileBoardStep(s3, state, fakeMeasure, "teacher");
		assert.ok(state.frames[2]!.y > state.frames[0]!.y);
		assert.equal(state.frames[2]!.x, state.frames[0]!.x);
	});

	it("compiles plot_2d with curves, intersections, tangent, and integral shading", () => {
		const state = createCompilerState();
		const step = normalizeRawStep({
			title: "函数图像",
			say: "画出抛物线与直线交点、切线和定积分",
			ops: [
				{
					op: "plot_2d",
					id: "p1",
					xRange: [-3, 4],
					yRange: [-2, 10],
					intersections: true,
					curves: [
						{ id: "c1", expr: "x^2", label: "y=x^2", color: "blue" },
						{ id: "c2", expr: "2x+3", label: "y=2x+3", color: "red" },
					],
					tangent: { curveId: "c1", x: 1, label: "切线" },
					integral: { curveId: "c1", from: 0, to: 2 },
				},
			],
		})!;
		const compiled = compileBoardStep(step, state, fakeMeasure, "standalone");
		assert.equal(compiled.parametricWidgets.length, 1);
		assert.equal(compiled.parametricWidgets[0]!.kind, "plot_2d");
		assert.ok(compiled.skeletons.some((s) => s.type === "line"));
		assert.ok(compiled.skeletons.some((s) => s.type === "ellipse")); // tangent & intersection markers
		assert.ok(compiled.skeletons.some((s) => typeof s.text === "string" && s.text.includes("(-1.00, 1.00)")));
		assert.ok(compiled.skeletons.some((s) => typeof s.text === "string" && s.text.includes("S ≈ 2.67")));
	});

	it("compiles physics_fbd with orthogonal decomposition and non-overlapping labels", () => {
		const state = createCompilerState();
		const step = normalizeRawStep({
			title: "斜面受力",
			say: "分解重力",
			ops: [
				{
					op: "physics_fbd",
					id: "fbd1",
					surface: "incline",
					inclineDeg: 30,
					mu: 0.2,
					forces: [
						{ id: "mg", label: "mg", angleDeg: -90, magnitude: 1.3, color: "red", decompose: true },
						{ id: "N", label: "N", angleDeg: 60, magnitude: 1.0, color: "blue" },
					],
				},
			],
		})!;
		const compiled = compileBoardStep(step, state, fakeMeasure, "teacher");
		assert.equal(compiled.parametricWidgets.length, 1);
		assert.equal(compiled.parametricWidgets[0]!.kind, "physics_fbd");
		const labels = compiled.skeletons.filter((s) => s.type === "text" && typeof s.text === "string");
		assert.ok(labels.some((l) => (l.text as string).includes("sinθ")));
		assert.ok(labels.some((l) => (l.text as string).includes("cosθ")));

		// Force arrow labels should not share exact identical boxes
		const fLabels = labels.filter((l) => l.text === "mg" || l.text === "mg sinθ" || l.text === "mg cosθ");
		for (let i = 0; i < fLabels.length; i++) {
			for (let j = i + 1; j < fLabels.length; j++) {
				const a = fLabels[i] as { x: number; y: number; width: number; height: number };
				const b = fLabels[j] as { x: number; y: number; width: number; height: number };
				const overlaps = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
				assert.equal(overlaps, false, `Labels overlapped: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
			}
		}
	});

	it("compiles geometry_fig with vertices, segments, and right-angle marker", () => {
		const state = createCompilerState();
		const step = normalizeRawStep({
			title: "直角三角形",
			say: "标出直角符号",
			ops: [
				{
					op: "geometry_fig",
					id: "geo1",
					title: "Rt△ABC",
					vertices: [
						{ id: "A", x: 0, y: 0 },
						{ id: "B", x: 4, y: 0 },
						{ id: "C", x: 0, y: 3 },
					],
					segments: [
						{ from: "A", to: "B" },
						{ from: "B", to: "C" },
						{ from: "C", to: "A" },
					],
					rightAngles: [{ vertex: "A", a: "B", b: "C" }],
				},
			],
		})!;
		const compiled = compileBoardStep(step, state, fakeMeasure, "teacher");
		assert.equal(compiled.parametricWidgets.length, 1);
		assert.equal(compiled.parametricWidgets[0]!.kind, "geometry_fig");
		assert.ok(compiled.skeletons.filter((s) => s.type === "line").length >= 4); // 3 sides + right angle corner
	});

	it("compiles geometry_fig polygons resolving both vertex IDs and coords", () => {
		const state = createCompilerState();
		const step = normalizeRawStep({
			title: "着色三角形",
			say: "标出直角三角形阴影面积",
			ops: [
				{
					op: "geometry_fig",
					id: "geo_poly",
					bounds: [0, 0, 6, 6],
					vertices: [
						{ id: "A", x: 0, y: 0 },
						{ id: "B", x: 3, y: 0 },
						{ id: "C", x: 0, y: 4 },
					],
					polygons: [
						{ id: "tri", points: ["A", "B", "C"], color: "blue", fill: "blue", label: "ab/2" },
						{ id: "sq", points: [[3, 0], [6, 0], [6, 3], [3, 3]], color: "red", fill: "red", label: "a²" },
					],
				},
			],
		})!;
		const compiled = compileBoardStep(step, state, fakeMeasure, "standalone");
		const polys = compiled.skeletons.filter((s) => (s.customData as { polygon?: boolean } | undefined)?.polygon);
		assert.equal(polys.length, 2);
		assert.ok(compiled.skeletons.some((s) => s.text === "ab/2"));
		assert.ok(compiled.skeletons.some((s) => s.text === "a²"));
	});

	it("compiles animate_fig rigid translate+rotate, fadeOut omission, and morph phase", () => {
		const state = createCompilerState();
		const s1 = normalizeRawStep({
			title: "勾股弦图",
			say: "四个三角形平移旋转重排",
			ops: [
				{
					op: "animate_fig",
					id: "pyth",
					title: "面积重排",
					bounds: [0, 0, 7, 7],
					guides: [{ points: [[0, 0], [7, 0], [7, 7], [0, 7]], closed: true }],
					actors: [
						{
							id: "t1",
							kind: "polygon",
							points: [[0, 0], [3, 0], [0, 4]],
							translate: [1, 1],
							rotateDeg: 90,
							pivot: [0, 0],
							color: "blue",
							fill: "blue",
							label: "t1",
							startT: 0,
							endT: 0.7,
						},
						{
							id: "ghost",
							kind: "polygon",
							points: [[3, 0], [7, 3], [4, 7], [0, 4]],
							color: "red",
							fill: "red",
							fadeOut: true,
							startT: 0.5,
							endT: 1,
						},
					],
				},
			],
		})!;
		const c1 = compileBoardStep(s1, state, fakeMeasure, "standalone");
		assert.equal(c1.parametricWidgets[0]!.kind, "animate_fig");
		const manimAnims = c1.animations.filter((a) => a.kind === "manim_actor");
		assert.equal(manimAnims.length, 2);
		const t1Actor = manimAnims[0]!.actor!;
		assert.ok(t1Actor.fromPoints?.length === 3);
		assert.ok(Number.isFinite(t1Actor.translatePx![0]) && t1Actor.translatePx![1] < 0); // +y moves up -> -px
		assert.ok(t1Actor.rotateRad! < 0); // CCW math +90° -> negative screen angle
		// fadeOut actor must NOT emit a final resting Excalidraw polygon skeleton
		const restingPolys = c1.skeletons.filter((s) => (s.customData as { polygon?: boolean } | undefined)?.polygon);
		assert.equal(restingPolys.length, 1);

		// Morph reuses widgetId and erases previous elements cleanly
		const s2 = normalizeRawStep({
			title: "第二步重排",
			say: "继续动画",
			ops: [
				{
					op: "morph",
					widgetId: "pyth",
					params: {
						actors: [
							{ id: "sq_a", kind: "polygon", points: [[0, 4], [3, 4], [3, 7], [0, 7]], color: "yellow", fill: "yellow", label: "a²" },
						],
					},
				},
			],
		})!;
		const c2 = compileBoardStep(s2, state, fakeMeasure, "standalone");
		assert.deepEqual(c2.eraseIds, ["pyth"]);
		assert.equal(c2.animations.filter((a) => a.kind === "manim_actor").length, 1);
		assert.equal(c2.animations.filter((a) => a.kind === "manim_stage").length, 1);
	});

	it("verifies Pythagorean pure-translation rearrangement emits manim_stage and exact total area with zero overlap", () => {
		const state = createCompilerState();
		const step = normalizeRawStep({
			title: "纯平移重排",
			say: "淡出 c²，平移三个三角形拼出 a² 和 b²",
			ops: [
				{
					op: "animate_fig",
					id: "pyth2",
					title: "② 平移重排 → a² + b²",
					bounds: [0, 0, 7, 7],
					guides: [{ points: [[0, 0], [7, 0], [7, 7], [0, 7]], closed: true }],
					actors: [
						{ id: "mid", kind: "polygon", points: [[3, 0], [7, 3], [4, 7], [0, 4]], color: "red", fadeOut: true, startT: 0, endT: 0.22 },
						{ id: "t1", kind: "polygon", points: [[0, 0], [3, 0], [0, 4]], color: "blue", appear: "existing", startT: 0, endT: 1 },
						{ id: "t3", kind: "polygon", points: [[7, 3], [7, 7], [4, 7]], translate: [-4, -3], color: "purple", appear: "existing", startT: 0.08, endT: 0.38 },
						{ id: "t2", kind: "polygon", points: [[3, 0], [7, 0], [7, 3]], translate: [0, 4], color: "green", appear: "existing", startT: 0.32, endT: 0.62 },
						{ id: "t4", kind: "polygon", points: [[4, 7], [0, 7], [0, 4]], translate: [3, 0], color: "yellow", appear: "existing", startT: 0.5, endT: 0.78 },
						{ id: "a2", kind: "polygon", points: [[0, 4], [3, 4], [3, 7], [0, 7]], color: "yellow", appear: "fade", startT: 0.76, endT: 0.96 },
						{ id: "b2", kind: "polygon", points: [[3, 0], [7, 0], [7, 4], [3, 4]], color: "red", appear: "fade", startT: 0.8, endT: 1 },
					],
				},
			],
		})!;
		const compiled = compileBoardStep(step, state, fakeMeasure, "standalone");
		const stage = compiled.animations.find((a) => a.kind === "manim_stage");
		assert.ok(stage?.stage);
		assert.equal(stage.stage.title, "② 平移重排 → a² + b²");
		assert.equal(stage.stage.guides.length, 1);

		// Verify resting polygons (6 total: 4 triangles + a² + b²; mid is fadeOut) cover exact (7x7) area
		const resting = compiled.skeletons.filter((s) => (s.customData as { polygon?: boolean } | undefined)?.polygon);
		assert.equal(resting.length, 6);
		const polyArea = (el: Record<string, unknown>) => {
			const pts = el.points as Array<[number, number]>;
			let sum = 0;
			for (let i = 0; i < pts.length - 1; i++) {
				sum += pts[i]![0] * pts[i + 1]![1] - pts[i + 1]![0] * pts[i]![1];
			}
			return Math.abs(sum) / 2;
		};
		const totalPxArea = resting.reduce((acc, el) => acc + polyArea(el), 0);
		const guidePts = stage.stage.guides[0]!.points;
		const outerW = Math.max(...guidePts.map((p) => p[0])) - Math.min(...guidePts.map((p) => p[0]));
		const outerH = Math.max(...guidePts.map((p) => p[1])) - Math.min(...guidePts.map((p) => p[1]));
		assert.ok(Math.abs(totalPxArea - outerW * outerH) / (outerW * outerH) < 0.01, `Expected area ${outerW * outerH}, got ${totalPxArea}`);

		// Verify bounding-box disjointness for non-touching pairs (a² vs b², t1 vs a², t1 vs b²)
		const bbox = (el: Record<string, unknown>) => {
			const ox = el.x as number;
			const oy = el.y as number;
			const pts = el.points as Array<[number, number]>;
			const xs = pts.map(([px]) => ox + px);
			const ys = pts.map(([, py]) => oy + py);
			return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
		};
		const boxes = resting.map(bbox);
		const interiorOverlap = (a: ReturnType<typeof bbox>, b: ReturnType<typeof bbox>) =>
			Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > 2 &&
			Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > 2;
		// Index 0=t1, 1=t3, 2=t2, 3=t4, 4=a2, 5=b2
		assert.equal(interiorOverlap(boxes[4]!, boxes[5]!), false, "a² and b² must not overlap");
		assert.equal(interiorOverlap(boxes[0]!, boxes[4]!), false, "t1 and a² must not overlap");
		assert.equal(interiorOverlap(boxes[0]!, boxes[5]!), false, "t1 and b² must not overlap");
		assert.equal(interiorOverlap(boxes[2]!, boxes[4]!), false, "t2 and a² must not overlap");
		assert.equal(interiorOverlap(boxes[2]!, boxes[5]!), false, "t2 and b² must not overlap");
	});

	it("falls back to compiling a fresh animate_fig when morph targets a missing widgetId", () => {
		const state = createCompilerState();
		const step = normalizeRawStep({
			title: "孤立 morph",
			say: "直接展示重排图形",
			ops: [
				{
					op: "morph",
					widgetId: "pyth_missing",
					params: {
						title: "重排动画",
						bounds: [0, 0, 7, 7],
						actors: [
							{ id: "t1", points: [[0, 0], [3, 0], [0, 4]], translate: [1, 0], color: "blue", label: "ab/2" },
						],
					},
				},
			],
		})!;
		const compiled = compileBoardStep(step, state, fakeMeasure, "standalone");
		assert.equal(compiled.parametricWidgets.length, 1);
		assert.equal(compiled.parametricWidgets[0]!.widgetId, "pyth_missing");
		assert.equal(compiled.parametricWidgets[0]!.kind, "animate_fig");
		assert.equal(compiled.animations.filter((a) => a.kind === "manim_stage").length, 1);
		assert.equal(compiled.animations.filter((a) => a.kind === "manim_actor").length, 1);
		assert.equal(compiled.skeletons.filter((s) => (s.customData as { polygon?: boolean } | undefined)?.polygon).length, 1);
		assert.ok(state.widgets.has("pyth_missing"));
	});

	it("normalizes morph actor params when kind is omitted on an existing animate_fig", () => {
		const state = createCompilerState();
		const s1 = normalizeRawStep({
			title: "初始弦图",
			say: "构建图形",
			ops: [
				{
					op: "animate_fig",
					id: "pyth_ok",
					bounds: [0, 0, 7, 7],
					actors: [{ id: "t1", kind: "polygon", points: [[0, 0], [3, 0], [0, 4]], color: "blue" }],
				},
			],
		})!;
		compileBoardStep(s1, state, fakeMeasure, "standalone");

		const s2 = normalizeRawStep({
			title: "省略 kind 的 morph",
			say: "平移三角形",
			ops: [
				{
					op: "morph",
					widgetId: "pyth_ok",
					params: {
						actors: [
							{ id: "t1", points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 0, y: 4 }], translate: { x: 2, y: 0 }, color: "green" },
						],
					},
				},
			],
		})!;
		const c2 = compileBoardStep(s2, state, fakeMeasure, "standalone");
		assert.deepEqual(c2.eraseIds, ["pyth_ok"]);
		assert.equal(c2.animations.filter((a) => a.kind === "manim_actor").length, 1);
		assert.equal(c2.skeletons.filter((s) => (s.customData as { polygon?: boolean } | undefined)?.polygon).length, 1);
	});

	it("hydrates widgets and elementBoxes from existingSteps for cross-turn morph and highlight", () => {
		const s1State = createCompilerState();
		const s1 = normalizeRawStep({
			title: "首轮作图",
			say: "画出公式和动画",
			ops: [
				{ op: "formula", id: "eq_prev", latex: "a^2+b^2=c^2" },
				{
					op: "animate_fig",
					id: "fig_prev",
					bounds: [0, 0, 7, 7],
					actors: [{ id: "a1", kind: "polygon", points: [[0, 0], [3, 0], [0, 4]], color: "blue" }],
				},
			],
		})!;
		const c1 = compileBoardStep(s1, s1State, fakeMeasure, "teacher");

		// Simulate a fresh turn / server request hydrating from persisted steps
		const hydrated = createCompilerState(s1State.frames, 2, [c1]);
		assert.ok(hydrated.widgets.has("fig_prev"));
		assert.ok(hydrated.elementBoxes.has("eq_prev"));

		const s2 = normalizeRawStep({
			title: "跨轮 morph 与高亮",
			say: "继续动画并圈出公式",
			ops: [
				{
					op: "morph",
					widgetId: "fig_prev",
					params: {
						actors: [{ id: "a1", points: [[0, 0], [3, 0], [0, 4]], translate: [2, 1], color: "yellow" }],
					},
				},
				{ op: "highlight", targetId: "eq_prev", style: "laser_circle", note: "关键等式" },
			],
		})!;
		const c2 = compileBoardStep(s2, hydrated, fakeMeasure, "teacher");
		assert.deepEqual(c2.eraseIds, ["fig_prev"]);
		assert.equal(c2.animations.filter((a) => a.kind === "manim_actor").length, 1);
		assert.equal(c2.animations.filter((a) => a.kind === "highlight").length, 1);
	});
});
