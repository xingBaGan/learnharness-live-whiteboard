import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	compileMathExpression,
	findIntersections,
	numericDerivative,
	numericIntegral,
	sampleCurve,
} from "../src/core/math-eval.ts";

describe("math-eval safe parser & numerical engine", () => {
	it("evaluates arithmetic and implicit multiplication without eval", () => {
		const f1 = compileMathExpression("2x + 3(x + 1)");
		assert.equal(f1(2), 13);

		const f2 = compileMathExpression("2sin(pi/2) + x^2");
		assert.ok(Math.abs(f2(3) - 11) < 1e-9);

		const f3 = compileMathExpression("y = 2^-x");
		assert.ok(Math.abs(f3(2) - 0.25) < 1e-9);
	});

	it("computes accurate derivatives, definite integrals, and intersections", () => {
		const f = compileMathExpression("x^2");
		const g = compileMathExpression("2x + 3");
		assert.ok(Math.abs(numericDerivative(f, 3) - 6) < 1e-4);
		assert.ok(Math.abs(numericIntegral(f, 0, 3) - 9) < 1e-3);

		const pts = findIntersections(f, g, -3, 5);
		assert.equal(pts.length, 2);
		assert.ok(Math.abs(pts[0]!.x - -1) < 1e-3 && Math.abs(pts[0]!.y - 1) < 1e-3);
		assert.ok(Math.abs(pts[1]!.x - 3) < 1e-3 && Math.abs(pts[1]!.y - 9) < 1e-3);
	});

	it("splits tan(x) and 1/x cleanly across discontinuities", () => {
		const inv = compileMathExpression("1/x");
		const resInv = sampleCurve(inv, -4, 4, -6, 6, 200);
		assert.ok(resInv.segments.length >= 2);
		assert.ok(resInv.asymptotesX.some((x) => Math.abs(x) < 0.25));

		const tanFn = compileMathExpression("tan(x)");
		const resTan = sampleCurve(tanFn, -3, 3, -5, 5, 240);
		assert.ok(resTan.segments.length >= 3);
		assert.ok(resTan.asymptotesX.some((x) => Math.abs(x - Math.PI / 2) < 0.25));
	});

	it("rejects unsafe identifiers and malformed syntax", () => {
		for (const bad of ["process.exit(1)", "constructor", "eval(1)", "window.alert(1)", "prototype", "__proto__"]) {
			assert.throws(() => compileMathExpression(bad));
		}
		assert.throws(() => compileMathExpression("2 + (3"));
		assert.throws(() => compileMathExpression(""));
	});
});
