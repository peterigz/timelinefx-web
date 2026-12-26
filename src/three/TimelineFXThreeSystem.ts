import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { TimelineFXBakedManager } from "../core/TimelineFXBaked.js";
import { TimelineFXLibrary, TimelineFXRuntime } from "../core/TimelineFXRuntime.js";
import { TimelineFXStage } from "../core/TimelineFXStage.js";
import { TimelineFXTrailStyle } from "../core/TimelineFXTrail.js";
import type { BinarySource, StageOptions, TimelineFXRuntimeOptions, TrailStyleOptions } from "../core/types.js";
import { TimelineFXWebGPURenderer } from "../webgpu/TimelineFXWebGPURenderer.js";
import { createTimelineFXUniforms, type TimelineFXUniforms, type TimelineFXWebGPURendererOptions } from "../webgpu/types.js";
import {
	createLoadRenderPassDescriptor,
	extractCanvasViews,
	extractRenderTargetViews,
	extractThreeWebGPUDevice,
	type ExtractedWebGPUTarget
} from "./backendInterop.js";
import type { SyncableTimelineFXNode } from "./TimelineFXObject3D.js";

export interface TimelineFXThreeOptions extends TimelineFXRuntimeOptions, TimelineFXWebGPURendererOptions {
	stage?: StageOptions;
}

export class TimelineFXThreeSystem {
	readonly runtime: TimelineFXRuntime;
	readonly gpuRenderer: TimelineFXWebGPURenderer;
	readonly stage: TimelineFXStage;
	readonly uniforms: TimelineFXUniforms = createTimelineFXUniforms();

	private readonly trackedNodes = new Set<SyncableTimelineFXNode>();
	private bakedManager: TimelineFXBakedManager | null = null;
	private layerLibrary: TimelineFXLibrary | null = null;
	private forceSyncNextUpdate = false;
	private disposed = false;

	private readonly tempCameraPos = new THREE.Vector3();
	private readonly tempCameraFront = new THREE.Vector3();
	private readonly tempLightPos = new THREE.Vector3();
	private readonly tempLightTarget = new THREE.Vector3();
	private readonly tempLightDir = new THREE.Vector3();

	private constructor(
		runtime: TimelineFXRuntime,
		gpuRenderer: TimelineFXWebGPURenderer,
		stage: TimelineFXStage
	) {
		this.runtime = runtime;
		this.gpuRenderer = gpuRenderer;
		this.stage = stage;
	}

	static async create(renderer: WebGPURenderer, options: TimelineFXThreeOptions = {}): Promise<TimelineFXThreeSystem> {
		const device = extractThreeWebGPUDevice(renderer);
		const runtime = await TimelineFXRuntime.create(options);
		const gpuRenderer = new TimelineFXWebGPURenderer(device, options);
		const stage = runtime.createStage(options.stage ?? {
			maxParticles: 10000,
			gpuParticleCapacity: 250000,
			autoOrderEffects: true
		});
		return new TimelineFXThreeSystem(runtime, gpuRenderer, stage);
	}

	async loadLibrary(source: BinarySource): Promise<TimelineFXLibrary> {
		const library = await this.runtime.loadLibrary(source);
		if (!this.layerLibrary || this.layerLibrary.isDisposed) {
			this.layerLibrary = library;
		}
		this.gpuRenderer.uploadPendingAtlases(this.runtime);
		this.forceSyncNextUpdate = true;
		return library;
	}

	async loadBakedData(source: BinarySource, maxInstances = 256): Promise<TimelineFXBakedManager> {
		const baked = await this.runtime.loadBakedData(source, maxInstances);
		this.bakedManager = baked;
		this.gpuRenderer.uploadPendingAtlases(this.runtime);
		this.gpuRenderer.uploadBakedStatic(this.runtime.mod, baked);
		return baked;
	}

	setLayerLibrary(library: TimelineFXLibrary): void {
		this.layerLibrary = library;
	}

	createTrailStyle(options?: TrailStyleOptions): TimelineFXTrailStyle {
		const style = this.runtime.createTrailStyle(options);
		this.gpuRenderer.uploadPendingAtlases(this.runtime);
		return style;
	}

