import * as THREE from "three";
import { RenderPipeline, type WebGPURenderer } from "three/webgpu";
import { max, texture, uniform, vec4 } from "three/tsl";
import { bloom, type default as BloomNode } from "three/addons/tsl/display/BloomNode.js";
import type { TimelineFXThreeSystem } from "./TimelineFXThreeSystem.js";

export interface TimelineFXThreeComposerOptions {
	width?: number;
	height?: number;
	pixelRatio?: number;
	samples?: 0 | 4;
	bloomEnabled?: boolean;
	bloomStrength?: number;
	bloomRadius?: number;
	bloomThreshold?: number;
}

export class TimelineFXThreeComposer {
	readonly renderer: WebGPURenderer;
	readonly renderTarget: THREE.RenderTarget;
	readonly renderPipeline: RenderPipeline;
	readonly bloomNode: BloomNode;

	private readonly bloomStrengthUniform = uniform(0.4);
	private bloomEnabled: boolean;
	private bloomStrength: number;

	constructor(renderer: WebGPURenderer, options: TimelineFXThreeComposerOptions = {}) {
		this.renderer = renderer;
		const dpr = options.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
		const width = Math.max(1, Math.floor((options.width ?? renderer.domElement.clientWidth) * dpr));
		const height = Math.max(1, Math.floor((options.height ?? renderer.domElement.clientHeight) * dpr));
		const samples = options.samples ?? 0;

		const depthTexture = new THREE.DepthTexture(width, height, THREE.FloatType);
		depthTexture.format = THREE.DepthFormat;

		this.renderTarget = new THREE.RenderTarget(width, height, {
			type: THREE.HalfFloatType,
			depthBuffer: true,
			depthTexture,
			samples,
			resolveColorBuffer: true,
			resolveDepthBuffer: false,
			storeMultisampledColorBuffer: samples > 1,
			storeMultisampledDepthBuffer: samples > 1
		});

		this.bloomEnabled = options.bloomEnabled ?? true;
		this.bloomStrength = options.bloomStrength ?? 0.4;
		this.bloomStrengthUniform.value = this.bloomEnabled ? this.bloomStrength : 0;

		//Clamp negative values that subtract/absorb particle layers can write into RGBA16F before bloom & tone mapping
		const sceneColor = texture(this.renderTarget.texture);
		const clampedRgb = max(sceneColor.rgb, 0.0);
		const hdrInput = vec4(clampedRgb, 1.0);
		this.bloomNode = bloom(hdrInput, 1.0, options.bloomRadius ?? 0.5, options.bloomThreshold ?? 1.0);

		this.renderPipeline = new RenderPipeline(renderer);
		this.renderPipeline.outputNode = vec4(clampedRgb.add(this.bloomNode.rgb.mul(this.bloomStrengthUniform)), 1.0);
	}

	get isBloomEnabled(): boolean {
		return this.bloomEnabled;
	}

	setBloom(options: { enabled?: boolean; strength?: number; radius?: number; threshold?: number }): void {
		if (options.enabled !== undefined) {
			this.bloomEnabled = options.enabled;
		}
		if (options.strength !== undefined) {
			this.bloomStrength = options.strength;
		}
		if (options.radius !== undefined) {
			this.bloomNode.radius.value = options.radius;
		}
		if (options.threshold !== undefined) {
			this.bloomNode.threshold.value = options.threshold;
		}
		this.bloomStrengthUniform.value = this.bloomEnabled ? this.bloomStrength : 0;
	}

	setSize(cssWidth: number, cssHeight: number, pixelRatio = Math.min(window.devicePixelRatio || 1, 2)): void {
		const width = Math.max(1, Math.floor(cssWidth * pixelRatio));
		const height = Math.max(1, Math.floor(cssHeight * pixelRatio));
		if (this.renderTarget.width !== width || this.renderTarget.height !== height) {
			if (this.renderTarget.depthTexture) {
				this.renderTarget.depthTexture.dispose();
				this.renderTarget.depthTexture.image.width = width;
				this.renderTarget.depthTexture.image.height = height;
				this.renderTarget.depthTexture.needsUpdate = true;
			}
			this.renderTarget.setSize(width, height);
		}
	}

	render(scene: THREE.Scene, camera: THREE.Camera, timelinefx: TimelineFXThreeSystem): void {
		//1. Render Three.js scene into the linear HDR RenderTarget (no tone mapping yet)
		const prevToneMapping = this.renderer.toneMapping;
		const prevOutputColorSpace = this.renderer.outputColorSpace;
		this.renderer.toneMapping = THREE.NoToneMapping;
		this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		this.renderer.setRenderTarget(this.renderTarget);
		try {
			this.renderer.render(scene, camera);
		} finally {
			this.renderer.setRenderTarget(null);
			this.renderer.toneMapping = prevToneMapping;
			this.renderer.outputColorSpace = prevOutputColorSpace;
		}

		//2. Compute and draw TimelineFX particles/ribbons/trails/baked into the same HDR color + depth target
		timelinefx.render(this.renderer, camera, this.renderTarget);

		//3. Apply Three.js bloom, tone mapping, and sRGB output to canvas
		this.renderPipeline.render();
	}

	dispose(): void {
		this.renderPipeline.dispose();
		this.renderTarget.dispose();
	}
}
