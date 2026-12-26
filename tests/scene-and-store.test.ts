import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	TOMBSTONE_TTL_MS,
	deleteElementsCascade,
	describeBoard,
	emptySceneFile,
	mergeElements,
	pruneScene,
	type BoardStepsMetadata,
	type ExcalidrawElementLike,
} from "../src/core/index.ts";
import { BoardStore } from "../src/server/board-store.ts";

function makeEl(id: string, over: Partial<ExcalidrawElementLike> = {}): ExcalidrawElementLike {
	return {
		id,
		type: "rectangle",
		x: 100,
		y: 100,
		width: 80,
		height: 40,
		version: 1,
		versionNonce: 10,
		isDeleted: false,
		updated: Date.now(),
		...over,
	};
}

describe("scene CRDT, cascade delete, describeBoard, and BoardStore", () => {
	it("merges elements by version/nonce and never drops omitted elements", () => {
		const stored = [
			makeEl("a", { version: 3, versionNonce: 20, x: 50 }),
			makeEl("b", { version: 1, versionNonce: 10 }),
		];
		const incoming = [
			makeEl("a", { version: 2, versionNonce: 1, x: 999 }), // stale
			makeEl("c", { version: 1, versionNonce: 5 }), // new
		];
		const { elements, tookStored } = mergeElements(stored, incoming);
		assert.equal(tookStored, true);
		assert.equal(elements.length, 3);
		assert.equal(elements.find((e) => e.id === "a")?.x, 50);
		assert.ok(elements.find((e) => e.id === "b"));
		assert.ok(elements.find((e) => e.id === "c"));
	});

	it("cascade-deletes bound text and strips dangling arrow bindings while protecting student ink", () => {
		const box = makeEl("box", {
			boundElements: [{ id: "lbl", type: "text" }, { id: "arr", type: "arrow" }],
			customData: { aiOwner: true, logicalId: "card1" },
		});
		const lbl = makeEl("lbl", {
			type: "text",
			containerId: "box",
			text: "AI Card",
			customData: { aiOwner: true },
		});
		const arr = makeEl("arr", {
			type: "arrow",
			startBinding: { elementId: "box" },
			customData: { aiOwner: true },
		});
		const studentStroke = makeEl("stu1", { type: "freedraw", points: [[0, 0], [10, 10]] });

		const { elements, deletedIds } = deleteElementsCascade([box, lbl, arr, studentStroke], ["card1", "stu1"], {
			protectStudentInk: true,
		});
		assert.ok(deletedIds.includes("box"));
		assert.ok(deletedIds.includes("lbl"));
		assert.equal(deletedIds.includes("stu1"), false);
		assert.equal(elements.find((e) => e.id === "arr")?.startBinding, null);
		assert.deepEqual(elements.find((e) => e.id === "arr")?.boundElements ?? [], []);
		assert.equal(elements.find((e) => e.id === "stu1")?.isDeleted, false);
	});

	it("collapses formulas/widgets/freedraw bboxes and links student markups to nearest AI item", () => {
		const scene = emptySceneFile();
		scene.elements = [
			makeEl("eq_el", {
				type: "image",
				x: 100,
				y: 100,
				width: 120,
				height: 40,
				customData: { aiOwner: true, logicalId: "eq1", latex: "E=mc^2" },
			}),
			makeEl("w1", {
				customData: { aiOwner: true, parametric: { widgetId: "plot1", kind: "plot_2d", params: { xRange: [-2, 2] }, frameBox: { x: 10, y: 20, width: 300, height: 200 } } },
			}),
			makeEl("w2", {
				customData: { aiOwner: true, parametric: { widgetId: "plot1", kind: "plot_2d", params: { xRange: [-2, 2] }, frameBox: { x: 10, y: 20, width: 300, height: 200 } } },
			}),
			makeEl("stu_circle", {
				type: "freedraw",
				x: 110,
				y: 105,
				points: [[0, 0], [40, 20], [80, 30]],
			}),
		];
		const meta: BoardStepsMetadata = {
			version: 1,
			chatId: "chat_1",
			boardVersion: 2,
			updatedAt: new Date().toISOString(),
			frames: [],
			steps: [],
		};
		const desc = describeBoard(scene, meta);
		assert.equal(desc.elements.filter((e) => e.type === "widget").length, 1);
		assert.equal(desc.elements.find((e) => e.type === "formula")?.latex, "E=mc^2");
		assert.equal(desc.elements.find((e) => e.id === "stu_circle")?.points, undefined);
		assert.equal(desc.studentMarkups.length, 1);
		assert.ok(desc.studentMarkups[0]!.nearestAiIds.includes("eq1"));
	});

	it("prunes expired tombstones and snapshots to history before clearing", async () => {
		const tmp = await mkdtemp(path.join(os.tmpdir(), "wb-store-"));
		try {
			const scene = emptySceneFile();
			scene.elements = [
				makeEl("old_dead", { isDeleted: true, updated: Date.now() - TOMBSTONE_TTL_MS - 1000 }),
				makeEl("live_img", { fileId: "keep_me" }),
			];
			scene.files = {
				keep_me: { id: "keep_me", mimeType: "image/svg+xml", dataURL: "data:image/svg+xml;base64,AA==", created: 1 },
				orphan: { id: "orphan", mimeType: "image/svg+xml", dataURL: "data:image/svg+xml;base64,BB==", created: 1 },
			};
			const pruned = pruneScene(scene);
			assert.equal(pruned.elements.length, 1);
			assert.deepEqual(Object.keys(pruned.files), ["keep_me"]);

			const store = new BoardStore(tmp);
			const synced = await store.syncScene("chat_test", [makeEl("el1", { customData: { aiOwner: true } })]);
			assert.equal(synced.boardVersion, 1);

			const cleared = await store.clearBoard("chat_test");
			assert.ok(cleared.snapshotPath);
			const snaps = await readdir(path.join(tmp, "history", "chat_test"));
			assert.equal(snaps.length, 1);
			const after = await store.loadBoard("chat_test");
			assert.equal(after.scene.elements.length, 0);
		} finally {
			await rm(tmp, { recursive: true, force: true });
		}
	});
});
