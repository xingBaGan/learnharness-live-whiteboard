export type BoardThemeMode = "chalkboard" | "whiteboard" | "system";
export type ResolvedPaletteKey = "chalk" | "paper";
export type ColorRole = "ink" | "yellow" | "blue" | "red" | "green" | "muted" | "purple";
export type VoiceSourceMode = "auto" | "system" | "muted";
export type BoardExpression = "neutral" | "happy" | "thinking" | "encourage";

export interface ExcalidrawElementLike {
	id: string;
	type: string;
	x: number;
	y: number;
	width: number;
	height: number;
	version: number;
	versionNonce: number;
	isDeleted: boolean;
	updated?: number;
	index?: string | null;
	groupIds?: readonly string[];
	frameId?: string | null;
	containerId?: string | null;
	boundElements?: ReadonlyArray<{ id: string; type: string }> | null;
	startBinding?: { elementId?: string; [k: string]: unknown } | null;
	endBinding?: { elementId?: string; [k: string]: unknown } | null;
	customData?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface ExcalidrawBinaryFileLike {
	id: string;
	mimeType: string;
	dataURL: string;
	created: number;
	lastRetrieved?: number;
}

export interface ExcalidrawSceneFile {
	type: "excalidraw";
	version: 2;
	source: string;
	elements: ExcalidrawElementLike[];
	appState: Record<string, unknown>;
	files: Record<string, ExcalidrawBinaryFileLike>;
}

export interface FrameLayout {
	id: string;
	title: string;
	x: number;
	y: number;
	width: number;
	height: number;
	cursorY: number;
}

export interface ParametricBinding {
	kind: "plot_2d" | "physics_fbd" | "geometry_fig" | "animate_fig";
	widgetId: string;
	frameBox: { x: number; y: number; width: number; height: number };
	params: Record<string, unknown>;
}

export interface AnimatedShapeActor {
	id: string;
	kind: "polygon" | "vector" | "circle";
	colorRole: ColorRole;
	fillRole?: ColorRole;
	label?: string;
	toLabel?: string;
	fromPoints?: Array<[number, number]>;
	toPoints?: Array<[number, number]>;
	translatePx?: [number, number];
	rotateRad?: number;
	pivotPx?: [number, number];
	scaleFrom?: number;
	scaleTo?: number;
	fromVec?: [[number, number], [number, number]];
	toVec?: [[number, number], [number, number]];
	fromCircle?: { cx: number; cy: number; r: number };
	toCircle?: { cx: number; cy: number; r: number };
	appear: "fade" | "draw" | "grow" | "existing";
	fadeOut?: boolean;
	startT: number; // 0..1
	endT: number;   // 0..1
}

export interface AnimatedStageGuide {
	title?: string;
	guides: Array<{
		points: Array<[number, number]>;
		dashed?: boolean;
		colorRole: ColorRole;
		label?: string;
	}>;
}

export interface CompiledMathAsset {
	hash: string;
	svg: string;
	widthPx: number;
	heightPx: number;
	latex: string;
	display: boolean;
	colorRole: ColorRole;
}

export interface AnimationItem {
	elementId: string;
	kind: "stroke" | "text" | "formula" | "highlight" | "erase" | "morph" | "manim_stage" | "manim_actor";
	colorRole: ColorRole;
	points?: Array<[number, number]>;
	bbox: { x: number; y: number; width: number; height: number };
	ephemeral?: boolean;
	style?: "laser_circle" | "underline" | "pulse" | "strike";
	diagnostic?: boolean;
	latex?: string;
	mathHash?: string;
	stage?: AnimatedStageGuide;
	actor?: AnimatedShapeActor;
}

export interface CompiledStep {
	id: string;
	seq: number;
	title: string;
	say: string;
	source: "teacher" | "standalone";
	expression?: BoardExpression;
	frameId: string;
	focusIds: string[];
	cameraMode?: "follow" | "frame" | "overview";
	skeletons: Array<Record<string, unknown>>;
	eraseIds: string[];
	mathAssets: CompiledMathAsset[];
	animations: AnimationItem[];
	parametricWidgets: ParametricBinding[];
	dependencies: Array<{ id: string; dependsOn: string[]; reason?: string }>;
	createdAt: string;
}

export interface BoardStepsMetadata {
	version: 1;
	chatId: string;
	boardVersion: number;
	updatedAt: string;
	frames: FrameLayout[];
	steps: CompiledStep[];
}

export interface BoardSettings {
	themeMode: BoardThemeMode;
	autoOpenOnDerivation: boolean;
	voiceSource: VoiceSourceMode;
	speechRate: number;
	animationSpeed: number;
	sendWithAnswer: boolean;
	lectureModel: { provider: string; id: string } | null;
	lectureThinkingLevel: string | null;
}

export const DEFAULT_BOARD_SETTINGS: BoardSettings = {
	themeMode: "chalkboard",
	autoOpenOnDerivation: true,
	voiceSource: "auto",
	speechRate: 1.0,
	animationSpeed: 1.0,
	sendWithAnswer: false,
	lectureModel: null,
	lectureThinkingLevel: null,
};

export interface StudentMarkupSummary {
	id: string;
	type: string;
	x: number;
	y: number;
	width: number;
	height: number;
	text?: string;
	nearestAiIds: string[];
}

export interface BoardStateDescription {
	chatId: string;
	boardVersion: number;
	count: number;
	bounds: { x: number; y: number; width: number; height: number } | null;
	frames: Array<{ id: string; title: string; x: number; y: number; width: number; height: number }>;
	elements: Array<Record<string, unknown>>;
	studentMarkups: StudentMarkupSummary[];
	stepCount: number;
}
