/**
 * Pure TypeScript safe recursive-descent math parser & numerical engine.
 * ZERO `eval` / `new Function`. Supports implicit multiplication (`2x`, `3sin(x)`),
 * discontinuity splitting (`tan(x)`, `1/x`), central-difference derivatives,
 * bisection root finding, and definite integral polygon sampling.
 */

export type MathFn = (x: number) => number;

type Token =
	| { kind: "num"; value: number }
	| { kind: "id"; value: string }
	| { kind: "op"; value: string }
	| { kind: "lparen" }
	| { kind: "rparen" }
	| { kind: "comma" };

const CONSTANTS: Readonly<Record<string, number>> = {
	pi: Math.PI,
	π: Math.PI,
	e: Math.E,
	tau: Math.PI * 2,
};

const FUNCTIONS: Readonly<Record<string, (...args: number[]) => number>> = {
	sin: (x) => Math.sin(x),
	cos: (x) => Math.cos(x),
	tan: (x) => Math.tan(x),
	cot: (x) => 1 / Math.tan(x),
	sec: (x) => 1 / Math.cos(x),
	csc: (x) => 1 / Math.sin(x),
	asin: (x) => Math.asin(x),
	arcsin: (x) => Math.asin(x),
	acos: (x) => Math.acos(x),
	arccos: (x) => Math.acos(x),
	atan: (x) => Math.atan(x),
	arctan: (x) => Math.atan(x),
	sinh: (x) => Math.sinh(x),
	cosh: (x) => Math.cosh(x),
	tanh: (x) => Math.tanh(x),
	sqrt: (x) => Math.sqrt(x),
	cbrt: (x) => Math.cbrt(x),
	abs: (x) => Math.abs(x),
	ln: (x) => Math.log(x),
	log: (x, base) => (base === undefined ? Math.log10(x) : Math.log(x) / Math.log(base)),
	log2: (x) => Math.log2(x),
	exp: (x) => Math.exp(x),
	floor: (x) => Math.floor(x),
	ceil: (x) => Math.ceil(x),
	round: (x) => Math.round(x),
	sign: (x) => Math.sign(x),
	min: (...args) => Math.min(...args),
	max: (...args) => Math.max(...args),
	pow: (a, b) => Math.pow(a, b),
};

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

const MAX_EXPR_LENGTH = 256;