	createTrailStyleFromLibrary(library: TimelineFXLibrary, path: string): TimelineFXTrailStyle {
		return this.runtime.createTrailStyleFromLibrary(library, path);
	}

	trackNode<T extends SyncableTimelineFXNode>(node: T): T {
		this.trackedNodes.add(node);
		return node;
	}

	untrackNode(node: SyncableTimelineFXNode): void {
		this.trackedNodes.delete(node);
	}

	setLight(directional?: THREE.DirectionalLight | null, hemisphere?: THREE.HemisphereLight | null, ambient?: THREE.AmbientLight | null): void {
		const light = this.uniforms.light;
		if (directional) {
			directional.updateWorldMatrix(true, false);
			directional.target.updateWorldMatrix(true, false);
			directional.getWorldPosition(this.tempLightPos);
			directional.target.getWorldPosition(this.tempLightTarget);
			this.tempLightDir.subVectors(this.tempLightPos, this.tempLightTarget);
			if (this.tempLightDir.lengthSq() > 1e-8) {
				this.tempLightDir.normalize();
			} else {
				this.tempLightDir.set(0, 1, 0);
			}
			light.direction[0] = this.tempLightDir.x;
			light.direction[1] = this.tempLightDir.y;
			light.direction[2] = this.tempLightDir.z;
			light.color[0] = directional.color.r * directional.intensity;
			light.color[1] = directional.color.g * directional.intensity;
			light.color[2] = directional.color.b * directional.intensity;
		} else {
			light.color[0] = 0;
			light.color[1] = 0;
			light.color[2] = 0;
		}

		let skyR = 0, skyG = 0, skyB = 0;
		let groundR = 0, groundG = 0, groundB = 0;
		if (hemisphere) {
			skyR += hemisphere.color.r * hemisphere.intensity;
			skyG += hemisphere.color.g * hemisphere.intensity;
			skyB += hemisphere.color.b * hemisphere.intensity;
			groundR += hemisphere.groundColor.r * hemisphere.intensity;
			groundG += hemisphere.groundColor.g * hemisphere.intensity;
			groundB += hemisphere.groundColor.b * hemisphere.intensity;
		}
		if (ambient) {
			const ar = ambient.color.r * ambient.intensity;
			const ag = ambient.color.g * ambient.intensity;
			const ab = ambient.color.b * ambient.intensity;
			skyR += ar; skyG += ag; skyB += ab;
			groundR += ar; groundG += ag; groundB += ab;
		}
		light.skyColor[0] = skyR;
		light.skyColor[1] = skyG;
		light.skyColor[2] = skyB;
		light.groundColor[0] = groundR;
		light.groundColor[1] = groundG;
		light.groundColor[2] = groundB;
	}

	syncLightFromScene(scene: THREE.Scene): void {
		let directional: THREE.DirectionalLight | null = null;
		let hemisphere: THREE.HemisphereLight | null = null;
		let ambient: THREE.AmbientLight | null = null;
		scene.traverse((obj) => {
			if (!obj.visible) return;
			if (!directional && (obj as THREE.DirectionalLight).isDirectionalLight) {
				directional = obj as THREE.DirectionalLight;
			} else if (!hemisphere && (obj as THREE.HemisphereLight).isHemisphereLight) {
				hemisphere = obj as THREE.HemisphereLight;
			} else if (!ambient && (obj as THREE.AmbientLight).isAmbientLight) {
				ambient = obj as THREE.AmbientLight;
			}
		});
		if (directional || hemisphere || ambient) {
			this.setLight(directional, hemisphere, ambient);
		}
	}

