/**
 * Built-in zero-dependency system TTS backend:
 * - macOS: `/usr/bin/say` via `execFile` (never shell!) outputting 16kHz mono WAV (~32 KB/s).
 * - Other platforms: signals frontend to fall back to `window.speechSynthesis`.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface SystemSayResult {
	audioBase64?: string;
	contentType?: "audio/wav";
	voice?: string;
	fallback?: "browser";
	reason?: string;
}

const MAX_TEXT_LEN = 600;
const SAY_TIMEOUT_MS = 10_000;

function stripForSpeech(raw: string): string {
	return raw
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/\$\$[\s\S]*?\$\$/g, " 这个公式 ")
		.replace(/\$([^$\n]+)\$/g, " $1 ")
		.replace(/\\(?:frac|sqrt|int|sum|prod|lim|alpha|beta|gamma|theta|sin|cos|tan|cdot|times|vec|hat|bar|left|right)\b/g, " ")
		.replace(/[#*_`>~[\]{}]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_TEXT_LEN);
}

function detectZh(text: string): boolean {
	const zhCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
	return zhCount >= 2 || zhCount / Math.max(1, text.length) > 0.15;
}

let cachedVoices: { zh: string | null; en: string | null } | null = null;

async function resolveMacVoices(): Promise<{ zh: string | null; en: string | null }> {
	if (cachedVoices) return cachedVoices;
	const found: { zh: string | null; en: string | null } = { zh: null, en: null };
	try {
		const { stdout } = await execFileAsync("/usr/bin/say", ["-v", "?"], { timeout: 3000, maxBuffer: 256 * 1024 });
		const names = new Set<string>();
		for (const line of stdout.split("\n")) {
			const m = line.match(/^([A-Za-z][A-Za-z0-9\s()_-]{0,40}?)\s+[a-z]{2}_[A-Z]{2}\s+#/);
			if (m?.[1]) names.add(m[1].trim());
		}
		for (const candidate of ["Tingting", "Meijia", "Sinji", "Shelley"]) {
			if (names.has(candidate)) {
				found.zh = candidate;
				break;
			}
		}
		for (const candidate of ["Samantha", "Daniel", "Karen", "Alex"]) {
			if (names.has(candidate)) {
				found.en = candidate;
				break;
			}
		}
	} catch {
		/* leave null, say uses system default */
	}
	cachedVoices = found;
	return found;
}

export async function synthesizeSystemSay(
	rawText: string,
	options: { rate?: number; signal?: AbortSignal } = {},
): Promise<SystemSayResult> {
	const text = stripForSpeech(rawText);
	if (!text) return { fallback: "browser", reason: "empty" };
	if (process.platform !== "darwin" || !existsSync("/usr/bin/say")) {
		return { fallback: "browser", reason: "non-darwin" };
	}

	const voices = await resolveMacVoices();
	const isZh = detectZh(text);
	const voice = isZh ? voices.zh : voices.en;
	const rate = Math.max(0.7, Math.min(1.6, options.rate ?? 1.0));
	const wpm = Math.round((isZh ? 205 : 185) * rate);

	const outPath = path.join(os.tmpdir(), `lh-wb-say-${randomUUID()}.wav`);
	const args: string[] = [];
	if (voice) args.push("-v", voice);
	args.push("-r", String(wpm), "-o", outPath, "--file-format=WAVE", "--data-format=LEI16@16000", "--", text);

	try {
		await execFileAsync("/usr/bin/say", args, {
			timeout: SAY_TIMEOUT_MS,
			signal: options.signal,
			maxBuffer: 128 * 1024,
		});
		const buf = await readFile(outPath);
		if (buf.length < 44) return { fallback: "browser", reason: "empty-wav" };
		return {
			audioBase64: buf.toString("base64"),
			contentType: "audio/wav",
			...(voice ? { voice } : {}),
		};
	} catch (err) {
		return {
			fallback: "browser",
			reason: err instanceof Error ? err.message.slice(0, 120) : "say-failed",
		};
	} finally {
		await unlink(outPath).catch(() => {});
	}
}
