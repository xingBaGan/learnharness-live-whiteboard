/**
 * Mode A native agent tools & boundary-aware instructions for LearnHarness
 * `teacher` and `practice` agents.
 */

import { Type } from "typebox";
import type { PluginBackendContext } from "learnharness-plugin-api";
import {
	createCompilerState,
	compileBoardStep,
	describeBoard,
	normalizeRawStep,
	WhiteboardStepSchema,
	type CompiledStep,
} from "../core/index.ts";
import type { BoardStore } from "./board-store.ts";
import { renderMathToSvg } from "./math-svg.ts";

const WHITEBOARD_INSTRUCTIONS = `## Live Whiteboard (实时黑板板书)
你配备了一块与学生同屏的 Excalidraw 无限黑板（工具：\`whiteboard_present_steps\` / \`whiteboard_annotate\` / \`whiteboard_read_state\` / \`whiteboard_clear\`）。

**什么时候主动用黑板（与宿主其他工具的分工）**：
- \`mermaid\`：仅用于留在聊天流里的简单概念图/流程图。
- \`demo\`：仅用于需要复杂 HTML/Canvas 物理模拟实验的场景。
- \`visual\`：仅用于裁剪或标注学生上传的原图/PDF。
- **\`whiteboard_present_steps\`（主动调用！）**：只要进入**数学/物理多步公式推导、函数图像/切线/定积分、斜面/物体受力分析（FBD）、或平面几何/矢量证明**，请主动调用它把推导分步画到右侧黑板上，聊天区只需用 1–2 句精炼文字总结或提问即可。

**调用规范**：
- 每次调用只提交 **1–3 个细粒度步骤**（避免大 JSON 阻塞出画），多步推导可以连续分批调用。
- 优先使用 Tier 1 语义原语（\`frame\` / \`heading\` / \`note\` / \`formula\` / \`card\` / \`connect\` / \`highlight\` / \`erase\` / \`morph\`）和 Tier 2 确定性模板（\`animate_fig\` / \`plot_2d\` / \`physics_fbd\` / \`geometry_fig\`），不要手工猜测像素坐标。
- **Manim 视觉证明铁律**：凡涉及**几何面积证明（勾股定理、完全平方拆解、割补拼图）、向量平移合成、旋转/对称变换**，**严禁用纯文字 \`card\` 卡片代替图形演示**！必须使用 \`animate_fig\`（彩色半透明多边形 + \`translate\`/\`rotateDeg\`/\`toPoints\`/\`fadeOut\` 平移旋转重排动画）或 \`geometry_fig.polygons\` 把视觉变化演出来，再用 \`morph\` 推进下一步重排，并搭配 \`formula\` 写出代数等式。
- **公式 \`formula\`**：尽量填写 \`tag\`（如 \`"(1)"\`）、\`dependsOn\`（前置公式 id 数组，用于悬停因果亮灯）和 \`reason\`（变形依据）。
- **批改学生红笔**：当学生提及“黑板上我圈的/我画的”或消息带 \`[附带黑板快照]\` 时，先调用 \`whiteboard_read_state\` 查看 \`studentMarkups\` 与 \`nearestAiIds\`；使用 \`whiteboard_annotate\` 时设置 \`diagnostic: true\`，**严禁擦除学生自己的笔迹**，而是在旁边用绿色虚线批注修正。`;

