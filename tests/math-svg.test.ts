import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderMathToSvg } from "../src/server/math-svg.ts";

describe("math-svg backend MathJax renderer", () => {
	it("emits self-contained SVG with local defs, currentColor, and positive px dimensions", () => {
		const res = renderMathToSvg("\\int_0^1 x^2\\,dx = \\frac{1}{3}", { display: true, fontSize: 28 });
		assert.ok(res.svg.includes("<svg"));
		assert.ok(res.svg.includes('xmlns="http://www.w3.org/2000/svg"'));
		assert.ok(res.svg.includes('color="currentColor"'));
		assert.ok(res.widthPx > 0 && Number.isFinite(res.widthPx));
		assert.ok(res.heightPx > 0 && Number.isFinite(res.heightPx));
		assert.ok(res.svg.includes("<path") || res.svg.includes("<defs"));
		// fontCache: "local" should not reference external URLs beyond XML namespaces
		const withoutXmlNs = res.svg
			.replaceAll("http://www.w3.org/2000/svg", "")
			.replaceAll("http://www.w3.org/1999/xlink", "");
		assert.equal(/https?:\/\//.test(withoutXmlNs), false);
	});

	it("caches deterministically by display mode, size, and TeX string", () => {
		const a = renderMathToSvg("E = mc^2", { display: true, fontSize: 24 });
		const b = renderMathToSvg("E = mc^2", { display: true, fontSize: 24 });
		const c = renderMathToSvg("E = mc^2", { display: false, fontSize: 24 });
		assert.equal(a.hash, b.hash);
		assert.equal(a.svg, b.svg);
		assert.notEqual(a.hash, c.hash);
	});
});