function tokenize(raw: string): Token[] {
	if (raw.length > MAX_EXPR_LENGTH) {
		throw new Error(`Math expression exceeds ${MAX_EXPR_LENGTH} characters`);
	}
	const src = raw
		.replaceAll("−", "-")
		.replaceAll("×", "*")
		.replaceAll("·", "*")
		.replaceAll("÷", "/")
		.replaceAll("^", "^")
		.replace(/^y\s*=\s*/i, "")
		.replace(/^f\s*\(\s*x\s*\)\s*=\s*/i, "")
		.trim();

	const tokens: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const ch = src[i]!;
		if (/\s/.test(ch)) {
			i += 1;
			continue;
		}
		if (/[0-9.]/.test(ch)) {
			let j = i;
			let dots = 0;
			while (j < src.length && /[0-9.]/.test(src[j]!)) {
				if (src[j] === ".") dots += 1;
				j += 1;
			}
			// Optional scientific notation
			if (j < src.length && (src[j] === "e" || src[j] === "E")) {
				let k = j + 1;
				if (k < src.length && (src[k] === "+" || src[k] === "-")) k += 1;
				if (k < src.length && /[0-9]/.test(src[k]!)) {
					j = k;
					while (j < src.length && /[0-9]/.test(src[j]!)) j += 1;
				}
			}
			if (dots > 1) throw new Error(`Invalid number near "${src.slice(i, j)}"`);
			const num = Number(src.slice(i, j));
			if (!Number.isFinite(num)) throw new Error(`Invalid numeric literal "${src.slice(i, j)}"`);
			tokens.push({ kind: "num", value: num });
			i = j;
			continue;
		}
		if (/[a-zA-Z_π]/.test(ch)) {
			let j = i;
			while (j < src.length && /[a-zA-Z0-9_π]/.test(src[j]!)) j += 1;
			const id = src.slice(i, j);
			// Handle common implicit product like "2x" already split above, and "xe" / "xx" stays identifier check
			const lower = id.toLowerCase();
			if (hasOwn(FUNCTIONS, id) || hasOwn(FUNCTIONS, lower) || hasOwn(CONSTANTS, lower) || id === "π" || lower === "x" || lower === "t") {
				tokens.push({ kind: "id", value: lower });
			} else if (/^[a-zA-Z]+$/.test(id)) {
				// Reject obviously unsafe identifiers
				if (/^(window|global|process|eval|function|constructor|prototype|__proto__|require|import)$/i.test(id)) {
					throw new Error(`Disallowed identifier in expression: ${id}`);
				}
				// Allow splitting single-letter implicit products like "ax" only for known symbols
				throw new Error(`Unknown identifier in math expression: ${id}`);
			} else {
				throw new Error(`Unsupported token in math expression: ${id}`);
			}
			i = j;
			continue;
		}
		if (ch === "(") {
			tokens.push({ kind: "lparen" });
			i += 1;
			continue;
		}
		if (ch === ")") {
			tokens.push({ kind: "rparen" });
			i += 1;
			continue;
		}
		if (ch === ",") {
			tokens.push({ kind: "comma" });
			i += 1;
			continue;
		}
		if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
			tokens.push({ kind: "op", value: ch });
			i += 1;
			continue;
		}
		throw new Error(`Unexpected character "${ch}" in math expression`);
	}

	// Insert implicit multiplication tokens (`2x`, `2(x+1)`, `)x`, `)(`, `x sin(x)`)
	const expanded: Token[] = [];
	for (let k = 0; k < tokens.length; k++) {
		const prev = expanded[expanded.length - 1];
		const cur = tokens[k]!;
		if (prev) {
			const prevEndsValue =
				prev.kind === "num" ||
				prev.kind === "rparen" ||
				(prev.kind === "id" && !hasOwn(FUNCTIONS, prev.value));
			const curStartsValue =
				cur.kind === "num" || cur.kind === "lparen" || cur.kind === "id";
			if (prevEndsValue && curStartsValue) {
				expanded.push({ kind: "op", value: "*" });
			}
		}
		expanded.push(cur);
	}
	return expanded;
}

type Node =
	| { kind: "num"; value: number }
	| { kind: "var" }
	| { kind: "neg"; inner: Node }
	| { kind: "bin"; op: string; left: Node; right: Node }
	| { kind: "call"; fn: (...args: number[]) => number; args: Node[] };

function parseExpression(tokens: Token[]): Node {
	let pos = 0;
	const peek = () => tokens[pos];
	const next = () => tokens[pos++];

	function parseAddSub(): Node {
		let left = parseMulDiv();
		while (true) {
			const tok = peek();
			if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
				next();
				const right = parseMulDiv();
				left = { kind: "bin", op: tok.value, left, right };
			} else {
				break;
			}
		}
		return left;
	}

	function parseMulDiv(): Node {
		let left = parseUnary();
		while (true) {
			const tok = peek();
			if (tok?.kind === "op" && (tok.value === "*" || tok.value === "/")) {
				next();
				const right = parseUnary();
				left = { kind: "bin", op: tok.value, left, right };
			} else {
				break;
			}
		}
		return left;
	}

	function parseUnary(): Node {
		const tok = peek();
		if (tok?.kind === "op" && tok.value === "-") {
			next();
			return { kind: "neg", inner: parseUnary() };
		}
		if (tok?.kind === "op" && tok.value === "+") {
			next();
			return parseUnary();
		}
		return parsePower();
	}

	function parsePower(): Node {
		const base = parsePrimary();
		const tok = peek();
		if (tok?.kind === "op" && tok.value === "^") {
			next();
			const exp = parseUnary(); // right-associative, supports 2^-x
			return { kind: "bin", op: "^", left: base, right: exp };
		}
		return base;
	}

	function parsePrimary(): Node {
		const tok = next();
		if (!tok) throw new Error("Unexpected end of math expression");
		if (tok.kind === "num") return { kind: "num", value: tok.value };
		if (tok.kind === "lparen") {
			const node = parseAddSub();
			if (next()?.kind !== "rparen") throw new Error("Unmatched '(' in math expression");
			return node;
		}
		if (tok.kind === "id") {
			if (tok.value === "x" || tok.value === "t") return { kind: "var" };
			if (hasOwn(CONSTANTS, tok.value)) return { kind: "num", value: CONSTANTS[tok.value]! };
			const fn = hasOwn(FUNCTIONS, tok.value) ? FUNCTIONS[tok.value] : undefined;
			if (fn) {
				if (peek()?.kind !== "lparen") {
					throw new Error(`Function "${tok.value}" requires parentheses`);
				}
				next();
				const args: Node[] = [];
				if (peek()?.kind !== "rparen") {
					args.push(parseAddSub());
					while (peek()?.kind === "comma") {
						next();
						args.push(parseAddSub());
					}
				}
				if (next()?.kind !== "rparen") throw new Error(`Missing ')' after ${tok.value}(...)`);
				if (args.length === 0) throw new Error(`Function "${tok.value}" expects at least 1 argument`);
				return { kind: "call", fn, args };
			}
			throw new Error(`Unknown identifier: ${tok.value}`);
		}
		throw new Error(`Unexpected token in math expression`);
	}

	const ast = parseAddSub();
	if (pos < tokens.length) throw new Error("Unexpected trailing tokens in math expression");
	return ast;
}

