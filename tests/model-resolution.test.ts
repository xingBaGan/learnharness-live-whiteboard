import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelCatalogResponse } from "learnharness-plugin-api";
import { DEFAULT_BOARD_SETTINGS } from "../src/core/index.ts";
import { resolveLectureModel } from "../src/server/lecture-director.ts";

function makeCatalog(): ModelCatalogResponse {
	return {
		models: [
			{
				id: "deepseek-flash",
				name: "DeepSeek Flash",
				provider: "deepseek",
				reasoning: true,
				input: ["text"],
				supportedLevels: ["low", "high"],
				cost: null,
				contextWindow: 128000,
				maxTokens: 8192,
			},
			{
				id: "gemini-4-hydrogen",
				name: "Gemini 4 Hydrogen",
				provider: "google",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["low", "medium", "high"],
				cost: null,
				contextWindow: 200000,
				maxTokens: 16384,
			},
			{
				id: "custom-pinned",
				name: "Custom Pinned",
				provider: "google",
				reasoning: false,
				input: ["text"],
				supportedLevels: [],
				cost: null,
				contextWindow: 128000,
				maxTokens: 8192,
			},
		],
		defaults: {
			model: { provider: "google", id: "gemini-4-hydrogen" },
			thinkingLevel: "low",
		},
		rolePins: {} as ModelCatalogResponse["rolePins"],
		slots: {
			strong: { model: { provider: "google", id: "gemini-4-hydrogen" } },
			cheap: { model: { provider: "deepseek", id: "deepseek-flash" } },
			vision: { model: { provider: "google", id: "gemini-4-hydrogen" } },
		} as ModelCatalogResponse["slots"],
		providers: [],
	};
}

describe("resolveLectureModel priority", () => {
	it("prefers settings override > session model > defaults > cheap slot", () => {
		const cat = makeCatalog();

		// 1. Default without settings or session -> defaults strong model, NOT cheap
		const fromDefaults = resolveLectureModel(cat, DEFAULT_BOARD_SETTINGS, null);
		assert.equal(fromDefaults.provider, "google");
		assert.equal(fromDefaults.id, "gemini-4-hydrogen");

		// 2. Explicit session model overrides defaults
		const fromSession = resolveLectureModel(cat, DEFAULT_BOARD_SETTINGS, { provider: "deepseek", id: "deepseek-flash" });
		assert.equal(fromSession.id, "deepseek-flash");

		// 3. Explicit plugin setting overrides session model
		const fromSetting = resolveLectureModel(
			cat,
			{ ...DEFAULT_BOARD_SETTINGS, lectureModel: { provider: "google", id: "custom-pinned" } },
			{ provider: "deepseek", id: "deepseek-flash" },
		);
		assert.equal(fromSetting.id, "custom-pinned");

		// 4. Falls back to cheap only when neither settings, session, nor defaults exist
		const noDefaults: ModelCatalogResponse = { ...cat, defaults: null };
		const fromCheap = resolveLectureModel(noDefaults, DEFAULT_BOARD_SETTINGS, null);
		assert.equal(fromCheap.id, "deepseek-flash");
	});
});
