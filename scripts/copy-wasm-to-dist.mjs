import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(rootDir, "src", "generated", "wasm");
const dstDir = path.join(rootDir, "dist", "generated", "wasm");

fs.mkdirSync(dstDir, { recursive: true });
for (const filename of ["timelinefx_wasm.js", "timelinefx_wasm.wasm", "timelinefx_wasm.d.ts"]) {
	const src = path.join(srcDir, filename);
	if (!fs.existsSync(src)) {
		throw new Error(`Missing ${src}. Run "npm run build:wasm" first.`);
	}
	fs.copyFileSync(src, path.join(dstDir, filename));
}
console.log("Copied WASM runtime artifacts -> dist/generated/wasm/");
