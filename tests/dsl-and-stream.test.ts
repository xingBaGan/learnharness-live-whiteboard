import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NdjsonStepParser, normalizeRawStep } from "../src/core/index.ts";

describe("DSL normalization & NDJSON stream parser", () => {
	it("infers missing op fields for formula, plot_2d, and physics_fbd", () => {
		const step = normalizeRawStep({
			title: "推导",
			say: "先写牛顿第二定律",
			ops: [
				{ id: "eq1", latex: "F = ma", box: true },
				{ id: "p1", xRange: [-2, 2], yRange: [-1, 4], curves: [{ id: "c1", expr: "x^2" }] },
				{
					id: "fbd1",
					surface: "incline",
					inclineDeg: 30,
					forces: [{ id: "mg", label: "mg", angleDeg: -90, magnitude: 1.2, decompose: true }],
				},
			],
		});
		assert.ok(step);
		assert.equal(step.ops.length, 3);
		assert.equal(step.ops[0]!.op, "formula");
		assert.equal(step.ops[1]!.op, "plot_2d");
		assert.equal(step.ops[2]!.op, "physics_fbd");
	});

	it("strips markdown fences and assembles split streaming JSON chunks", () => {
		const parser = new NdjsonStepParser();
		const full =
			'```ndjson\n{"title":"第一步","say":"设斜率 {k}","ops":[{"op":"formula","id":"eq1","latex":"y=kx"}]}\n' +
			'说明文字\n{"title":"第二步","say":"求导","ops":[{"latex":"y\'=k"}]}\n```';
		const found: unknown[] = [];
		// Feed in tiny 7-char chunks to simulate token streaming boundaries
		for (let i = 0; i < full.length; i += 7) {
			found.push(...parser.push(full.slice(i, i + 7)));
		}
		assert.equal(found.length, 2);
		const s1 = normalizeRawStep(found[0]);
		const s2 = normalizeRawStep(found[1]);
		assert.equal(s1?.title, "第一步");
		assert.equal(s2?.ops[0]?.op, "formula");
	});

	it("recovers NDJSON steps with unescaped LaTeX backslashes inside JSON strings", () => {
		const errors: string[] = [];
		const parser = new NdjsonStepParser((snippet) => errors.push(snippet));
		const badJson =
			'{"title":"推导","say":"展开合并","ops":[{"op":"formula","id":"eq1","latex":"a^2 + b^2 + 2ab \\cdot 1 \\Rightarrow \\sqrt{c^2} = c, \\angle C = 90^\\circ"}]}\n';
		// Wait: simulate single-backslash unescaped LaTeX (raw \c, \R, \s, \a)
		const rawUnescaped = badJson.replaceAll("\\\\", "\\");
		const found = parser.push(rawUnescaped);
		assert.equal(found.length, 1);
		assert.equal(errors.length, 0);
		const step = normalizeRawStep(found[0]);
		assert.ok(step);
		assert.equal(step.ops[0]?.op, "formula");
		if (step.ops[0]?.op === "formula") {
			assert.ok(step.ops[0].latex.includes("\\cdot"));
			assert.ok(step.ops[0].latex.includes("\\Rightarrow"));
			assert.ok(step.ops[0].latex.includes("\\sqrt"));
			assert.ok(step.ops[0].latex.includes("\\angle"));
		}
	});

	it("accepts {x, y} point objects and omitted actor kind in animate_fig", () => {
		const step = normalizeRawStep({
			title: "动画兼容性",
			say: "支持对象坐标",
			ops: [
				{
					op: "animate_fig",
					id: "anim_obj",
					actors: [
						{
							id: "p1",
							points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 0, y: 4 }],
							translate: { x: 1, y: 2 },
							color: "blue",
						},
						{
							id: "v1",
							from: { x: 0, y: 0 },
							to: { x: 2, y: 2 },
							color: "red",
						},
						{
							id: "c1",
							cx: 3,
							cy: 3,
							r: 1,
							color: "green",
						},
					],
				},
			],
		});
		assert.ok(step);
		const op = step.ops[0];
		assert.equal(op?.op, "animate_fig");
		if (op?.op === "animate_fig") {
			assert.equal(op.actors.length, 3);
			assert.equal(op.actors[0]?.kind, "polygon");
			assert.deepEqual(op.actors[0]?.translate, [1, 2]);
			assert.equal(op.actors[1]?.kind, "vector");
			assert.equal(op.actors[2]?.kind, "circle");
		}
	});
});
