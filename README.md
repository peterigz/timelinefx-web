# TimelineFX for WebGPU & Three.js (`timelinefx-web`)

MIT-licensed TypeScript + WebAssembly SIMD128 runtime for [TimelineFX](https://www.rigzsoft.co.uk/timelinefx) in browsers running **WebGPU** and **Three.js (`WebGPURenderer`)**.

Design particle effects, ribbons, blade trails, global force fields, and baked `.tfxsd` animations in the [TimelineFX Particle Editor](https://www.rigzsoft.co.uk/timelinefx), then render them directly on Three.js's `GPUDevice` with full depth occlusion, synced scene lighting, and HDR bloom/tonemapping—using the exact precompiled WGSL shaders from [`TimelineFXLib/Shaders/timelinefx.slang`](https://github.com/peterigz/timelinefxlib/tree/main/Shaders).

## Features

- **100% shader parity with TimelineFX Editor:** Runs 31 precompiled WGSL entry points directly on WebGPU — all 18 core TimelineFX shaders (CPU billboards, 100k+ GPU-simulated particles, ribbons, lightweight ribbon & blade trails, baked `.tfxsd` playback, lit and depth-writing cutout layers, and premultiplied / multiply / subtract / absorb blend modes) plus native full-res & quarter-res soft particles (`soft_particles.slang`), Dual-Kawase HDR bloom + MRT pre-particle tonemapping (`bloom.slang`), and screen-space GPU depth-buffer particle collision (`depth_collision.slang`).
- **Zero COOP/COEP headers required:** Single-threaded WebAssembly SIMD128 (`-msimd128 -msse4.1`), zero `SharedArrayBuffer`, works on any static host (GitHub Pages, Netlify, Vercel, CDNs).
- **Zero-copy WASM -> WebGPU uploads:** Streams directly out of `HEAPU8` via `queue.writeBuffer` / `queue.writeTexture`.
- **Two clean entrypoints:**
  - `timelinefx-web/three` — Three.js `WebGPURenderer` (`>= 0.183.0`) adapter, native WebGPU Dual-Kawase HDR bloom + MRT pre-particle tonemap composer (`TimelineFXThreeComposer`, supporting `"uncharted2-filmic"`, `"uncharted2"`, and `"aces"`), foreground viewmodel stage passes (`createStagePass` / `renderWithForeground`), native soft-particle layers, GPU depth-buffer collision (`setDepthCollision`), scene light sync, and `THREE.Object3D` attachment nodes (`TimelineFXEffectNode`, `TimelineFXSpawnNode`, `TimelineFXTrailNode`, `TimelineFXBladeTrailNode`).
  - `timelinefx-web/webgpu` (and default `timelinefx-web`) — Pure WebGPU + WASM runtime with zero Three.js dependency, reusable with vanilla WebGPU, Babylon.js, or PlayCanvas.

> **WebGPU Requirement:** Full real-time TimelineFX simulation uses compute shaders and vertex-stage storage buffers, which WebGL2 does not support. If Three.js falls back to WebGL2, `TimelineFXThreeSystem.create()` throws `TimelineFXWebGPURequiredError` so your app can display a fallback or use sprite sheets exported from the TimelineFX Editor.

## Quick Start (Three.js `WebGPURenderer`)

```ts
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import {
	TimelineFXThreeSystem,
	TimelineFXThreeComposer,
	TimelineFXEffectNode,
	TimelineFXBladeTrailNode
} from "timelinefx-web/three";

const renderer = new WebGPURenderer();
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);
await renderer.init();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 5, 14);

const sun = new THREE.DirectionalLight(0xfff2dd, 2.0);
sun.position.set(8, 12, 6);
const hemi = new THREE.HemisphereLight(0x6080b0, 0x201815, 0.7);
scene.add(sun, hemi);

// 1. Create the TimelineFX system sharing Three.js's GPUDevice + HDR bloom composer
const tfx = await TimelineFXThreeSystem.create(renderer);
const composer = new TimelineFXThreeComposer(renderer, { bloomStrength: 0.4 });
tfx.setLight(sun, hemi);

// 2. Load a .tfx library (and optional baked .tfxsd)
const library = await tfx.loadLibrary("/assets/example.tfx");

// 3. Attach effects or blade trails directly to Three.js Object3Ds
const ribbons = new TimelineFXEffectNode(tfx.stage, library.getOrCreateTemplate("Space Weed"));
ribbons.position.set(0, 0.2, 0);
scene.add(ribbons);
tfx.trackNode(ribbons);

// 4. Keep renderer, camera, and composer sized to the viewport
window.addEventListener("resize", () => {
	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(window.innerWidth, window.innerHeight);
	composer.setSize(window.innerWidth, window.innerHeight);
});

// 5. Per-frame loop: Three.js scene -> TimelineFX depth-tested HDR pass -> Bloom & Tonemap
let lastTime = performance.now();
renderer.setAnimationLoop(() => {
	const now = performance.now();
	const dt = (now - lastTime) / 1000;
	lastTime = now;

	tfx.update(dt, camera);
	composer.render(scene, camera, tfx);
});
```

### Using your own `RenderTarget` or Direct Canvas

- **Custom HDR `RenderTarget`:** Render your scene into a `THREE.RenderTarget` (`HalfFloatType`, `depthBuffer: true`; for `samples: 4` also set `storeMultisampledColorBuffer: true` and `storeMultisampledDepthBuffer: true`), then call `tfx.render(renderer, camera, renderTarget)` before your `RenderPipeline` post-processing pass.
- **Direct to Canvas (no `RenderTarget`):** Call `renderer.render(scene, camera)` followed by `tfx.renderToCanvas(renderer, camera)`. Note that linear HDR values > 1.0 clip on an 8-bit swapchain, and `antialias: true` omits depth occlusion against the multisampled default canvas depth buffer—prefer `TimelineFXThreeComposer` or a `RenderTarget` for full HDR + depth + MSAA.

## Vanilla WebGPU Usage (`timelinefx-web/webgpu`)

```ts
import {
	TimelineFXRuntime,
	TimelineFXWebGPURenderer,
	createTimelineFXUniforms
} from "timelinefx-web/webgpu";

const runtime = await TimelineFXRuntime.create({ memoryPoolMB: 32 });
const gpuRenderer = new TimelineFXWebGPURenderer(device);
const library = await runtime.loadLibrary("/assets/example.tfx");
gpuRenderer.uploadPendingAtlases(runtime);

const stage = runtime.createStage({ gpuParticleCapacity: 100000 });
stage.addEffect(library.getOrCreateTemplate("Burst Sparks"), [0, 1, 0]);
```

## Running the Interactive Demos Locally

```bash
git clone --recursive https://github.com/peterigz/timelinefx-web.git
cd timelinefx-web
npm install
npm run dev      # Main showcase at http://localhost:5173/ and FPS Arena at http://localhost:5173/fps/
npm run dev:fps  # Standalone FPS Arena dev server at http://localhost:5174/
```

Query parameters supported by the main showcase demo:
- `?samples=4` — 4x MSAA HDR `RenderTarget`
- `?reversedDepth=1` — Three.js `reversedDepthBuffer` (`greater-equal` depth compare)
- `?directCanvas=1` — Exercises `tfx.renderToCanvas()` directly on the swapchain

## Building from Source (WASM + WGSL + TypeScript)

Requires Emscripten (`emsdk`), CMake, `slangc` (from the Vulkan SDK or Slang releases), and Node.js 20+:

```bash
npm run build:wasm   # Compiles 31 WGSL shaders + single-threaded WASM SIMD128 module
npm run build:lib    # Compiles TypeScript library + .d.ts declarations into dist/
npm test             # Runs headless Node.js ABI & WASM simulation test suite
npm run build:demo   # Builds Vite main showcase + FPS Arena into dist-demo/
```

## License

MIT — see [LICENSE](LICENSE). Runtime libraries (`TimelineFXLib` and `timelinefx-web`) are MIT-licensed with zero royalties.
