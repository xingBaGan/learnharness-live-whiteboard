/**
 * Atomic plugin-scoped persistence for Live Whiteboard.
 * Stores standard `.excalidraw` scenes + `.steps.json` metadata under `ctx.dataDirectory`:
 * - `<dataDirectory>/boards/<chatId>.excalidraw`
 * - `<dataDirectory>/boards/<chatId>.steps.json`
 * - `<dataDirectory>/history/<chatId>/<timestamp>.excalidraw`
 * - `<dataDirectory>/settings.json`
 * Never touches LearnHarness host-reserved files (`agents/`, `tasks/`, `usage.jsonl`).
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	DEFAULT_BOARD_SETTINGS,
	emptySceneFile,
	mergeElements,
	pruneScene,
	type BoardSettings,
	type BoardStepsMetadata,
	type CompiledStep,
	type ExcalidrawBinaryFileLike,
	type ExcalidrawElementLike,
	type ExcalidrawSceneFile,
	type FrameLayout,
} from "../core/index.ts";

const SAFE_CHAT_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_HISTORY_SNAPSHOTS = 20;

export function sanitizeChatId(raw: string): string {
	const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
	if (!cleaned || !SAFE_CHAT_ID.test(cleaned)) {
		throw new Error(`Invalid chatId for board storage: ${raw.slice(0, 64)}`);
	}
	return cleaned;
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
	await mkdir(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
	await rename(tmp, filePath);
}

export class BoardStore {
	readonly boardsDir: string;
	readonly historyDir: string;
	readonly settingsFile: string;
	private queues = new Map<string, Promise<unknown>>();

	constructor(dataDirectory: string) {
		this.boardsDir = path.join(dataDirectory, "boards");
		this.historyDir = path.join(dataDirectory, "history");
		this.settingsFile = path.join(dataDirectory, "settings.json");
	}

	private enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.queues.get(key) ?? Promise.resolve();
		const next = prev.catch(() => {}).then(fn);
		this.queues.set(key, next);
		return next.finally(() => {
			if (this.queues.get(key) === next) this.queues.delete(key);
		});
	}

	private scenePath(chatId: string): string {
		return path.join(this.boardsDir, `${sanitizeChatId(chatId)}.excalidraw`);
	}

	private metaPath(chatId: string): string {
		return path.join(this.boardsDir, `${sanitizeChatId(chatId)}.steps.json`);
	}

	async loadSettings(): Promise<BoardSettings> {
		if (!existsSync(this.settingsFile)) return { ...DEFAULT_BOARD_SETTINGS };
		try {
			const parsed = JSON.parse(await readFile(this.settingsFile, "utf8")) as Partial<BoardSettings>;
			return {
				...DEFAULT_BOARD_SETTINGS,
				...parsed,
				speechRate: typeof parsed.speechRate === "number" ? Math.max(0.7, Math.min(1.6, parsed.speechRate)) : DEFAULT_BOARD_SETTINGS.speechRate,
				animationSpeed: typeof parsed.animationSpeed === "number" ? Math.max(0.5, Math.min(2.0, parsed.animationSpeed)) : DEFAULT_BOARD_SETTINGS.animationSpeed,
			};
		} catch {
			return { ...DEFAULT_BOARD_SETTINGS };
		}
	}

	async saveSettings(patch: Partial<BoardSettings>): Promise<BoardSettings> {
		return this.enqueue("__settings__", async () => {
			const current = await this.loadSettings();
			const next: BoardSettings = {
				...current,
				...patch,
				...(patch.speechRate !== undefined ? { speechRate: Math.max(0.7, Math.min(1.6, patch.speechRate)) } : {}),
				...(patch.animationSpeed !== undefined ? { animationSpeed: Math.max(0.5, Math.min(2.0, patch.animationSpeed)) } : {}),
			};
			await atomicWriteJson(this.settingsFile, next);
			return next;
		});
	}

	async loadBoard(chatId: string): Promise<{ scene: ExcalidrawSceneFile; meta: BoardStepsMetadata }> {
		const id = sanitizeChatId(chatId);
		const sp = this.scenePath(id);
		const mp = this.metaPath(id);
		let scene = emptySceneFile();
		if (existsSync(sp)) {
			try {
				const raw = JSON.parse(await readFile(sp, "utf8")) as Partial<ExcalidrawSceneFile>;
				if (raw?.type === "excalidraw" && Array.isArray(raw.elements)) {
					scene = {
						type: "excalidraw",
						version: 2,
						source: typeof raw.source === "string" ? raw.source : "learnharness-live-whiteboard",
						elements: raw.elements,
						appState: raw.appState && typeof raw.appState === "object" ? raw.appState : { viewBackgroundColor: "#162620" },
						files: raw.files && typeof raw.files === "object" ? raw.files : {},
					};
				}
			} catch {
				scene = emptySceneFile();
			}
		}
		let meta: BoardStepsMetadata = {
			version: 1,
			chatId: id,
			boardVersion: 0,
			updatedAt: new Date().toISOString(),
			frames: [],
			steps: [],
		};
		if (existsSync(mp)) {
			try {
				const raw = JSON.parse(await readFile(mp, "utf8")) as Partial<BoardStepsMetadata>;
				if (raw && Array.isArray(raw.steps)) {
					meta = {
						version: 1,
						chatId: id,
						boardVersion: typeof raw.boardVersion === "number" ? raw.boardVersion : raw.steps.length,
						updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
						frames: Array.isArray(raw.frames) ? raw.frames : [],
						steps: raw.steps,
					};
				}
			} catch {
				/* keep empty meta */
			}
		}
		return { scene, meta };
	}

	/** Per-element CRDT merge save: never drops elements absent from `incomingElements`. */
	async syncScene(
		chatId: string,
		incomingElements: readonly ExcalidrawElementLike[],
		incomingFiles: Record<string, ExcalidrawBinaryFileLike> = {},
		appStatePatch: Record<string, unknown> = {},
	): Promise<{ boardVersion: number; tookStored: boolean; missingFileIds: string[]; scene: ExcalidrawSceneFile }> {
		const id = sanitizeChatId(chatId);
		return this.enqueue(id, async () => {
			const { scene, meta } = await this.loadBoard(id);
			const { elements, tookStored } = mergeElements(scene.elements, incomingElements);
			const files = { ...scene.files, ...incomingFiles };
			const pruned = pruneScene({
				...scene,
				elements,
				files,
				appState: { ...scene.appState, ...appStatePatch },
			});
			meta.boardVersion += 1;
			meta.updatedAt = new Date().toISOString();
			await atomicWriteJson(this.scenePath(id), pruned);
			await atomicWriteJson(this.metaPath(id), meta);

			const missingFileIds = Object.keys(pruned.files).filter((fid) => !(fid in incomingFiles));
			return { boardVersion: meta.boardVersion, tookStored, missingFileIds, scene: pruned };
		});
	}

	async appendSteps(
		chatId: string,
		newSteps: readonly CompiledStep[],
		frames: readonly FrameLayout[],
	): Promise<BoardStepsMetadata> {
		const id = sanitizeChatId(chatId);
		return this.enqueue(id, async () => {
			const { meta } = await this.loadBoard(id);
			meta.frames = frames.map((f) => ({ ...f }));
			meta.steps = [...meta.steps, ...newSteps];
			meta.boardVersion += 1;
			meta.updatedAt = new Date().toISOString();
			await atomicWriteJson(this.metaPath(id), meta);
			return meta;
		});
	}

	/** Snapshots existing `.excalidraw` into `history/<chatId>/` before clearing the board. */
	async clearBoard(chatId: string): Promise<{ snapshotPath: string | null; meta: BoardStepsMetadata }> {
		const id = sanitizeChatId(chatId);
		return this.enqueue(id, async () => {
			const { scene } = await this.loadBoard(id);
			let snapshotPath: string | null = null;
			if (scene.elements.some((e) => !e.isDeleted)) {
				const dir = path.join(this.historyDir, id);
				await mkdir(dir, { recursive: true });
				const stamp = new Date().toISOString().replace(/[:.]/g, "-");
				snapshotPath = path.join(dir, `${stamp}.excalidraw`);
				await writeFile(snapshotPath, JSON.stringify(scene, null, 2), "utf8");
				// Prune oldest snapshots
				const entries = (await readdir(dir)).filter((f) => f.endsWith(".excalidraw")).sort();
				while (entries.length > MAX_HISTORY_SNAPSHOTS) {
					const oldest = entries.shift()!;
					await unlink(path.join(dir, oldest)).catch(() => {});
				}
			}
			const emptyScene = emptySceneFile();
			const emptyMeta: BoardStepsMetadata = {
				version: 1,
				chatId: id,
				boardVersion: 0,
				updatedAt: new Date().toISOString(),
				frames: [],
				steps: [],
			};
			await atomicWriteJson(this.scenePath(id), emptyScene);
			await atomicWriteJson(this.metaPath(id), emptyMeta);
			return { snapshotPath, meta: emptyMeta };
		});
	}
}
