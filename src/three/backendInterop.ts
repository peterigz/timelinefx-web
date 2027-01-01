import type * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";

export class TimelineFXWebGPURequiredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TimelineFXWebGPURequiredError";
	}
}

interface ThreeBackendTextureData {
	texture?: GPUTexture;
	msaaTexture?: GPUTexture;
	msaaTextures?: GPUTexture[];
}

interface ThreeWebGPUBackendLike {
	isWebGPUBackend?: boolean;
	device?: GPUDevice | null;
	context?: GPUCanvasContext;
	getContext?: () => GPUCanvasContext;
	get: (object: unknown) => ThreeBackendTextureData | undefined;
	textureUtils?: {
		getColorBuffer?: () => GPUTexture;
		getDepthBuffer?: (depth: boolean, stencil: boolean) => GPUTexture;
	};
}

export interface ExtractedWebGPUTarget {
	colorView: GPUTextureView;
	resolveTarget?: GPUTextureView;
	resolvedColorSampleView?: GPUTextureView | null;
	emissiveSampleView?: GPUTextureView | null;
	depthView: GPUTextureView | null;
	depthSampleView: GPUTextureView | null;
	colorFormat: GPUTextureFormat;
	depthFormat: GPUTextureFormat | null;
	sampleCount: number;
	width: number;
	height: number;
	depthCompare: GPUCompareFunction;
}

let warnedCanvasMsaaDepth = false;
const cachedDepthSampleViews = new WeakMap<GPUTexture, GPUTextureView>();
const cachedColorSampleViews = new WeakMap<GPUTexture, GPUTextureView>();

function getColorSampleView(colorTexture: GPUTexture | null): GPUTextureView | null {
	if (!colorTexture || colorTexture.sampleCount !== 1) {
		return null;
	}
	if ((colorTexture.usage & GPUTextureUsage.TEXTURE_BINDING) === 0) {
		return null;
	}
	let view = cachedColorSampleViews.get(colorTexture);
	if (!view) {
		view = colorTexture.createView();
		cachedColorSampleViews.set(colorTexture, view);
	}
	return view;
}

function getDepthSampleView(depthTexture: GPUTexture | null): GPUTextureView | null {
	if (!depthTexture || depthTexture.sampleCount !== 1) {
		return null;
	}
	if ((depthTexture.usage & GPUTextureUsage.TEXTURE_BINDING) === 0) {
		return null;
	}
	let view = cachedDepthSampleViews.get(depthTexture);
	if (!view) {
		view = depthTexture.createView({ aspect: "depth-only" });
		cachedDepthSampleViews.set(depthTexture, view);
	}
	return view;
}

function getWebGPUBackend(renderer: WebGPURenderer): ThreeWebGPUBackendLike {
	const backend = (renderer as unknown as { backend?: ThreeWebGPUBackendLike }).backend;
	if (!backend || backend.isWebGPUBackend !== true) {
		throw new TimelineFXWebGPURequiredError(
			"TimelineFX requires Three.js WebGPURenderer running on native WebGPU (compute shaders and vertex storage buffers are unsupported on the WebGL2 fallback)."
		);
	}
	if (!backend.device) {
		throw new TimelineFXWebGPURequiredError(
			"Three.js WebGPURenderer has not been initialised yet. Call await renderer.init() before creating TimelineFXThreeSystem."
		);
	}
	return backend;
}

export function extractThreeWebGPUDevice(renderer: WebGPURenderer): GPUDevice {
	return getWebGPUBackend(renderer).device!;
}

