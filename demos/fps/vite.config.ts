import { defineConfig } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fpsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(fpsDir, "../..");

export default defineConfig({
	root: fpsDir,
	base: "./",
	resolve: {
		alias: {
			"timelinefx-web/three": path.resolve(repoRoot, "src/three/index.ts"),
			"timelinefx-web/webgpu": path.resolve(repoRoot, "src/webgpu/index.ts"),
			"timelinefx-web": path.resolve(repoRoot, "src/index.ts")
		}
	},
	server: {
		port: 5174,
		fs: {
			allow: [repoRoot]
		}
	},
	build: {
		outDir: path.resolve(repoRoot, "dist-demo/fps"),
		emptyOutDir: true,
		target: "esnext"
	},
	optimizeDeps: {
		exclude: ["timelinefx-web"]
	}
});