function evalAst(node: Node, x: number): number {
	switch (node.kind) {
		case "num":
			return node.value;
		case "var":
			return x;
		case "neg":
			return -evalAst(node.inner, x);
		case "bin": {
			const l = evalAst(node.left, x);
			const r = evalAst(node.right, x);
			if (node.op === "+") return l + r;
			if (node.op === "-") return l - r;
			if (node.op === "*") return l * r;
			if (node.op === "/") return r === 0 ? Number.NaN : l / r;
			if (node.op === "^") return Math.pow(l, r);
			return Number.NaN;
		}
		case "call": {
			const vals = node.args.map((a) => evalAst(a, x));
			return node.fn(...vals);
		}
	}
}

export function compileMathExpression(expr: string): MathFn {
	const tokens = tokenize(expr);
	if (tokens.length === 0) throw new Error("Empty math expression");
	const ast = parseExpression(tokens);
	return (x: number) => evalAst(ast, x);
}

export function numericDerivative(fn: MathFn, x: number, h = 1e-5): number {
	const y1 = fn(x + h);
	const y0 = fn(x - h);
	if (!Number.isFinite(y1) || !Number.isFinite(y0)) return Number.NaN;
	return (y1 - y0) / (2 * h);
}

export interface SampledCurveResult {
	segments: Array<Array<[number, number]>>;
	asymptotesX: number[];
}

/**
 * Samples a curve over `[xMin, xMax]` and splits cleanly across NaN / Infinity
 * and steep sign-flip discontinuities (e.g. `tan(x)`, `1/x`) so no vertical
 * jump lines slash across the graph.
 */
export function sampleCurve(
	fn: MathFn,
	xMin: number,
	xMax: number,
	yMin: number,
	yMax: number,
	samples = 220,
): SampledCurveResult {
	const ySpan = Math.max(1e-6, yMax - yMin);
	const clampPad = ySpan * 0.25;
	const segments: Array<Array<[number, number]>> = [];
	const asymptotesX: number[] = [];
	let current: Array<[number, number]> = [];
	let prevX: number | null = null;
	let prevY: number | null = null;

	const pushAsymptote = (x: number) => {
		const minGap = (xMax - xMin) * 0.04;
		if (!asymptotesX.some((existing) => Math.abs(existing - x) < minGap)) {
			asymptotesX.push(x);
		}
	};

	const finishSegment = () => {
		if (current.length >= 2) segments.push(current);
		current = [];
	};

	for (let i = 0; i <= samples; i++) {
		const x = xMin + ((xMax - xMin) * i) / samples;
		const y = fn(x);
		if (!Number.isFinite(y)) {
			if (prevX !== null) pushAsymptote((prevX + x) / 2);
			finishSegment();
			prevX = x;
			prevY = null;
			continue;
		}
		// Detect steep discontinuity jump with sign flip (e.g., 1/x, tan(x))
		if (prevY !== null && prevX !== null) {
			const dy = Math.abs(y - prevY);
			const signFlip = (y > 0 && prevY < 0) || (y < 0 && prevY > 0);
			if (dy > ySpan * 0.6 && signFlip) {
				pushAsymptote((prevX + x) / 2);
				finishSegment();
			}
		}
		if (y < yMin - clampPad || y > yMax + clampPad) {
			// Outside plotted window — break cleanly to avoid distorted overshoot segments
			finishSegment();
		} else {
			current.push([x, y]);
		}
		prevX = x;
		prevY = y;
	}
	finishSegment();
	return { segments, asymptotesX };
}

