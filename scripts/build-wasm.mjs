import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wasmSrcDir = path.join(rootDir, "wasm");
const buildDir = path.join(rootDir, "build-wasm");
const generatedWasmDir = path.join(rootDir, "src", "generated", "wasm");

function resolveLibraryDir() {
	if (process.env.TFX_LIBRARY_DIR) {
		return path.resolve(process.env.TFX_LIBRARY_DIR);
	}
	return path.join(rootDir, "TimelineFXLib");
}

function findEmsdkDir() {
	if (process.env.EMSDK && fs.existsSync(process.env.EMSDK)) {
		return process.env.EMSDK;
	}
	const candidates = [
		"E:\\Projects\\emsdk",
		"C:\\emsdk",
		path.join(process.env.HOME || process.env.USERPROFILE || "", "emsdk")
	];
	for (const candidate of candidates) {
		if (candidate && (fs.existsSync(path.join(candidate, "emsdk_env.bat")) || fs.existsSync(path.join(candidate, "emsdk_env.sh")))) {
			return candidate;
		}
	}
	return null;
}

function runCommand(command, args, env) {
	const result = spawnSync(command, args, { stdio: "inherit", env, shell: false });
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new Error(`Command failed (${result.status}): ${command} ${args.join(" ")}`);
	}
}

const libraryDir = resolveLibraryDir();
const env = { ...process.env, TFX_LIBRARY_DIR: libraryDir };

//1. Compile and pack all 31 WGSL shaders (core, soft particles, bloom, and GPU depth collision)
execFileSync(process.execPath, [path.join(rootDir, "scripts", "pack-shaders.mjs")], { stdio: "inherit", env });

//2. Configure and build CPU-only WASM SIMD128 module with Emscripten
fs.mkdirSync(buildDir, { recursive: true });
const cmakeArgs = [
	"-S", wasmSrcDir,
	"-B", buildDir,
	"-DCMAKE_BUILD_TYPE=Release",
	`-DTFX_LIBRARY_DIR=${libraryDir.replace(/\\/g, "/")}`
];

if (process.platform === "win32") {
	const emsdkDir = findEmsdkDir();
	if (!emsdkDir) {
		throw new Error("Could not find emsdk. Set EMSDK environment variable or activate emsdk_env.bat.");
	}
	const emsdkBat = path.join(emsdkDir, "emsdk_env.bat");
	const hasNinja = spawnSync("where", ["ninja"], { stdio: "ignore" }).status === 0;
	const generatorArgs = hasNinja ? '-G "Ninja" ' : "";
	const scriptPath = path.join(buildDir, "run_emcmake.cmd");
	const batLines = [
		"@echo off",
		`call "${emsdkBat}" >nul`,
		`if errorlevel 1 exit /b %errorlevel%`,
		`call emcmake cmake ${generatorArgs}${cmakeArgs.map((a) => `"${a}"`).join(" ")}`,
		`if errorlevel 1 exit /b %errorlevel%`,
		`cmake --build "${buildDir}"`,
		`exit /b %errorlevel%`
	];
	fs.writeFileSync(scriptPath, batLines.join("\r\n") + "\r\n", "utf8");
	runCommand("cmd.exe", ["/d", "/c", scriptPath], env);
} else {
	runCommand("emcmake", ["cmake", ...cmakeArgs], env);
	runCommand("cmake", ["--build", buildDir], env);
}

//3. Copy compiled WASM artifacts into src/generated/wasm/ (and emit its TS declaration)
fs.mkdirSync(generatedWasmDir, { recursive: true });
for (const filename of ["timelinefx_wasm.js", "timelinefx_wasm.wasm"]) {
	const src = path.join(buildDir, filename);
	const dst = path.join(generatedWasmDir, filename);
	fs.copyFileSync(src, dst);
	const raw = fs.readFileSync(dst);
	const gz = zlib.gzipSync(raw, { level: 9 });
	console.log(`${filename}: ${(raw.length / 1024).toFixed(1)} KB raw / ${(gz.length / 1024).toFixed(1)} KB gzip`);
}
fs.writeFileSync(
	path.join(generatedWasmDir, "timelinefx_wasm.d.ts"),
	'import type { TimelineFXWasmModule } from "../../wasm/abi.js";\n\nexport default function createTimelineFXModule(\n\toptions?: Record<string, unknown>\n): Promise<TimelineFXWasmModule>;\n',
	"utf8"
);
