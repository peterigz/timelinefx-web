import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const libraryDir = process.env.TFX_LIBRARY_DIR
	? path.resolve(process.env.TFX_LIBRARY_DIR)
	: path.join(rootDir, "TimelineFXLib");
const libraryShadersDir = path.join(libraryDir, "Shaders");
const coreShaderSource = path.join(libraryShadersDir, "timelinefx.slang");
const softShaderSource = path.join(rootDir, "shaders", "soft_particles.slang");
const bloomShaderSource = path.join(rootDir, "shaders", "bloom.slang");
const collisionShaderSource = path.join(rootDir, "shaders", "depth_collision.slang");
const outDir = path.join(rootDir, "build-wasm", "wgsl");
const outTs = path.join(rootDir, "src", "generated", "wgslShaders.ts");

const CORE_ENTRY_POINTS = [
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

const SOFT_SHADER_JOBS = [
	{ entry: "soft_billboard_fragment", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_tfx_billboard_lit_fragment", "TFX_SOFT_FRAGMENT_ENTRY"] },
	{ entry: "soft_billboard_lit_fragment", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_tfx_billboard_lit_fragment", "TFX_SOFT_FRAGMENT_ENTRY"] },
	{ entry: "soft_ribbon_fragment", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_tfx_ribbon_lit_fragment", "TFX_SOFT_FRAGMENT_ENTRY"] },
	{ entry: "soft_ribbon_lit_fragment", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_tfx_ribbon_lit_fragment", "TFX_SOFT_FRAGMENT_ENTRY"] },
	{ entry: "soft_fullscreen_vertex", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_soft_fullscreen_vertex"] },
	{ entry: "soft_depth_downsample_fragment", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_soft_depth_downsample_fragment"] },
	{ entry: "soft_upsample_fragment", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_soft_upsample_fragment"] }
];

const BLOOM_SHADER_JOBS = [
	{ entry: "bloom_scene_tonemap_fragment", defines: ["TFX_ENTRY_bloom_scene_tonemap_fragment"] },
	{ entry: "bloom_downsample_fragment", defines: ["TFX_ENTRY_bloom_downsample_fragment"] },
	{ entry: "bloom_upsample_fragment", defines: ["TFX_ENTRY_bloom_upsample_fragment"] },
	{ entry: "bloom_composite_fragment", defines: ["TFX_ENTRY_bloom_composite_fragment"] }
];

const COLLISION_SHADER_JOBS = [
	{ entry: "copy_collision_depth", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_copy_collision_depth"] },
	{ entry: "simulate_particles_collision", defines: ["TFX_FIXED_BINDINGS", "TFX_ENTRY_simulate_particles_collision"] }
];

const ENTRY_POINTS = [
	...CORE_ENTRY_POINTS,
	...SOFT_SHADER_JOBS.map((job) => job.entry),
	...BLOOM_SHADER_JOBS.map((job) => job.entry),
	...COLLISION_SHADER_JOBS.map((job) => job.entry)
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

if (!fs.existsSync(coreShaderSource)) {
	throw new Error(`timelinefx.slang not found at ${coreShaderSource}`);
}
if (!fs.existsSync(softShaderSource)) {
	throw new Error(`soft_particles.slang not found at ${softShaderSource}`);
}
if (!fs.existsSync(bloomShaderSource)) {
	throw new Error(`bloom.slang not found at ${bloomShaderSource}`);
}
if (!fs.existsSync(collisionShaderSource)) {
	throw new Error(`depth_collision.slang not found at ${collisionShaderSource}`);
}

const slangc = findSlangc();
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.dirname(outTs), { recursive: true });

const shaders = {};
let totalBytes = 0;

function compileShader(sourcePath, entryPoint, defines, extraArgs = []) {
	const wgslPath = path.join(outDir, `${entryPoint}.wgsl`);
	const args = [sourcePath, "-entry", entryPoint, "-target", "wgsl", ...extraArgs];
	for (const def of defines) {
		args.push("-D", def);
	}
	args.push("-o", wgslPath);
	execFileSync(slangc, args, { stdio: "inherit" });
	const code = fs.readFileSync(wgslPath, "utf8");
	shaders[entryPoint] = code;
	totalBytes += Buffer.byteLength(code, "utf8");
}

for (const entryPoint of CORE_ENTRY_POINTS) {
	compileShader(coreShaderSource, entryPoint, ["TFX_FIXED_BINDINGS", `TFX_ENTRY_${entryPoint}`]);
}

for (const job of SOFT_SHADER_JOBS) {
	compileShader(softShaderSource, job.entry, job.defines, ["-I", libraryShadersDir]);
}

for (const job of BLOOM_SHADER_JOBS) {
	compileShader(bloomShaderSource, job.entry, job.defines);
}

for (const job of COLLISION_SHADER_JOBS) {
	compileShader(collisionShaderSource, job.entry, job.defines, ["-I", libraryShadersDir]);
}

const lines = [
	"//Auto-generated from TimelineFXLib/Shaders/timelinefx.slang and shaders/{soft_particles,bloom,depth_collision}.slang by scripts/pack-shaders.mjs",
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
