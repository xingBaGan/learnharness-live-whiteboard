/**
 * Mode B streaming lecture director:
 * - Resolves effective model & clamps `thinkingLevel` strictly inside `supportedLevels`
 *   (NEVER passes `options.reasoning` per plugin-inference.ts:216).
 * - Antigravity (ACP) guard: NEVER calls `ctx.inference.stream()` for provider === "antigravity";
 *   uses `ctx.agents` streaming `snapshot.partial` branch instead (or clean status fallback).
 * - Streams NDJSON step-by-step, compiles each step with exact backend MathJax SVG measurements,
 *   persists to BoardStore, and immediately emits `ctx.events.emit("board.step", ...)`.
 */

import { randomUUID } from "node:crypto";
import type { PluginBackendContext, PluginModelSpec } from "learnharness-plugin-api";
import {
	createCompilerState,
	compileBoardStep,
	describeBoard,
	NdjsonStepParser,
	normalizeRawStep,
	type BoardSettings,
	type CompiledStep,
	type FrameLayout,
} from "../core/index.ts";
import type { BoardStore } from "./board-store.ts";
import { renderMathToSvg } from "./math-svg.ts";

const DIRECTOR_SYSTEM_PROMPT = `你是「Live Whiteboard」数学与物理实时黑板导师。
你的输出会被逐行增量解析并实时画在 Excalidraw 无限黑板上，同时用语音逐句念给学生听。

**严格输出协议**：
- 仅输出 **NDJSON**（每行一个完整的 JSON 对象，就是一个讲解步骤），不要输出 Markdown 代码围栏，不要输出额外解释文字。
- 每个步骤 JSON 格式：
  {"title":"短标题","say":"1-2句自然口语旁白，与本步板书同步","expression":"neutral|happy|thinking|encourage","ops":[...]}
- 控步节奏：3–6 步，每步 1–4 个操作，先写标题/设问，再逐步推导公式或画图，最后加框总结。

- **三层板书原语（绝对不要自己瞎算像素坐标！）**：
  - Tier 1 语义流：
    - {"op":"frame","id":"f1","title":"一、受力分析","place":"right|below|new_row"}
    - {"op":"heading","id":"h1","text":"核心思想","color":"yellow"}
    - {"op":"note","id":"n1","text":"简短中文要点","color":"ink"}
    - {"op":"formula","id":"eq1","latex":"F = ma","display":true,"box":false,"tag":"(1)","color":"ink","dependsOn":["eq0"],"reason":"牛顿第二定律"}
    - {"op":"card","id":"c1","text":"关键结论（仅用于概念标签，严禁代替几何图/面积证明）","color":"blue"}
    - {"op":"connect","id":"a1","fromId":"c1","toId":"eq1","label":"代入"}
    - {"op":"highlight","targetId":"eq1","style":"laser_circle|underline|pulse|strike","note":"可选批注","ephemeral":true,"diagnostic":false}
    - {"op":"erase","ids":["old_id"]}
    - {"op":"morph","widgetId":"anim1","params":{...}}
  - Tier 2 数学/物理确定性模板 & Manim 几何动画引擎：
    - {"op":"animate_fig","id":"anim1","title":"面积重排动画","bounds":[0,0,7,7],"guides":[{"points":[[0,0],[7,0],[7,7],[0,7]],"closed":true,"dashed":true,"color":"muted"}],"actors":[{"id":"t1","kind":"polygon","points":[[0,0],[3,0],[0,4]],"color":"blue","fill":"blue","label":"①","appear":"fade","startT":0,"endT":0.35},{"id":"t2","kind":"polygon","points":[[3,0],[7,0],[7,3]],"toPoints":[[0,0],[3,4],[3,0]],"color":"green","fill":"green","label":"②","appear":"existing","startT":0.4,"endT":0.95}]}
    - {"op":"plot_2d","id":"p1","xRange":[-4,4],"yRange":[-3,5],"equalAspect":false,"title":"y = x^2","curves":[{"id":"c1","expr":"x^2","label":"f(x)=x^2","color":"blue"}],"tangent":{"curveId":"c1","x":1},"integral":{"curveId":"c1","from":0,"to":2},"intersections":true}
    - {"op":"physics_fbd","id":"fbd1","surface":"incline","inclineDeg":30,"mu":0.2,"bodyLabel":"m","title":"斜面受力","forces":[{"id":"mg","label":"mg","angleDeg":-90,"magnitude":1.3,"color":"red","decompose":true},{"id":"N","label":"N","angleDeg":60,"magnitude":1.1,"color":"blue"},{"id":"f","label":"f","angleDeg":150,"magnitude":0.6,"color":"green"}]}
    - {"op":"geometry_fig","id":"geo1","title":"Rt△ABC","bounds":[0,0,7,7],"vertices":[{"id":"A","x":0,"y":0},{"id":"B","x":4,"y":0},{"id":"C","x":0,"y":3}],"polygons":[{"id":"sq","points":[[0,0],[4,0],[4,4],[0,4]],"color":"blue","fill":"blue","label":"a²"}],"segments":[{"from":"A","to":"B"},{"from":"B","to":"C"},{"from":"C","to":"A"}],"rightAngles":[{"vertex":"A","a":"B","b":"C"}]}

**严格 JSON 与动画首步铁律**：
- JSON 字符串中的 LaTeX 反斜杠**必须双写**（如 \`"\\\\cdot"\`、\`"\\\\Rightarrow"\`、\`"\\\\frac{1}{2}"\`、\`"\\\\angle"\`），严禁单反斜杠！
- 几何面积证明/动画题的第 1 步**直接绘制 \`frame\` + 初始 \`animate_fig\` 图形**（不要把第 1 步浪费在纯文字开场）。

**Manim 视觉证明铁律（必守！）**：
- 凡涉及**几何面积证明**（如勾股定理 $(a+b)^2 = c^2 + 4\cdot\frac{ab}{2}$ 拼补、完全平方公式面积拆解、三角形/梯形面积割补）、**向量平移合成**、**对称/旋转变换**，**严禁用纯文字 card 卡片代替图形演示**！
- 必须用 \`animate_fig\`（彩色半透明多边形 + \`translate\`/\`rotateDeg\`/\`pivot\`/\`toPoints\`/\`fadeOut\` 平移旋转重排动画）或 \`geometry_fig.polygons\` 把视觉变化演出来，再配合 \`formula\` 写出对应代数推导。
- 勾股定理两步零重叠纯平移示范（a=3, b=4, a+b=7，严禁改坐标造成重叠！）：
  {"title":"构作大正方形 (a+b)²","say":"四个全等直角三角形围成边长为 a+b 的大正方形，中间是边长 c 的正方形。","ops":[{"op":"frame","id":"f1","title":"勾股定理 · 面积重排证明","place":"right"},{"op":"animate_fig","id":"pyth","title":"① 赵爽/毕氏弦图","bounds":[-0.3,-0.3,7.3,7.3],"guides":[{"points":[[0,0],[7,0],[7,7],[0,7]],"closed":true,"color":"muted"}],"actors":[{"id":"t1","kind":"polygon","points":[[0,0],[3,0],[0,4]],"color":"blue","fill":"blue","label":"ab/2","appear":"draw","startT":0,"endT":0.3},{"id":"t2","kind":"polygon","points":[[3,0],[7,0],[7,3]],"color":"green","fill":"green","label":"ab/2","appear":"draw","startT":0.15,"endT":0.45},{"id":"t3","kind":"polygon","points":[[7,3],[7,7],[4,7]],"color":"purple","fill":"purple","label":"ab/2","appear":"draw","startT":0.3,"endT":0.6},{"id":"t4","kind":"polygon","points":[[4,7],[0,7],[0,4]],"color":"yellow","fill":"yellow","label":"ab/2","appear":"draw","startT":0.45,"endT":0.75},{"id":"mid","kind":"polygon","points":[[3,0],[7,3],[4,7],[0,4]],"color":"red","fill":"red","label":"c²","appear":"fade","startT":0.65,"endT":1}]}]}
  {"title":"纯平移错峰重排为 a² + b²","say":"先淡出中间的 c²，再把右上、右下、左上三个三角形依次平移，拼成两个矩形，空白处正好是 a² 和 b²！","ops":[{"op":"morph","widgetId":"pyth","params":{"title":"② 平移重排 → a² + b²","bounds":[-0.3,-0.3,7.3,7.3],"guides":[{"points":[[0,0],[7,0],[7,7],[0,7]],"closed":true,"color":"muted"}],"actors":[{"id":"mid","kind":"polygon","points":[[3,0],[7,3],[4,7],[0,4]],"color":"red","fill":"red","label":"c²","fadeOut":true,"startT":0,"endT":0.22},{"id":"t1","kind":"polygon","points":[[0,0],[3,0],[0,4]],"color":"blue","fill":"blue","label":"ab/2","appear":"existing","startT":0,"endT":1},{"id":"t3","kind":"polygon","points":[[7,3],[7,7],[4,7]],"translate":[-4,-3],"color":"purple","fill":"purple","label":"ab/2","appear":"existing","startT":0.08,"endT":0.38},{"id":"t2","kind":"polygon","points":[[3,0],[7,0],[7,3]],"translate":[0,4],"color":"green","fill":"green","label":"ab/2","appear":"existing","startT":0.32,"endT":0.62},{"id":"t4","kind":"polygon","points":[[4,7],[0,7],[0,4]],"translate":[3,0],"color":"yellow","fill":"yellow","label":"ab/2","appear":"existing","startT":0.5,"endT":0.78},{"id":"a2","kind":"polygon","points":[[0,4],[3,4],[3,7],[0,7]],"color":"yellow","fill":"yellow","label":"a²","appear":"fade","startT":0.76,"endT":0.96},{"id":"b2","kind":"polygon","points":[[3,0],[7,0],[7,4],[3,4]],"color":"red","fill":"red","label":"b²","appear":"fade","startT":0.8,"endT":1}]}},{"op":"formula","id":"eq_fin","latex":"(a+b)^2 = c^2 + 2ab = a^2 + b^2 + 2ab \\Rightarrow a^2+b^2=c^2","box":true,"color":"yellow"}]}
  动画排版准则：面积重排优先使用纯刚体 \`translate: [dx, dy]\`；用 \`startT\`/\`endT\` **错峰顺序**推进（先 \`fadeOut\` 旧面积块 → 再逐块平移三角形避免碰撞 → 最后 \`fade\` 淡入新面积块），并自检最终多边形之间零重叠！
- 颜色仅用：ink / yellow / blue / red / green / muted / purple。
- 续写/批改模式下：只输出新增步骤；绝不要擦除学生红笔圈画；用 {"op":"highlight","targetId":"...","style":"laser_circle","diagnostic":true,"note":"修正提示"} 在旁边批注。`;