	syncCamera(camera: THREE.Camera): void {
		if (camera.coordinateSystem !== THREE.WebGPUCoordinateSystem) {
			camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
			if ("updateProjectionMatrix" in camera && typeof camera.updateProjectionMatrix === "function") {
				camera.updateProjectionMatrix();
			}
		}
		camera.updateMatrixWorld();
		camera.getWorldPosition(this.tempCameraPos);
		camera.getWorldDirection(this.tempCameraFront);

		this.uniforms.view.set(camera.matrixWorldInverse.elements);
		this.uniforms.projection.set(camera.projectionMatrix.elements);
		this.uniforms.cameraPosition[0] = this.tempCameraPos.x;
		this.uniforms.cameraPosition[1] = this.tempCameraPos.y;
		this.uniforms.cameraPosition[2] = this.tempCameraPos.z;

		this.stage.setCamera(
			[this.tempCameraPos.x, this.tempCameraPos.y, this.tempCameraPos.z],
			[this.tempCameraFront.x, this.tempCameraFront.y, this.tempCameraFront.z]
		);
	}

	update(deltaSeconds: number, camera: THREE.Camera): void {
		if (this.disposed) {
			return;
		}
		const elapsedMs = Math.max(0, Math.min(250, deltaSeconds * 1000));
		this.syncCamera(camera);

		for (const node of this.trackedNodes) {
			node.syncToTimelineFX();
		}

		const stageUpdated = this.stage.advance(elapsedMs, this.forceSyncNextUpdate);
		this.forceSyncNextUpdate = false;

		if (this.bakedManager) {
			this.bakedManager.update(elapsedMs);
			if (!this.bakedManager.staticUploaded) {
				this.gpuRenderer.uploadBakedStatic(this.runtime.mod, this.bakedManager);
			}
		}

		this.gpuRenderer.uploadPendingAtlases(this.runtime);

		const layerLibId = this.layerLibrary && !this.layerLibrary.isDisposed
			? this.layerLibrary.handleId
			: this.runtime.primaryLibraryId;
		const frameSnapshot = this.stage.gatherFrame(layerLibId, stageUpdated);
		const bakedSnapshot = this.bakedManager ? this.bakedManager.gatherFrame() : null;

		this.uniforms.milliseconds = Math.floor(this.stage.elapsedMilliseconds) >>> 0;
		this.uniforms.timerLerp = this.stage.interpolation;
		this.uniforms.updateTime = this.stage.updateLengthMs;

		this.gpuRenderer.uploadFrame(this.runtime.mod, frameSnapshot, bakedSnapshot);
		this.runtime.flushLogs();
	}

	private encodeAndSubmit(target: ExtractedWebGPUTarget, camera: THREE.Camera): void {
		//Re-sync camera matrices in case Three.js updated projectionMatrix during renderer.render()
		this.uniforms.view.set(camera.matrixWorldInverse.elements);
		this.uniforms.projection.set(camera.projectionMatrix.elements);
		this.uniforms.screenWidth = target.width;
		this.uniforms.screenHeight = target.height;

		const encoder = this.gpuRenderer.device.createCommandEncoder({ label: "TimelineFX Frame" });
		//Compute always runs so every fetched GPU particle batch advances the persistent GPU pool
		this.gpuRenderer.compute(encoder, this.uniforms);

		if (this.gpuRenderer.hasDrawableWork) {
			const pass = encoder.beginRenderPass(createLoadRenderPassDescriptor(target));
			this.gpuRenderer.render(
				pass,
				{
					colorFormat: target.colorFormat,
					depthFormat: target.depthFormat,
					sampleCount: target.sampleCount,
					depthCompare: target.depthCompare
				},
				this.uniforms
			);
			pass.end();
		}

		this.gpuRenderer.queue.submit([encoder.finish()]);
	}

	render(renderer: WebGPURenderer, camera: THREE.Camera, renderTarget: THREE.RenderTarget): void {
		if (this.disposed) {
			return;
		}
		const target = extractRenderTargetViews(renderer, renderTarget);
		this.encodeAndSubmit(target, camera);
	}

	renderToCanvas(renderer: WebGPURenderer, camera: THREE.Camera): void {
		if (this.disposed) {
			return;
		}
		const target = extractCanvasViews(renderer);
		this.encodeAndSubmit(target, camera);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.trackedNodes.clear();
		this.gpuRenderer.dispose();
		this.runtime.dispose();
	}
}
