import type { TfxShaderEntryPoint } from "../generated/wgslShaders.js";
import type { ViewLight } from "../core/types.js";
import type { TimelineFXAtlasManager } from "./TimelineFXAtlasManager.js";
import type { TimelineFXWebGPURenderer } from "./TimelineFXWebGPURenderer.js";

export interface TimelineFXUniforms {
	view: Float32Array;
	projection: Float32Array;
	screenWidth: number;
	screenHeight: number;
	milliseconds: number;
	timerLerp: number;
	updateTime: number;
	cameraPosition: [number, number, number];
	light: ViewLight;
	softDistance: number;
}

export interface TimelineFXRenderTargetConfig {
	colorFormat: GPUTextureFormat;
	depthFormat: GPUTextureFormat | null;
	sampleCount?: number;
	depthCompare?: GPUCompareFunction;
	depthSampleView?: GPUTextureView | null;
}

export interface TimelineFXSoftPassTarget extends TimelineFXRenderTargetConfig {
	colorView: GPUTextureView;
	resolveTarget?: GPUTextureView;
	width: number;
	height: number;
}

export interface TimelineFXDepthCollisionKeyMode {
	bounce: number;
	friction: number;
}

export interface TimelineFXDepthCollisionOptions {
	enabled: boolean;
	groundHeight?: number;
	defaultBounce?: number;
	defaultFriction?: number;
	keyModes?: Record<number, TimelineFXDepthCollisionKeyMode>;
}

export interface TimelineFXCollisionDepthSource {
	depthSampleView: GPUTextureView | null;
	width: number;
	height: number;
	depthCompare?: GPUCompareFunction;
}

export interface TimelineFXWebGPURendererOptions {
	shaders?: Partial<Record<TfxShaderEntryPoint, string>>;
	atlas?: TimelineFXAtlasManager;
	sharedFrom?: TimelineFXWebGPURenderer;
}

export function createDefaultViewLight(): ViewLight {
	//Matches TFXEditor's default preview light (40 deg pitch, 70 deg yaw, intensity 0.85)
	const pitch = (40 * Math.PI) / 180;
	const yaw = (70 * Math.PI) / 180;
	const intensity = 0.85;
	return {
		direction: [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)],
		color: [intensity, intensity, intensity],
		skyColor: [0.25, 0.27, 0.3],
		groundColor: [0.1, 0.09, 0.08]
	};
}

export function createTimelineFXUniforms(): TimelineFXUniforms {
	const view = new Float32Array(16);
	const projection = new Float32Array(16);
	view[0] = 1; view[5] = 1; view[10] = 1; view[15] = 1;
	projection[0] = 1; projection[5] = 1; projection[10] = 1; projection[15] = 1;
	return {
		view,
		projection,
		screenWidth: 1,
		screenHeight: 1,
		milliseconds: 0,
		timerLerp: 0,
		updateTime: 1000 / 60,
		cameraPosition: [0, 0, 0],
		light: createDefaultViewLight(),
		softDistance: 0
	};
}
