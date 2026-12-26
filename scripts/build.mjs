import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
const assetsDir = path.join(output, "assets");

try {
	if (fs.lstatSync(output).isSymbolicLink()) {
		throw new Error("Refusing to build into a symlinked dist directory.");
	}
	try {
		fs.lstatSync(path.join(output, "data"));
		throw new Error("Refusing to build over dist/data; preserve plugin data outside dist first.");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
} catch (error) {
	if (error.code !== "ENOENT") throw error;
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(assetsDir, { recursive: true });

// 1. Lightweight host loader shell (stays tiny; zero root chunks emitted)
const mainResult = await build({
	absWorkingDir: root,
	entryPoints: ["src/main.ts"],
	outfile: path.join(output, "main.js"),
	format: "esm",
	platform: "browser",
	target: "es2022",
	bundle: true,
	minify: true,
	legalComments: "eof",
	jsx: "automatic",
	define: {
		"process.env.NODE_ENV": '"production"',
	},
	metafile: true,
});

// 2. Lazy-loaded Excalidraw whiteboard engine chunk strictly inside dist/assets/
const engineResult = await build({
	absWorkingDir: root,
	entryPoints: ["src/ui/board-runtime.tsx"],
	outfile: path.join(assetsDir, "whiteboard-engine.js"),
	format: "esm",
	platform: "browser",
	target: "es2022",
	bundle: true,
	minify: true,
	legalComments: "eof",
	jsx: "automatic",
	conditions: ["production"],
	define: {
		"process.env.NODE_ENV": '"production"',
	},
	alias: {
		"@excalidraw/mermaid-to-excalidraw": path.join(root, "src/ui/mermaid-stub.ts"),
	},
	loader: {
		".woff2": "file",
		".woff": "file",
		".svg": "file",
		".png": "file",
	},
	assetNames: "[name]-[hash]",
	metafile: true,
});

// 3. Node CJS backend (bundles mathjax-full so frontend stays compact)
const backendResult = await build({
	absWorkingDir: root,
	entryPoints: ["src/backend.ts"],
	outfile: path.join(output, "backend.cjs"),
	format: "cjs",
	platform: "node",
	target: "es2022",
	bundle: true,
	minify: true,
	legalComments: "eof",
	metafile: true,
});

for (const result of [mainResult, engineResult, backendResult]) {
	for (const input of Object.keys(result.metafile.inputs)) {
		if (!input.startsWith("src/") && !input.startsWith("node_modules/")) {
			throw new Error(`Unexpected runtime input: ${input}`);
		}
	}
}

// 4. Compile scoped styles + Excalidraw CSS (no global preflight reset)
const excalidrawCssPath = path.join(root, "node_modules/@excalidraw/excalidraw/dist/prod/index.css");
const excalidrawCssFallback = path.join(root, "node_modules/@excalidraw/excalidraw/index.css");
const exCssFile = fs.existsSync(excalidrawCssPath) ? excalidrawCssPath : excalidrawCssFallback;

const twBin = path.join(root, "node_modules", ".bin", "tailwindcss");
const scopedCssOut = path.join(output, "_scoped.css");
const twRes = spawnSync(
	twBin,
	["-i", path.join(root, "src", "styles.css"), "-o", scopedCssOut, "--minify"],
	{ cwd: root, stdio: "inherit" },
);
if (twRes.error) throw twRes.error;
if (twRes.status !== 0) throw new Error(`Tailwind CSS compilation failed (${twRes.status})`);

const cssParts = [];
if (fs.existsSync(exCssFile)) {
	const exCss = fs
		.readFileSync(exCssFile, "utf8")
		.replaceAll('url("./fonts/', 'url("./assets/fonts/')
		.replaceAll("url('./fonts/", "url('./assets/fonts/");
	cssParts.push(exCss);
}
cssParts.push(fs.readFileSync(scopedCssOut, "utf8"));
fs.rmSync(scopedCssOut, { force: true });
fs.writeFileSync(path.join(output, "styles.css"), cssParts.join("\n"));

// 5. Copy Excalidraw woff2 fonts ONLY, skipping 13 MiB Xiaolai CJK font
const fontsSrc = path.join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const fontsDest = path.join(assetsDir, "fonts");
if (fs.existsSync(fontsSrc)) {
	for (const family of fs.readdirSync(fontsSrc).sort()) {
		if (family === "Xiaolai") continue;
		const srcFamily = path.join(fontsSrc, family);
		if (!fs.statSync(srcFamily).isDirectory()) continue;
		const destFamily = path.join(fontsDest, family);
		for (const file of fs.readdirSync(srcFamily).sort()) {
			if (!file.endsWith(".woff2")) continue;
			fs.mkdirSync(destFamily, { recursive: true });
			fs.copyFileSync(path.join(srcFamily, file), path.join(destFamily, file));
		}
	}
}

// 6. Copy manifest & license
fs.copyFileSync(path.join(root, "manifest.json"), path.join(output, "manifest.json"));
if (fs.existsSync(path.join(root, "LICENSE"))) {
	fs.copyFileSync(path.join(root, "LICENSE"), path.join(output, "LICENSE"));
}

// 7. Strict LearnHarness Plugin Host allowlist & size gates
const safeSegment = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const allowedRootFiles = new Set(["manifest.json", "main.js", "backend.cjs", "styles.css", "LICENSE"]);
const allowedAssetExts = new Set([".js", ".css", ".json", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".woff", ".woff2", ".ico", ".txt"]);
let count = 0;
let totalBytes = 0;
let maxFileBytes = 0;
let maxFilePath = "";

function walk(dir, rel = "") {
	for (const name of fs.readdirSync(dir).sort()) {
		const relPath = rel ? `${rel}/${name}` : name;
		if (!safeSegment.test(name)) {
			throw new Error(`Unsafe plugin package segment: ${relPath}`);
		}
		const full = path.join(dir, name);
		const st = fs.lstatSync(full);
		if (st.isSymbolicLink()) throw new Error(`Refusing symlink in dist: ${full}`);
		if (st.isDirectory()) {
			if (!rel && name !== "assets") {
				throw new Error(`Unexpected root directory in dist/: ${relPath}`);
			}
			walk(full, relPath);
		} else if (st.isFile()) {
			if (!rel && !allowedRootFiles.has(name)) {
				throw new Error(`Root file not allowlisted by LearnHarness host: ${relPath}`);
			}
			if (rel.startsWith("assets")) {
				const ext = path.extname(name).toLowerCase();
				if (!allowedAssetExts.has(ext)) {
					throw new Error(`Disallowed asset MIME extension (nosniff risk): ${relPath}`);
				}
			}
			count += 1;
			totalBytes += st.size;
			if (st.size > maxFileBytes) {
				maxFileBytes = st.size;
				maxFilePath = relPath;
			}
		}
	}
}
walk(output);

const mb = (totalBytes / (1024 * 1024)).toFixed(2);
const maxMb = (maxFileBytes / (1024 * 1024)).toFixed(2);
console.log(`Built live-whiteboard: ${count} files, ${mb} MiB (largest: ${maxFilePath} ${maxMb} MiB) -> ${output}`);
if (count > 768) throw new Error(`Too many files in dist (${count} > 768)`);
if (totalBytes > 48 * 1024 * 1024) throw new Error(`dist exceeds 48 MiB (${mb} MiB)`);
if (maxFileBytes > 16 * 1024 * 1024) throw new Error(`Single file exceeds 16 MiB: ${maxFilePath}`);
