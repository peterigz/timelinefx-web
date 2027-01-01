import { defineConfig, type Plugin } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const fpsDir = path.resolve(rootDir, "demos/fps");

const MIME_TYPES: Record<string, string> = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".wav": "audio/wav",
	".mp3": "audio/mpeg",
	".tfx": "application/octet-stream",
	".wasm": "application/wasm"
};

function fpsDevPlugin(): Plugin {
	return {
		name: "timelinefx-fps-dev-mount",
		configureServer(server) {
			server.middlewares.use(async (req, res, next) => {
				const rawUrl = req.url ?? "";
				const pathname = rawUrl.split("?")[0];

				if (pathname === "/fps") {
					res.statusCode = 302;
					res.setHeader("Location", "/fps/");
					res.end();
					return;
				}

				if (pathname === "/fps/" || pathname === "/fps/index.html") {
					const htmlPath = path.join(fpsDir, "index.html");
					const entryFsUrl = `/@fs/${path.join(fpsDir, "src/main.ts").replace(/\\/g, "/")}`;
					let html = fs.readFileSync(htmlPath, "utf8");
					html = html.replace('src="/src/main.ts"', `src="${entryFsUrl}"`);
					html = await server.transformIndexHtml(rawUrl, html);
					res.statusCode = 200;
					res.setHeader("Content-Type", "text/html; charset=utf-8");
					res.end(html);
					return;
				}

				if (pathname.startsWith("/fps/assets/")) {
					let relPath: string;
					try {
						relPath = decodeURIComponent(pathname.slice("/fps/assets/".length));
					} catch {
						next();
						return;
					}
					const assetsRoot = path.join(fpsDir, "public/assets");
					const assetsRootPrefix = assetsRoot.endsWith(path.sep) ? assetsRoot : `${assetsRoot}${path.sep}`;
					const fullPath = path.resolve(assetsRoot, relPath);
					if (fullPath.startsWith(assetsRootPrefix) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
						const ext = path.extname(fullPath).toLowerCase();
						res.statusCode = 200;
						res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
						fs.createReadStream(fullPath).pipe(res);
						return;
					}
				}

				next();
			});
		}
	};
}

export default defineConfig({
	root: path.resolve(rootDir, "demo"),
	base: "./",
	plugins: [fpsDevPlugin()],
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
