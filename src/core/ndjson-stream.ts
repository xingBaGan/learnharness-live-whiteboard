/**
 * Incremental NDJSON / JSON-object stream parser resilient to markdown code fences,
 * prose preambles, unescaped LaTeX backslashes, and arbitrary TCP/token chunk boundaries.
 */

function repairJsonEscapes(raw: string): string {
	let out = "";
	let inString = false;
	let i = 0;
	while (i < raw.length) {
		const ch = raw[i]!;
		if (!inString) {
			if (ch === '"') inString = true;
			out += ch;
			i += 1;
			continue;
		}
		if (ch === '"') {
			inString = false;
			out += ch;
			i += 1;
			continue;
		}
		if (ch === "\n") {
			out += "\\n";
			i += 1;
			continue;
		}
		if (ch === "\r") {
			out += "\\r";
			i += 1;
			continue;
		}
		if (ch === "\t") {
			out += "\\t";
			i += 1;
			continue;
		}
		if (ch === "\\") {
			const next = raw[i + 1];
			if (next === undefined) {
				out += "\\\\";
				i += 1;
			} else if (
				next === '"' ||
				next === "\\" ||
				next === "/" ||
				next === "b" ||
				next === "f" ||
				next === "n" ||
				next === "r" ||
				next === "t"
			) {
				out += "\\" + next;
				i += 2;
			} else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
				out += raw.slice(i, i + 6);
				i += 6;
			} else {
				// Escape lone LaTeX backslashes like \cdot, \Rightarrow, \sqrt, \angle, \Delta
				out += "\\\\" + next;
				i += 2;
			}
			continue;
		}
		out += ch;
		i += 1;
	}
	return out;
}

export class NdjsonStepParser {
	private buffer = "";
	private depth = 0;
	private inString = false;
	private escape = false;
	private startIdx = -1;
	private readonly onParseError?: (snippet: string, err: unknown) => void;

	constructor(onParseError?: (snippet: string, err: unknown) => void) {
		this.onParseError = onParseError;
	}

	/** Push a new text delta and return every complete parsed JSON object encountered. */
	push(delta: string): unknown[] {
		const results: unknown[] = [];
		const offset = this.buffer.length;
		this.buffer += delta;

		for (let i = offset; i < this.buffer.length; i++) {
			const ch = this.buffer[i]!;
			if (this.inString) {
				if (this.escape) {
					this.escape = false;
				} else if (ch === "\\") {
					this.escape = true;
				} else if (ch === '"') {
					this.inString = false;
				}
				continue;
			}
			if (ch === '"') {
				if (this.depth > 0) this.inString = true;
				continue;
			}
			if (ch === "{") {
				if (this.depth === 0) this.startIdx = i;
				this.depth += 1;
			} else if (ch === "}") {
				if (this.depth > 0) {
					this.depth -= 1;
					if (this.depth === 0 && this.startIdx >= 0) {
						const slice = this.buffer.slice(this.startIdx, i + 1);
						this.startIdx = -1;
						try {
							const parsed: unknown = JSON.parse(slice);
							if (parsed && typeof parsed === "object") {
								results.push(parsed);
							}
						} catch {
							try {
								const repaired: unknown = JSON.parse(repairJsonEscapes(slice));
								if (repaired && typeof repaired === "object") {
									results.push(repaired);
								}
							} catch (err) {
								this.onParseError?.(slice.slice(0, 240), err);
							}
						}
					}
				}
			}
		}

		// Prevent unbounded buffer growth when between top-level objects
		if (this.depth === 0 && this.buffer.length > 4096) {
			this.buffer = "";
		} else if (this.depth > 0 && this.startIdx > 4096) {
			this.buffer = this.buffer.slice(this.startIdx);
			this.startIdx = 0;
		}
		return results;
	}

	reset(): void {
		this.buffer = "";
		this.depth = 0;
		this.inString = false;
		this.escape = false;
		this.startIdx = -1;
	}
}