/** Finds intersections between `f` and `g` on `[xMin, xMax]` via bracket + bisection. */
export function findIntersections(
	f: MathFn,
	g: MathFn,
	xMin: number,
	xMax: number,
	steps = 240,
): Array<{ x: number; y: number }> {
	const results: Array<{ x: number; y: number }> = [];
	const diff = (x: number) => f(x) - g(x);
	const dedupGap = (xMax - xMin) * 0.015;

	let prevX = xMin;
	let prevD = diff(xMin);

	for (let i = 1; i <= steps; i++) {
		const x = xMin + ((xMax - xMin) * i) / steps;
		const d = diff(x);
		if (Number.isFinite(prevD) && Number.isFinite(d)) {
			if (Math.abs(d) < 1e-8) {
				const y = f(x);
				if (Number.isFinite(y) && !results.some((p) => Math.abs(p.x - x) < dedupGap)) {
					results.push({ x, y });
				}
			} else if ((prevD < 0 && d > 0) || (prevD > 0 && d < 0)) {
				let a = prevX;
				let b = x;
				let da = prevD;
				for (let iter = 0; iter < 36; iter++) {
					const m = (a + b) / 2;
					const dm = diff(m);
					if (!Number.isFinite(dm)) break;
					if (Math.abs(dm) < 1e-7) {
						a = m;
						b = m;
						break;
					}
					if ((da < 0 && dm > 0) || (da > 0 && dm < 0)) {
						b = m;
					} else {
						a = m;
						da = dm;
					}
				}
				const rx = (a + b) / 2;
				const ry = f(rx);
				// Filter out poles where f(x) jumps wildly
				if (Number.isFinite(ry) && Math.abs(diff(rx)) < 1e-2 && !results.some((p) => Math.abs(p.x - rx) < dedupGap)) {
					results.push({ x: rx, y: ry });
				}
			}
		}
		prevX = x;
		prevD = d;
	}
	return results;
}

export function sampleIntegralPolygon(
	fn: MathFn,
	from: number,
	to: number,
	baselineY = 0,
	samples = 72,
): Array<[number, number]> {
	const a = Math.min(from, to);
	const b = Math.max(from, to);
	if (b - a < 1e-6) return [];
	const pts: Array<[number, number]> = [[a, baselineY]];
	for (let i = 0; i <= samples; i++) {
		const x = a + ((b - a) * i) / samples;
		const y = fn(x);
		if (Number.isFinite(y)) pts.push([x, y]);
	}
	pts.push([b, baselineY]);
	return pts;
}

export function numericIntegral(fn: MathFn, from: number, to: number, n = 128): number {
	const a = Math.min(from, to);
	const b = Math.max(from, to);
	const sign = to < from ? -1 : 1;
	const evenN = n % 2 === 0 ? n : n + 1;
	const h = (b - a) / evenN;
	let sum = 0;
	for (let i = 0; i <= evenN; i++) {
		const y = fn(a + i * h);
		if (!Number.isFinite(y)) return Number.NaN;
		const coeff = i === 0 || i === evenN ? 1 : i % 2 === 0 ? 2 : 4;
		sum += coeff * y;
	}
	return (sign * sum * h) / 3;
}
