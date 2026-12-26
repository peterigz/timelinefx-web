import { defineConfig } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
	root: path.resolve(rootDir, "demo"),
	base: "./",
	resolve: {
		alias: {
			"timelinefx-web/three": path.resolve(rootDir, "src/three/index.ts"),
			"timelinefx-web/webgpu": path.resolve(rootDir, "src/webgpu/index.ts"),
			"timelinefx-web": path.resolve(rootDir, "src/index.ts")
		}
	},
	server: {
		port: 5173,
		fs: {
			allow: [rootDir]
		}
	},
	build: {
		outDir: path.resolve(rootDir, "dist-demo"),
		emptyOutDir: true,
		target: "esnext"
	},
	optimizeDeps: {
		exclude: ["timelinefx-web"]
	}
});
