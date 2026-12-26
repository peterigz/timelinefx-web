import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { TimelineFXThreeComposer, TimelineFXWebGPURequiredError } from "timelinefx-web/three";
import { ShowcaseScene } from "./scene.js";
import { mountShowcaseUI } from "./ui.js";

function showFallback(message: string): void {
	const fallback = document.getElementById("fallback");
	const text = document.getElementById("fallback-text");
	if (text) text.textContent = message;
	if (fallback) fallback.style.display = "flex";
}

async function main(): Promise<void> {
	if (!("gpu" in navigator)) {
		showFallback("WebGPU is not available in this browser. Try a recent version of Chrome, Edge, Firefox, or Safari.");
		return;
	}

	const params = new URLSearchParams(window.location.search);
	const samples: 0 | 4 = params.get("samples") === "4" ? 4 : 0;
	const reversedDepthBuffer = params.get("reversedDepth") === "1";
	const directCanvas = params.get("directCanvas") === "1";

	const container = document.getElementById("app")!;
	const renderer = new WebGPURenderer({
		antialias: directCanvas && samples === 4,
		reversedDepthBuffer
	});
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	renderer.setPixelRatio(dpr);
	renderer.setSize(window.innerWidth, window.innerHeight);
	renderer.shadowMap.enabled = true;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.0;
	container.appendChild(renderer.domElement);

	try {
		await renderer.init();
	} catch (err) {
		showFallback(`Could not initialise Three.js WebGPURenderer: ${err instanceof Error ? err.message : String(err)}`);
		return;
	}

	let showcase: ShowcaseScene;
	try {
		showcase = await ShowcaseScene.create(renderer);
	} catch (err) {
		if (err instanceof TimelineFXWebGPURequiredError) {
			showFallback(err.message);
		} else {
			showFallback(`Failed to start TimelineFX showcase: ${err instanceof Error ? err.message : String(err)}`);
		}
		return;
	}

	const composer = directCanvas
		? null
		: new TimelineFXThreeComposer(renderer, {
			width: window.innerWidth,
			height: window.innerHeight,
			pixelRatio: dpr,
			samples,
			bloomEnabled: showcase.state.bloomEnabled,
			bloomStrength: showcase.state.bloomStrength,
			bloomRadius: 0.48,
			bloomThreshold: 1.0
		});

	const tags = [directCanvas ? "Direct Canvas" : "HDR + Bloom"];
	if (samples === 4) tags.push("4x MSAA");
	if (reversedDepthBuffer) tags.push("Reverse-Z");
	const ui = mountShowcaseUI(showcase, composer, tags.join(" · "));

	//Distinguish floor clicks from OrbitControls drags
	let pointerDownX = 0;
	let pointerDownY = 0;
	renderer.domElement.addEventListener("pointerdown", (e) => {
		pointerDownX = e.clientX;
		pointerDownY = e.clientY;
	});
	renderer.domElement.addEventListener("pointerup", (e) => {
		if (e.button !== 0) return;
		const dx = e.clientX - pointerDownX;
		const dy = e.clientY - pointerDownY;
		if (dx * dx + dy * dy < 36) {
			showcase.handleFloorClick(e.clientX, e.clientY, renderer.domElement);
		}
	});

	window.addEventListener("resize", () => {
		const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
		showcase.camera.aspect = window.innerWidth / window.innerHeight;
		showcase.camera.updateProjectionMatrix();
		renderer.setPixelRatio(nextDpr);
		renderer.setSize(window.innerWidth, window.innerHeight);
		composer?.setSize(window.innerWidth, window.innerHeight, nextDpr);
	});

	let lastTime = performance.now();
	let frameCount = 0;
	let fpsAccum = 0;

	renderer.setAnimationLoop(() => {
		const now = performance.now();
		const dtSeconds = (now - lastTime) / 1000;
		lastTime = now;

		showcase.update(dtSeconds);

		if (composer) {
			composer.render(showcase.scene, showcase.camera, showcase.tfx);
		} else {
			renderer.render(showcase.scene, showcase.camera);
			showcase.tfx.renderToCanvas(renderer, showcase.camera);
		}

		frameCount++;
		fpsAccum += dtSeconds;
		if (fpsAccum >= 0.5) {
			ui.updateStats(Math.round(frameCount / fpsAccum));
			frameCount = 0;
			fpsAccum = 0;
		}
	});
}

void main();
