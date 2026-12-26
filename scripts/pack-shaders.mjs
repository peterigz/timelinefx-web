import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const libraryDir = process.env.TFX_LIBRARY_DIR
	? path.resolve(process.env.TFX_LIBRARY_DIR)
	: path.join(rootDir, "TimelineFXLib");
const shaderSource = path.join(libraryDir, "Shaders", "timelinefx.slang");
const outDir = path.join(rootDir, "build-wasm", "wgsl");
const outTs = path.join(rootDir, "src", "generated", "wgslShaders.ts");

const ENTRY_POINTS = [
	"simulate_particles",
	"tfx_billboard_vertex",
	"tfx_billboard_baked_vertex",
	"tfx_billboard_fragment",
	"tfx_billboard_cutout_fragment",
	"tfx_billboard_lit_vertex",
	"tfx_billboard_lit_fragment",
	"tfx_billboard_lit_cutout_fragment",
	"tfx_ribbon_compute",
	"tfx_trail_compute",
	"tfx_ribbon_vertex",
	"tfx_ribbon_fragment",
	"tfx_ribbon_cutout_fragment",
	"tfx_ribbon_lit_vertex",
	"tfx_ribbon_lit_fragment",
	"tfx_ribbon_lit_cutout_fragment",
	"tfx_sprite_playback",
	"tfx_ribbon_playback"
];

function findSlangc() {
	if (process.env.TFX_SLANGC && fs.existsSync(process.env.TFX_SLANGC)) {
		return process.env.TFX_SLANGC;
	}
	if (process.env.VULKAN_SDK) {
		const candidate = path.join(process.env.VULKAN_SDK, "Bin", process.platform === "win32" ? "slangc.exe" : "slangc");
		if (fs.existsSync(candidate)) {
			return candidate;
		}
	}
	return process.platform === "win32" ? "slangc.exe" : "slangc";
}

if (!fs.existsSync(shaderSource)) {
	throw new Error(`timelinefx.slang not found at ${shaderSource}`);
}

const slangc = findSlangc();
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.dirname(outTs), { recursive: true });

const shaders = {};
let totalBytes = 0;

for (const entryPoint of ENTRY_POINTS) {
	const wgslPath = path.join(outDir, `${entryPoint}.wgsl`);
	execFileSync(
		slangc,
		[
			shaderSource,
			"-entry", entryPoint,
			"-target", "wgsl",
			"-D", "TFX_FIXED_BINDINGS",
			"-D", `TFX_ENTRY_${entryPoint}`,
			"-o", wgslPath
		],
		{ stdio: "inherit" }
	);
	const code = fs.readFileSync(wgslPath, "utf8");
	shaders[entryPoint] = code;
	totalBytes += Buffer.byteLength(code, "utf8");
}

const lines = [
	"//Auto-generated from TimelineFXLib/Shaders/timelinefx.slang by scripts/pack-shaders.mjs",
	"export const TFX_SHADER_ENTRY_POINTS = [",
	...ENTRY_POINTS.map((name) => `\t${JSON.stringify(name)},`),
	"] as const;",
	"",
	"export type TfxShaderEntryPoint = (typeof TFX_SHADER_ENTRY_POINTS)[number];",
	"",
	"export const TFX_WGSL_SHADERS: Record<TfxShaderEntryPoint, string> = {"
];

for (const entryPoint of ENTRY_POINTS) {
	lines.push(`\t${JSON.stringify(entryPoint)}: ${JSON.stringify(shaders[entryPoint])},`);
}

lines.push("};", "");

fs.writeFileSync(outTs, lines.join("\n"), "utf8");
console.log(`Packed ${ENTRY_POINTS.length} WGSL shaders (${(totalBytes / 1024).toFixed(1)} KB) -> ${path.relative(rootDir, outTs)}`);