export function extractRenderTargetViews(renderer: WebGPURenderer, renderTarget: THREE.RenderTarget): ExtractedWebGPUTarget {
	const backend = getWebGPUBackend(renderer);
	const colorData = backend.get(renderTarget.texture);
	const resolvedColorTexture = colorData?.texture;
	if (!resolvedColorTexture) {
		throw new Error(
			"TimelineFXThreeSystem.render(): RenderTarget has not been allocated on the GPU yet. Render your Three.js scene into it (or call renderer.initRenderTarget(target)) first."
		);
	}

	const depthCompare: GPUCompareFunction = renderer.reversedDepthBuffer ? "greater-equal" : "less-equal";
	const msaaColorTexture = colorData?.msaaTexture ?? colorData?.msaaTextures?.[0];
	const isMsaa = msaaColorTexture !== undefined && renderTarget.samples > 1;

	if (isMsaa && !renderTarget.storeMultisampledColorBuffer) {
		throw new Error(
			"TimelineFXThreeSystem.render(): Multisampled RenderTarget must set storeMultisampledColorBuffer: true (and storeMultisampledDepthBuffer: true for depth occlusion) so TimelineFX can load Three.js's MSAA pass."
		);
	}

	const colorTexture = isMsaa ? msaaColorTexture : resolvedColorTexture;
	const colorView = colorTexture.createView();
	const resolveTarget = isMsaa && renderTarget.resolveColorBuffer ? resolvedColorTexture.createView() : undefined;

	let depthTexture: GPUTexture | null = null;
	const rtInternal = backend.get(renderTarget) as { depthTexture?: THREE.DepthTexture } | undefined;
	const threeDepthTex = renderTarget.depthTexture ?? rtInternal?.depthTexture ?? null;
	if (threeDepthTex) {
		const depthData = backend.get(threeDepthTex);
		if (isMsaa) {
			if (!renderTarget.storeMultisampledDepthBuffer) {
				throw new Error(
					"TimelineFXThreeSystem.render(): Multisampled RenderTarget with depthBuffer must set storeMultisampledDepthBuffer: true so TimelineFX can depth-test against Three.js geometry."
				);
			}
			depthTexture = depthData?.msaaTextures?.[0] ?? depthData?.msaaTexture ?? depthData?.texture ?? null;
		} else {
			depthTexture = depthData?.texture ?? null;
		}
	}

	//Validate sample counts and dimensions match before passing into WebGPU beginRenderPass
	if (depthTexture && (
		depthTexture.sampleCount !== colorTexture.sampleCount ||
		depthTexture.width !== colorTexture.width ||
		depthTexture.height !== colorTexture.height
	)) {
		depthTexture = null;
	}

	const emissiveTex = renderTarget.textures.length > 1 ? renderTarget.textures[1] : null;
	const resolvedEmissiveTexture = emissiveTex ? backend.get(emissiveTex)?.texture ?? null : null;

	return {
		colorView,
		resolveTarget,
		resolvedColorSampleView: getColorSampleView(resolvedColorTexture),
		emissiveSampleView: getColorSampleView(resolvedEmissiveTexture),
		depthView: depthTexture ? depthTexture.createView() : null,
		depthSampleView: getDepthSampleView(depthTexture),
		colorFormat: colorTexture.format,
		depthFormat: depthTexture ? depthTexture.format : null,
		sampleCount: colorTexture.sampleCount,
		width: colorTexture.width,
		height: colorTexture.height,
		depthCompare
	};
}

export function extractCanvasViews(renderer: WebGPURenderer): ExtractedWebGPUTarget {
	const backend = getWebGPUBackend(renderer);
	const context = backend.getContext ? backend.getContext() : backend.context;
	if (!context) {
		throw new Error("TimelineFXThreeSystem.renderToCanvas(): Could not access Three.js WebGPU canvas context.");
	}
	const swapchainTexture = context.getCurrentTexture();
	const depthCompare: GPUCompareFunction = renderer.reversedDepthBuffer ? "greater-equal" : "less-equal";
	const currentSamples = (renderer as unknown as { currentSamples?: number }).currentSamples ?? 0;

	let depthTexture: GPUTexture | null = null;
	if (currentSamples <= 1) {
		if (backend.textureUtils?.getDepthBuffer) {
			try {
				const candidate = backend.textureUtils.getDepthBuffer(renderer.depth, renderer.stencil);
				if (candidate && candidate.sampleCount === swapchainTexture.sampleCount
					&& candidate.width === swapchainTexture.width
					&& candidate.height === swapchainTexture.height) {
					depthTexture = candidate;
				}
			} catch {
				depthTexture = null;
			}
		}
	} else if (!warnedCanvasMsaaDepth) {
		warnedCanvasMsaaDepth = true;
		console.warn(
			"TimelineFX: renderToCanvas() with antialias: true draws without Three.js depth occlusion because the canvas swapchain is single-sampled while Three.js's default depth buffer is multisampled. Use TimelineFXThreeComposer or a RenderTarget for full HDR bloom + MSAA depth occlusion."
		);
	}

	return {
		colorView: swapchainTexture.createView(),
		depthView: depthTexture ? depthTexture.createView() : null,
		depthSampleView: getDepthSampleView(depthTexture),
		colorFormat: swapchainTexture.format,
		depthFormat: depthTexture ? depthTexture.format : null,
		sampleCount: swapchainTexture.sampleCount,
		width: swapchainTexture.width,
		height: swapchainTexture.height,
		depthCompare
	};
}

export function createLoadRenderPassDescriptor(target: ExtractedWebGPUTarget, label = "TimelineFX Three Render"): GPURenderPassDescriptor {
	const colorAttachment: GPURenderPassColorAttachment = {
		view: target.colorView,
		resolveTarget: target.resolveTarget,
		loadOp: "load",
		storeOp: "store"
	};
	const descriptor: GPURenderPassDescriptor = {
		label,
		colorAttachments: [colorAttachment]
	};
	if (target.depthView && target.depthFormat) {
		const hasStencil = target.depthFormat.includes("stencil");
		const depthAttachment: GPURenderPassDepthStencilAttachment = {
			view: target.depthView,
			depthLoadOp: "load",
			depthStoreOp: "store"
		};
		if (hasStencil) {
			depthAttachment.stencilLoadOp = "load";
			depthAttachment.stencilStoreOp = "store";
		}
		descriptor.depthStencilAttachment = depthAttachment;
	}
	return descriptor;
}