export interface LectureRequest {
	chatId: string;
	mode: "topic" | "message" | "expand" | "interrupt";
	prompt?: string;
	displayText?: string;
	selectionMarkdown?: string;
	boardSummary?: unknown;
}

function clampThinkingLevel(requested: string | null | undefined, supported: readonly string[] | undefined): string | undefined {
	if (!supported || supported.length === 0) return undefined;
	if (requested && supported.includes(requested)) return requested;
	for (const fast of ["off", "minimal", "low", "medium"]) {
		if (supported.includes(fast)) return fast;
	}
	return supported[0];
}

export function resolveLectureModel(
	catalog: Awaited<ReturnType<PluginBackendContext["inference"]["catalog"]>>,
	settings: BoardSettings,
	sessionModel?: { provider?: string; id?: string } | null,
): PluginModelSpec {
	const models = catalog.models ?? [];
	const findModel = (provider?: string, id?: string) => {
		if (!provider || !id) return null;
		const m = models.find((x) => x.provider === provider && x.id === id);
		return m ? { provider: m.provider, id: m.id, supported: m.supportedLevels as readonly string[] | undefined } : null;
	};

	const legacySettingsModel = settings.lectureModel as { provider?: string; id?: string; model?: string } | null;
	const candidates = [
		findModel(legacySettingsModel?.provider, legacySettingsModel?.id ?? legacySettingsModel?.model),
		findModel(sessionModel?.provider, sessionModel?.id),
		findModel(catalog.defaults?.model?.provider, catalog.defaults?.model?.id),
		findModel(catalog.slots?.cheap?.model?.provider, catalog.slots?.cheap?.model?.id),
	];

	for (const c of candidates) {
		if (!c) continue;
		const level = clampThinkingLevel(settings.lectureThinkingLevel, c.supported);
		return {
			provider: c.provider,
			id: c.id,
			...(level ? { thinkingLevel: level as PluginModelSpec["thinkingLevel"] } : {}),
		};
	}

	// Fallback to first available model in catalog
	const first = models[0];
	if (first) {
		const level = clampThinkingLevel(settings.lectureThinkingLevel, first.supportedLevels as readonly string[] | undefined);
		return {
			provider: first.provider,
			id: first.id,
			...(level ? { thinkingLevel: level as PluginModelSpec["thinkingLevel"] } : {}),
		};
	}
	throw new Error("未在 LearnHarness 模型目录中找到可用模型，请先在设置中配置模型提供商。");
}

function extractTextFromMessageContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			if (!part || typeof part !== "object") return "";
			const p = part as { type?: string; text?: string };
			return p.type === "text" && typeof p.text === "string" ? p.text : "";
		})
		.filter(Boolean)
		.join("\n");
}

/** Reverse-lookup pristine raw Markdown (with intact LaTeX!) from persisted session messages. */
export function lookupOriginalMarkdown(
	ctx: PluginBackendContext,
	chatId: string,
	displayText?: string,
): { matched: string; contextSnippet: string } | null {
	try {
		const session = ctx.learning.getSession(chatId) as unknown as {
			messages?: Array<{ role?: string; content?: unknown }>;
		} | undefined;
		const msgs = session?.messages;
		if (!Array.isArray(msgs) || msgs.length === 0) return null;

		const needle = (displayText ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
		let bestIdx = -1;
		if (needle.length >= 8) {
			for (let i = msgs.length - 1; i >= 0; i--) {
				const raw = extractTextFromMessageContent(msgs[i]!.content);
				const flat = raw.replace(/\s+/g, " ");
				if (flat.includes(needle.slice(0, 24)) || raw.includes(needle.slice(0, 18))) {
					bestIdx = i;
					break;
				}
			}
		}
		if (bestIdx < 0) {
			for (let i = msgs.length - 1; i >= 0; i--) {
				if (msgs[i]!.role === "assistant") {
					bestIdx = i;
					break;
				}
			}
		}
		if (bestIdx < 0) return null;
		const matched = extractTextFromMessageContent(msgs[bestIdx]!.content);
		const prior = msgs
			.slice(Math.max(0, bestIdx - 2), bestIdx)
			.map((m) => `[${m.role ?? "msg"}] ${extractTextFromMessageContent(m.content).slice(0, 300)}`)
			.join("\n");
		return { matched: matched.slice(0, 4000), contextSnippet: prior };
	} catch {
		return null;
	}
}

export class LectureDirector {
	private ctx: PluginBackendContext;
	private store: BoardStore;
	private active = new Map<string, AbortController>();
	private activeAgentRuns = new Map<string, string>();

	constructor(ctx: PluginBackendContext, store: BoardStore) {
		this.ctx = ctx;
		this.store = store;
		ctx.cleanup(() => this.cancelAll());
	}

	cancel(chatId: string): void {
		const ac = this.active.get(chatId);
		if (ac) {
			ac.abort();
			this.active.delete(chatId);
		}
		const runId = this.activeAgentRuns.get(chatId);
		if (runId) {
			this.activeAgentRuns.delete(chatId);
			try {
				this.ctx.agents.abort(runId);
			} catch {
				/* ignore */
			}
		}
	}

	cancelAll(): void {
		for (const id of [...this.active.keys()]) this.cancel(id);
	}

	private buildUserPrompt(req: LectureRequest, boardDesc: unknown): string {
		if (req.mode === "expand") {
			return [
				"请将学生划选的这一步数学/物理推导进行「显微展开」：",
				"要求：拆解成 3–4 个超细中间步骤，每一步只做一个代数变形、代换或受力投影，用 formula 的 tag/reason/dependsOn 标注依据。",
				`划选原文（保留 LaTeX）：\n${req.selectionMarkdown ?? req.prompt ?? ""}`,
				`当前白板概览（请放进新 frame，place: "right"）：\n${JSON.stringify(boardDesc)}`,
			].join("\n\n");
		}
		if (req.mode === "interrupt") {
			return [
				"【续写 / 批改模式】学生在黑板讲解中暂停并提出了追问或圈画了疑问。",
				"要求：仅输出新增步骤！绝不要擦除学生红笔圈画；若发现学生错误，用 highlight(diagnostic: true) 标注在原元素旁；新板书放空位或新 frame。",
				`学生问题：${req.prompt ?? "请解释我圈出的地方"}`,
				`当前白板状态（含学生新增标记）：\n${JSON.stringify(req.boardSummary ?? boardDesc)}`,
			].join("\n\n");
		}
		if (req.mode === "message") {
			const recovered = lookupOriginalMarkdown(this.ctx, req.chatId, req.displayText);
			const sourceText = recovered?.matched || req.displayText || req.prompt || "";
			return [
				"请把下面的讲解内容实时转化成一堂带声音旁白和动画的「黑板板书精讲」（3–6 步，重点突出公式推导和参数化图形）：",
				recovered?.contextSnippet ? `前文语境：\n${recovered.contextSnippet}` : "",
				`待精讲原文：\n${sourceText}`,
				`当前白板概览（若已有板面，新内容请 place: "right" 或 "new_row"）：\n${JSON.stringify(boardDesc)}`,
			].filter(Boolean).join("\n\n");
		}
		return [
			"请围绕以下主题/问题在黑板上做一堂分步板书精讲（3–6 步，先设问/定框架，再逐步推导公式和精确图形）：",
			req.prompt ?? "",
			`当前白板概览：\n${JSON.stringify(boardDesc)}`,
		].join("\n\n");
	}

	async startLecture(req: LectureRequest): Promise<{ streamId: string; model: string; provider: string; via: "inference" | "agent" }> {
		this.cancel(req.chatId);
		const ac = new AbortController();
		this.active.set(req.chatId, ac);
		const streamId = `str_${randomUUID().slice(0, 8)}`;

		const [settings, catalog, loaded] = await Promise.all([
			this.store.loadSettings(),
			this.ctx.inference.catalog(),
			this.store.loadBoard(req.chatId),
		]);

		let sessionModel: { provider?: string; id?: string } | null = null;
		try {
			const sess = this.ctx.learning.getSession(req.chatId);
			sessionModel = sess?.settings?.model ?? null;
		} catch {
			/* ignore */
		}

		const model = resolveLectureModel(catalog, settings, sessionModel);
		const boardDesc = describeBoard(loaded.scene, loaded.meta);
		const userPrompt = this.buildUserPrompt(req, boardDesc);
		const compilerState = createCompilerState(loaded.meta.frames, loaded.meta.steps.length + 1, loaded.meta.steps);
		const collectedSteps: CompiledStep[] = [];
		const parser = new NdjsonStepParser((snippet, err) => {
			console.warn(
				"[live-whiteboard] Dropped malformed NDJSON step:",
				err instanceof Error ? err.message : String(err),
				snippet,
			);
		});

		const emitStepObject = async (rawObj: unknown) => {
			const normalized = normalizeRawStep(rawObj);
			if (!normalized) return;
			const compiled = compileBoardStep(
				normalized,
				compilerState,
				(latex, display, fontSize) => renderMathToSvg(latex, { display, fontSize }),
				"standalone",
			);
			collectedSteps.push(compiled);
			await this.store.appendSteps(req.chatId, [compiled], compilerState.frames);
			this.ctx.events.emit("board.step", {
				chatId: req.chatId,
				streamId,
				step: compiled,
				seq: compiled.seq,
				autoOpen: true,
			});
		};

		const emitDone = (error?: string) => {
			this.active.delete(req.chatId);
			this.activeAgentRuns.delete(req.chatId);
			this.ctx.events.emit("board.stream-done", {
				chatId: req.chatId,
				streamId,
				stepCount: collectedSteps.length,
				...(error ? { error } : {}),
			});
		};

		const onDelta = async (textDelta: string) => {
			if (ac.signal.aborted) return;
			const objects = parser.push(textDelta);
			for (const obj of objects) {
				if (ac.signal.aborted) break;
				await emitStepObject(obj);
			}
		};

		// Antigravity (ACP) guard: plugin-inference.ts:211 forbids raw stream/complete on ACP!
		const isAcp = model.provider.toLowerCase() === "antigravity";
		if (isAcp) {
			const defId = `wb_dir_${streamId}`;
			let unregDef: (() => void) | null = null;
			let unsub: (() => void) | null = null;
			void (async () => {
				try {
					unregDef = this.ctx.agents.register({
						id: defId,
						instructions: DIRECTOR_SYSTEM_PROMPT,
						model,
						maxTurns: 1,
					});
					const conv = this.ctx.agents.create(defId);
					this.activeAgentRuns.set(req.chatId, conv.id);
					let seenLen = 0;
					let doneOnce = false;
					let deltaQueue: Promise<void> = Promise.resolve();
					const enqueueDelta = (delta: string) => {
						deltaQueue = deltaQueue.then(() => onDelta(delta)).catch((err) => {
							console.warn("[live-whiteboard] ACP delta processing error:", err);
						});
						return deltaQueue;
					};
					const finish = (err?: string) => {
						if (doneOnce) return;
						doneOnce = true;
						unsub?.();
						unregDef?.();
						emitDone(err);
					};
					unsub = this.ctx.agents.subscribe(conv.id, (snap) => {
						if (ac.signal.aborted) {
							finish();
							return;
						}
						const partialText = extractPartialText(snap);
						if (partialText.length > seenLen) {
							const delta = partialText.slice(seenLen);
							seenLen = partialText.length;
							enqueueDelta(delta);
						}
						if (snap.status === "idle" || snap.status === "waiting") {
							const finalText = extractLastAssistantText(snap);
							if (finalText.length > seenLen) {
								enqueueDelta(finalText.slice(seenLen));
							}
							void deltaQueue.finally(() => finish());
						} else if (snap.status === "error" || snap.status === "interrupted") {
							finish(snap.error ?? "ACP 板书生成中断");
						}
					});
					await this.ctx.agents.send(conv.id, userPrompt, { requestId: streamId, purpose: "user" });
				} catch (err) {
					unsub?.();
					unregDef?.();
					emitDone(err instanceof Error ? err.message : "ACP 板书启动失败");
				}
			})();
			return { streamId, model: model.id, provider: model.provider, via: "agent" };
		}

		// Standard streaming provider via ctx.inference.stream()
		void (async () => {
			try {
				const stream = this.ctx.inference.stream({
					model,
					purpose: "user",
					signal: ac.signal,
					context: {
						systemPrompt: DIRECTOR_SYSTEM_PROMPT,
						messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
					},
				});
				for await (const ev of stream) {
					if (ac.signal.aborted) break;
					const e = ev as { type?: string; delta?: string; error?: { errorMessage?: string } };
					if (e.type === "text_delta" && typeof e.delta === "string") {
						await onDelta(e.delta);
					} else if (e.type === "error") {
						throw new Error(e.error?.errorMessage ?? "模型流式输出异常");
					}
				}
				emitDone();
			} catch (err) {
				if (ac.signal.aborted) {
					emitDone();
				} else {
					emitDone(err instanceof Error ? err.message : "板书流式生成失败");
				}
			}
		})();

		return { streamId, model: model.id, provider: model.provider, via: "inference" };
	}
}

function extractPartialText(snap: unknown): string {
	const s = snap as { partial?: { content?: unknown } };
	return extractTextFromMessageContent(s?.partial?.content);
}

function extractLastAssistantText(snap: unknown): string {
	const s = snap as { messages?: Array<{ role?: string; content?: unknown }> };
	const msgs = s?.messages ?? [];
	for (let i = msgs.length - 1; i >= 0; i--) {
		if (msgs[i]?.role === "assistant") {
			return extractTextFromMessageContent(msgs[i]!.content);
		}
	}
	return "";
}