export function registerWhiteboardAgentSupport(
	ctx: PluginBackendContext,
	store: BoardStore,
): () => void {
	const unregInstructions = ctx.registerInstructions({
		agents: ["teacher", "practice"],
		text: WHITEBOARD_INSTRUCTIONS,
	});

	const unregTools = ctx.registerTools({
		agents: ["teacher", "practice"],
		create(toolCtx) {
			const chatId = toolCtx.chatId;
			if (!chatId) return [];

			return [
				{
					name: "whiteboard_present_steps",
					label: "Present whiteboard steps",
					description:
						"Proactively draw 1-3 step-by-step math/physics derivation frames, vector LaTeX formulas, plots (plot_2d), free-body force diagrams (physics_fbd), or geometry figures on the learner's live chalkboard. Automatically opens the right-side board when enabled.",
					parameters: Type.Object({
						steps: Type.Array(WhiteboardStepSchema, { minItems: 1, maxItems: 6 }),
					}),
					async execute(_id, params) {
						const [loaded, settings] = await Promise.all([
							store.loadBoard(chatId),
							store.loadSettings(),
						]);
						const state = createCompilerState(loaded.meta.frames, loaded.meta.steps.length + 1, loaded.meta.steps);
						const compiled: CompiledStep[] = [];
						for (const raw of params.steps) {
							const normalized = normalizeRawStep(raw);
							if (!normalized) continue;
							compiled.push(
								compileBoardStep(
									normalized,
									state,
									(latex, display, fontSize) => renderMathToSvg(latex, { display, fontSize }),
									"teacher",
								),
							);
						}
						if (compiled.length === 0) {
							return {
								content: [{ type: "text", text: "No valid whiteboard steps were produced." }],
								details: { stepCount: 0 },
							};
						}
						const meta = await store.appendSteps(chatId, compiled, state.frames);
						ctx.events.emit("board.steps", {
							chatId,
							steps: compiled,
							autoOpen: settings.autoOpenOnDerivation,
							boardVersion: meta.boardVersion,
						});
						const summary = compiled.map((s) => `Step ${s.seq}: ${s.title} (${s.animations.length} items)`).join("; ");
						return {
							content: [{ type: "text", text: `Drawn ${compiled.length} step(s) on Live Whiteboard — ${summary}. Keep your chat text concise.` }],
							details: {
								chatId,
								boardVersion: meta.boardVersion,
								stepSeqs: compiled.map((s) => s.seq),
								titles: compiled.map((s) => s.title),
								frameIds: compiled.map((s) => s.frameId),
							},
						};
					},
				},
				{
					name: "whiteboard_annotate",
					label: "Annotate whiteboard",
					description:
						"Add non-destructive highlights, laser emphasis, or green dashed teacher diagnostic corrections beside existing whiteboard elements or student red-pen markups. Never erases student ink.",
					parameters: Type.Object({
						title: Type.Optional(Type.String()),
						say: Type.String({ description: "1 concise spoken explanation" }),
						targetId: Type.String({ description: "Existing element or logical id from whiteboard_read_state" }),
						style: Type.Optional(Type.Union([Type.Literal("laser_circle"), Type.Literal("underline"), Type.Literal("pulse"), Type.Literal("strike")])),
						note: Type.Optional(Type.String({ description: "Short correction or tip placed beside the target" })),
						diagnostic: Type.Optional(Type.Boolean({ description: "Use mint-green dashed teacher correction style" })),
						eraseAiIds: Type.Optional(Type.Array(Type.String())),
					}),
					async execute(_id, params) {
						const [loaded, settings] = await Promise.all([
							store.loadBoard(chatId),
							store.loadSettings(),
						]);
						const state = createCompilerState(loaded.meta.frames, loaded.meta.steps.length + 1, loaded.meta.steps);
						const ops: Array<Record<string, unknown>> = [];
						if (params.eraseAiIds?.length) ops.push({ op: "erase", ids: params.eraseAiIds });
						ops.push({
							op: "highlight",
							targetId: params.targetId,
							style: params.style ?? "laser_circle",
							...(params.note ? { note: params.note } : {}),
							diagnostic: params.diagnostic ?? true,
							ephemeral: false,
						});
						const normalized = normalizeRawStep({ title: params.title ?? "批注修正", say: params.say, ops });
						if (!normalized) {
							return { content: [{ type: "text", text: "Invalid annotation request." }], details: {} };
						}
						const compiled = compileBoardStep(
							normalized,
							state,
							(latex, display, fontSize) => renderMathToSvg(latex, { display, fontSize }),
							"teacher",
						);
						const meta = await store.appendSteps(chatId, [compiled], state.frames);
						ctx.events.emit("board.steps", {
							chatId,
							steps: [compiled],
							autoOpen: settings.autoOpenOnDerivation,
							boardVersion: meta.boardVersion,
						});
						return {
							content: [{ type: "text", text: `Annotated "${params.targetId}" on Live Whiteboard (student strokes preserved).` }],
							details: { chatId, boardVersion: meta.boardVersion, targetId: params.targetId, note: params.note ?? "" },
						};
					},
				},
				{
					name: "whiteboard_read_state",
					label: "Read whiteboard state",
					description: "Read a token-compact semantic summary of the current session's whiteboard, including frames, formulas, parametric widgets, and student red-pen markups with nearest AI element IDs.",
					parameters: Type.Object({}),
					async execute() {
						const loaded = await store.loadBoard(chatId);
						const desc = describeBoard(loaded.scene, loaded.meta);
						return {
							content: [{ type: "text", text: JSON.stringify(desc) }],
							details: desc,
						};
					},
				},
				{
					name: "whiteboard_clear",
					label: "Clear whiteboard",
					description: "Archive the current session's whiteboard to history/ and start a clean chalkboard for a new topic.",
					parameters: Type.Object({}),
					async execute() {
						const res = await store.clearBoard(chatId);
						ctx.events.emit("board.cleared", { chatId });
						return {
							content: [{ type: "text", text: res.snapshotPath ? "Archived previous board to history and cleared the chalkboard." : "Whiteboard cleared." }],
							details: { archived: Boolean(res.snapshotPath) },
						};
					},
				},
			];
		},
	});

	return () => {
		unregTools();
		unregInstructions();
	};
}
