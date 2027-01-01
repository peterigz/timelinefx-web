import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { emissive, mrt, output } from "three/tsl";
import { TFX_WGSL_SHADERS } from "../generated/wgslShaders.js";
import {
	extractCanvasViews,
	extractRenderTargetViews,
	extractThreeWebGPUDevice,
	type ExtractedWebGPUTarget
} from "./backendInterop.js";
import type { TimelineFXThreeStagePass, TimelineFXThreeSystem } from "./TimelineFXThreeSystem.js";

const UNIFORM_STRIDE = 256;
const MAX_BLOOM_MIPS = 6;
const BLOOM_FILTER_SLOTS = MAX_BLOOM_MIPS * 2;

export type TimelineFXToneMappingMode = "aces" | "uncharted2" | "uncharted2-filmic";

export interface TimelineFXThreeComposerOptions {
	width?: number;
	height?: number;
	pixelRatio?: number;
	samples?: 0 | 4;
	bloomEnabled?: boolean;
	bloomStrength?: number;
	bloomRadius?: number;
	bloomThreshold?: number;
	bloomSoftKnee?: number;
	toneMappingMode?: TimelineFXToneMappingMode;
}

export class TimelineFXThreeComposer {
	readonly renderer: WebGPURenderer;
	readonly renderTarget: THREE.RenderTarget;

	private readonly device: GPUDevice;
	private readonly queue: GPUQueue;
	private readonly sampleCount: number;
	private readonly sceneMrt: ReturnType<typeof mrt>;

	private readonly fullscreenVertexModule: GPUShaderModule;
	private readonly tonemapModule: GPUShaderModule;
	private readonly downsampleModule: GPUShaderModule;
	private readonly upsampleModule: GPUShaderModule;
	private readonly compositeModule: GPUShaderModule;
	private readonly linearSampler: GPUSampler;

	private readonly tonemapLayout: GPUBindGroupLayout;
	private readonly downsampleLayout: GPUBindGroupLayout;
	private readonly upsampleLayout: GPUBindGroupLayout;
	private readonly compositeLayout: GPUBindGroupLayout;

	private readonly tonemapOpaquePipeline: GPURenderPipeline;
	private readonly tonemapOverlayPipeline: GPURenderPipeline;
	private readonly downsamplePipeline: GPURenderPipeline;
	private readonly upsamplePipeline: GPURenderPipeline;
	private readonly compositePipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

	private readonly tonemapUniformBuffer: GPUBuffer;
	private readonly tonemapStaging = new ArrayBuffer(UNIFORM_STRIDE * 2);
	private readonly tonemapF32 = new Float32Array(this.tonemapStaging);
	private readonly tonemapU32 = new Uint32Array(this.tonemapStaging);

	private readonly filterUniformBuffer: GPUBuffer;
	private readonly filterStaging = new ArrayBuffer(UNIFORM_STRIDE * BLOOM_FILTER_SLOTS);
	private readonly filterF32 = new Float32Array(this.filterStaging);

	private readonly compositeUniformBuffer: GPUBuffer;
	private readonly compositeStaging = new ArrayBuffer(16);
	private readonly compositeF32 = new Float32Array(this.compositeStaging);
	private readonly compositeU32 = new Uint32Array(this.compositeStaging);
	private readonly emptyEmissiveTexture: GPUTexture;
	private readonly emptyEmissiveView: GPUTextureView;

	//Intermediate tone-mapped sRGB + HDR emissive target where TimelineFX renders cleanly without double-gamma
	private compositeTexture: GPUTexture | null = null;
	private compositeView: GPUTextureView | null = null;
	private compositeMsaaTexture: GPUTexture | null = null;
	private compositeMsaaView: GPUTextureView | null = null;
	private postWidth = 0;
	private postHeight = 0;

	//Dual-Kawase bloom mip chain matching desktop timelinefx-fps-example
	private bloomDownsampleTexture: GPUTexture | null = null;
	private bloomDownsampleMipViews: GPUTextureView[] = [];
	private bloomUpsampleTexture: GPUTexture | null = null;
	private bloomUpsampleMipViews: GPUTextureView[] = [];
	private bloomWidth = 0;
	private bloomHeight = 0;
	private bloomMipLevels = 0;
	private bloomUpsampleMipLevels = 0;

	//Cached bind groups (zero per-frame allocations)
	private tonemapBindGroup: GPUBindGroup | null = null;
	private tonemapSourceView: GPUTextureView | null = null;
	private tonemapEmissiveView: GPUTextureView | null = null;
	private downsampleBindGroups: GPUBindGroup[] = [];
	private upsampleBindGroups: GPUBindGroup[] = [];
	private compositeBindGroup: GPUBindGroup | null = null;

	private bloomEnabled: boolean;
	private bloomStrength: number;
	private bloomRadius: number;
	private bloomThreshold: number;
	private bloomSoftKnee: number;
	private currentToneMappingMode: TimelineFXToneMappingMode;

	private readonly savedClearColor = new THREE.Color();
	private disposed = false;

	constructor(renderer: WebGPURenderer, options: TimelineFXThreeComposerOptions = {}) {
		this.renderer = renderer;
		this.device = extractThreeWebGPUDevice(renderer);
		this.queue = this.device.queue;

		const dpr = options.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
		const width = Math.max(1, Math.floor((options.width ?? renderer.domElement.clientWidth) * dpr));
		const height = Math.max(1, Math.floor((options.height ?? renderer.domElement.clientHeight) * dpr));
		const samples = options.samples ?? 0;
		this.sampleCount = samples > 1 ? samples : 1;

		const depthTexture = new THREE.DepthTexture(width, height, THREE.FloatType);
		depthTexture.format = THREE.DepthFormat;

		this.renderTarget = new THREE.RenderTarget(width, height, {
			count: 2,
			type: THREE.HalfFloatType,
			depthBuffer: true,
			depthTexture,
			samples,
			resolveColorBuffer: true,
			resolveDepthBuffer: false,
			storeMultisampledColorBuffer: samples > 1,
			storeMultisampledDepthBuffer: samples > 1
		});
		this.renderTarget.textures[0].name = "output";
		this.renderTarget.textures[1].name = "emissive";

		this.sceneMrt = mrt({ output, emissive });
		this.sceneMrt.setClearColor("emissive", 0x000000, 0);

		this.bloomEnabled = options.bloomEnabled ?? true;
		this.bloomStrength = options.bloomStrength ?? 1.0;
		this.bloomRadius = options.bloomRadius ?? 1.0;
		this.bloomThreshold = options.bloomThreshold ?? 1.0;
		this.bloomSoftKnee = options.bloomSoftKnee ?? 0.25;
		this.currentToneMappingMode = options.toneMappingMode ?? "uncharted2-filmic";

		this.fullscreenVertexModule = this.device.createShaderModule({
			label: "soft_fullscreen_vertex",
			code: TFX_WGSL_SHADERS.soft_fullscreen_vertex
		});
		this.tonemapModule = this.device.createShaderModule({
			label: "bloom_scene_tonemap_fragment",
			code: TFX_WGSL_SHADERS.bloom_scene_tonemap_fragment
		});
		this.downsampleModule = this.device.createShaderModule({
			label: "bloom_downsample_fragment",
			code: TFX_WGSL_SHADERS.bloom_downsample_fragment
		});
		this.upsampleModule = this.device.createShaderModule({
			label: "bloom_upsample_fragment",
			code: TFX_WGSL_SHADERS.bloom_upsample_fragment
		});
		this.compositeModule = this.device.createShaderModule({
			label: "bloom_composite_fragment",
			code: TFX_WGSL_SHADERS.bloom_composite_fragment
		});

		this.linearSampler = this.device.createSampler({
			label: "TFX Bloom Linear Sampler",
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge"
		});

		this.tonemapLayout = this.device.createBindGroupLayout({
			label: "TFX Scene Tonemap Layout",
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
				{ binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 16 } }
			]
		});
		this.downsampleLayout = this.device.createBindGroupLayout({
			label: "TFX Bloom Downsample Layout",
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
				{ binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 32 } }
			]
		});
		this.upsampleLayout = this.device.createBindGroupLayout({
			label: "TFX Bloom Upsample Layout",
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
				{ binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
				{ binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 32 } }
			]
		});
		this.compositeLayout = this.device.createBindGroupLayout({
			label: "TFX Bloom Composite Layout",
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
				{ binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
				{ binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", minBindingSize: 16 } }
			]
		});

		const tonemapPipelineLayout = this.device.createPipelineLayout({ bindGroupLayouts: [this.tonemapLayout] });
		this.tonemapOpaquePipeline = this.device.createRenderPipeline({
			label: "TFX Scene Tonemap Opaque",
			layout: tonemapPipelineLayout,
			vertex: { module: this.fullscreenVertexModule, entryPoint: "soft_fullscreen_vertex" },
			fragment: {
				module: this.tonemapModule,
				entryPoint: "bloom_scene_tonemap_fragment",
				targets: [{ format: "rgba16float" }]
			},
			primitive: { topology: "triangle-list", cullMode: "none" },
			multisample: { count: this.sampleCount }
		});
		this.tonemapOverlayPipeline = this.device.createRenderPipeline({
			label: "TFX Scene Tonemap Overlay",
			layout: tonemapPipelineLayout,
			vertex: { module: this.fullscreenVertexModule, entryPoint: "soft_fullscreen_vertex" },
			fragment: {
				module: this.tonemapModule,
				entryPoint: "bloom_scene_tonemap_fragment",
				targets: [{
					format: "rgba16float",
					blend: {
						color: { operation: "add", srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
						alpha: { operation: "add", srcFactor: "one", dstFactor: "one-minus-src-alpha" }
					}
				}]
			},
			primitive: { topology: "triangle-list", cullMode: "none" },
			multisample: { count: this.sampleCount }
		});

		this.downsamplePipeline = this.device.createRenderPipeline({
			label: "TFX Bloom Downsample",
			layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.downsampleLayout] }),
			vertex: { module: this.fullscreenVertexModule, entryPoint: "soft_fullscreen_vertex" },
			fragment: {
				module: this.downsampleModule,
				entryPoint: "bloom_downsample_fragment",
				targets: [{ format: "rgba16float" }]
			},
			primitive: { topology: "triangle-list", cullMode: "none" }
		});
		this.upsamplePipeline = this.device.createRenderPipeline({
			label: "TFX Bloom Upsample",
			layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.upsampleLayout] }),
			vertex: { module: this.fullscreenVertexModule, entryPoint: "soft_fullscreen_vertex" },
			fragment: {
				module: this.upsampleModule,
				entryPoint: "bloom_upsample_fragment",
				targets: [{ format: "rgba16float" }]
			},
			primitive: { topology: "triangle-list", cullMode: "none" }
		});

		this.tonemapUniformBuffer = this.device.createBuffer({
			label: "TFX Tonemap Uniforms",
			size: UNIFORM_STRIDE * 2,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.filterUniformBuffer = this.device.createBuffer({
			label: "TFX Bloom Filter Uniforms",
			size: UNIFORM_STRIDE * BLOOM_FILTER_SLOTS,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.compositeUniformBuffer = this.device.createBuffer({
			label: "TFX Bloom Composite Uniforms",
			size: 16,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.emptyEmissiveTexture = this.device.createTexture({
			label: "TFX Empty Emissive Fallback",
			size: { width: 1, height: 1 },
			format: "rgba16float",
			usage: GPUTextureUsage.TEXTURE_BINDING
		});
		this.emptyEmissiveView = this.emptyEmissiveTexture.createView();
	}

	get isBloomEnabled(): boolean {
		return this.bloomEnabled;
	}

	get toneMappingMode(): TimelineFXToneMappingMode {
		return this.currentToneMappingMode;
	}

	setToneMappingMode(mode: TimelineFXToneMappingMode): void {
		this.currentToneMappingMode = mode;
	}

	setBloom(options: { enabled?: boolean; strength?: number; radius?: number; threshold?: number; softKnee?: number }): void {
		if (options.enabled !== undefined) {
			this.bloomEnabled = options.enabled;
		}
		if (options.strength !== undefined) {
			this.bloomStrength = options.strength;
		}
		if (options.radius !== undefined) {
			this.bloomRadius = options.radius;
		}
		if (options.threshold !== undefined) {
			this.bloomThreshold = options.threshold;
		}
		if (options.softKnee !== undefined) {
			this.bloomSoftKnee = options.softKnee;
		}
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

	private getCompositePipeline(format: GPUTextureFormat): GPURenderPipeline {
		let pipeline = this.compositePipelines.get(format);
		if (!pipeline) {
			pipeline = this.device.createRenderPipeline({
				label: `TFX Bloom Composite/${format}`,
				layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.compositeLayout] }),
				vertex: { module: this.fullscreenVertexModule, entryPoint: "soft_fullscreen_vertex" },
				fragment: {
					module: this.compositeModule,
					entryPoint: "bloom_composite_fragment",
					targets: [{ format }]
				},
				primitive: { topology: "triangle-list", cullMode: "none" }
			});
			this.compositePipelines.set(format, pipeline);
		}
		return pipeline;
	}

	private destroyPostTextures(): void {
		this.compositeTexture?.destroy();
		this.compositeTexture = null;
		this.compositeView = null;
		this.compositeMsaaTexture?.destroy();
		this.compositeMsaaTexture = null;
		this.compositeMsaaView = null;
		this.bloomDownsampleTexture?.destroy();
		this.bloomDownsampleTexture = null;
		this.bloomDownsampleMipViews.length = 0;
		this.bloomUpsampleTexture?.destroy();
		this.bloomUpsampleTexture = null;
		this.bloomUpsampleMipViews.length = 0;
		this.downsampleBindGroups.length = 0;
		this.upsampleBindGroups.length = 0;
		this.compositeBindGroup = null;
		this.postWidth = 0;
		this.postHeight = 0;
	}

	private ensurePostTextures(width: number, height: number): void {
		if (this.compositeTexture && this.postWidth === width && this.postHeight === height) {
			return;
		}
		this.destroyPostTextures();

		this.postWidth = width;
		this.postHeight = height;

		this.compositeTexture = this.device.createTexture({
			label: "TFX HDR Composite Color",
			size: { width, height },
			format: "rgba16float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		});
		this.compositeView = this.compositeTexture.createView();

		if (this.sampleCount > 1) {
			this.compositeMsaaTexture = this.device.createTexture({
				label: "TFX HDR Composite MSAA Color",
				size: { width, height },
				sampleCount: this.sampleCount,
				format: "rgba16float",
				usage: GPUTextureUsage.RENDER_ATTACHMENT
			});
			this.compositeMsaaView = this.compositeMsaaTexture.createView();
		}

		this.bloomWidth = Math.max(1, width >>> 1);
		this.bloomHeight = Math.max(1, height >>> 1);
		let maxMips = 1;
		let maxDim = Math.max(this.bloomWidth, this.bloomHeight);
		while (maxDim > 1) {
			maxDim >>>= 1;
			maxMips++;
		}
		this.bloomMipLevels = Math.min(MAX_BLOOM_MIPS, maxMips);
		this.bloomUpsampleMipLevels = Math.max(1, this.bloomMipLevels - 1);

		this.bloomDownsampleTexture = this.device.createTexture({
			label: "TFX Bloom Downsample",
			size: { width: this.bloomWidth, height: this.bloomHeight },
			mipLevelCount: this.bloomMipLevels,
			format: "rgba16float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		});
		for (let mip = 0; mip < this.bloomMipLevels; mip++) {
			this.bloomDownsampleMipViews.push(this.bloomDownsampleTexture.createView({
				baseMipLevel: mip,
				mipLevelCount: 1
			}));
		}

		this.bloomUpsampleTexture = this.device.createTexture({
			label: "TFX Bloom Upsample",
			size: { width: this.bloomWidth, height: this.bloomHeight },
			mipLevelCount: this.bloomUpsampleMipLevels,
			format: "rgba16float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		});
		for (let mip = 0; mip < this.bloomUpsampleMipLevels; mip++) {
			this.bloomUpsampleMipViews.push(this.bloomUpsampleTexture.createView({
				baseMipLevel: mip,
				mipLevelCount: 1
			}));
		}

		//Cache downsample bind groups (mip 0 reads compositeView, mip k reads downsample[k - 1])
		for (let mip = 0; mip < this.bloomMipLevels; mip++) {
			const srcView = mip === 0 ? this.compositeView : this.bloomDownsampleMipViews[mip - 1];
			this.downsampleBindGroups.push(this.device.createBindGroup({
				label: `TFX Bloom Downsample BG ${mip}`,
				layout: this.downsampleLayout,
				entries: [
					{ binding: 0, resource: srcView },
					{ binding: 1, resource: this.linearSampler },
					{ binding: 2, resource: { buffer: this.filterUniformBuffer, size: 32 } }
				]
			}));
		}

		//Cache upsample bind groups (deepest reads downsample[mip + 1], others read upsample[mip + 1], plus matching downsample[mip])
		if (this.bloomMipLevels > 1) {
			const deepest = this.bloomMipLevels - 2;
			for (let mip = 0; mip <= deepest; mip++) {
				const smallerView = mip === deepest ? this.bloomDownsampleMipViews[mip + 1] : this.bloomUpsampleMipViews[mip + 1];
				this.upsampleBindGroups.push(this.device.createBindGroup({
					label: `TFX Bloom Upsample BG ${mip}`,
					layout: this.upsampleLayout,
					entries: [
						{ binding: 0, resource: smallerView },
						{ binding: 1, resource: this.bloomDownsampleMipViews[mip] },
						{ binding: 2, resource: this.linearSampler },
						{ binding: 3, resource: { buffer: this.filterUniformBuffer, size: 32 } }
					]
				}));
			}
		}

		this.compositeBindGroup = this.device.createBindGroup({
			label: "TFX Bloom Composite BG",
			layout: this.compositeLayout,
			entries: [
				{ binding: 0, resource: this.compositeView },
				{ binding: 1, resource: this.bloomUpsampleMipViews[0] },
				{ binding: 2, resource: this.linearSampler },
				{ binding: 3, resource: { buffer: this.compositeUniformBuffer, size: 16 } }
			]
		});
	}

	private getTonemapBindGroup(sourceView: GPUTextureView, emissiveView: GPUTextureView): GPUBindGroup {
		if (!this.tonemapBindGroup || this.tonemapSourceView !== sourceView || this.tonemapEmissiveView !== emissiveView) {
			this.tonemapSourceView = sourceView;
			this.tonemapEmissiveView = emissiveView;
			this.tonemapBindGroup = this.device.createBindGroup({
				label: "TFX Scene Tonemap BG",
				layout: this.tonemapLayout,
				entries: [
					{ binding: 0, resource: sourceView },
					{ binding: 1, resource: emissiveView },
					{ binding: 2, resource: { buffer: this.tonemapUniformBuffer, size: 16 } }
				]
			});
		}
		return this.tonemapBindGroup;
	}

	private runSceneTonemapPass(sourceView: GPUTextureView, emissiveView: GPUTextureView, overlay: boolean): void {
		const slot = overlay ? 1 : 0;
		const baseFloat = (slot * UNIFORM_STRIDE) >>> 2;
		const toneMode = this.renderer.toneMapping === THREE.NoToneMapping
			? 0
			: this.currentToneMappingMode === "aces"
				? 1
				: 2;
		this.tonemapF32[baseFloat + 0] = this.renderer.toneMappingExposure;
		this.tonemapU32[baseFloat + 1] = toneMode;
		this.tonemapU32[baseFloat + 2] = overlay ? 1 : 0;
		this.tonemapU32[baseFloat + 3] = 0;
		this.queue.writeBuffer(this.tonemapUniformBuffer, slot * UNIFORM_STRIDE, this.tonemapStaging, slot * UNIFORM_STRIDE, 16);

		const encoder = this.device.createCommandEncoder({
			label: overlay ? "TFX Foreground Tonemap" : "TFX World Tonemap"
		});
		const pass = encoder.beginRenderPass({
			label: overlay ? "TFX Foreground Tonemap Pass" : "TFX World Tonemap Pass",
			colorAttachments: [{
				view: this.compositeMsaaView ?? this.compositeView!,
				resolveTarget: this.compositeMsaaView ? this.compositeView! : undefined,
				loadOp: overlay ? "load" : "clear",
				clearValue: { r: 0, g: 0, b: 0, a: 1 },
				storeOp: "store"
			}]
		});
		pass.setPipeline(overlay ? this.tonemapOverlayPipeline : this.tonemapOpaquePipeline);
		pass.setBindGroup(0, this.getTonemapBindGroup(sourceView, emissiveView), [slot * UNIFORM_STRIDE]);
		pass.draw(3, 1, 0, 0);
		pass.end();
		this.queue.submit([encoder.finish()]);
	}

	private buildCompositeTfxTarget(rtTarget: ExtractedWebGPUTarget): ExtractedWebGPUTarget {
		return {
			colorView: this.compositeMsaaView ?? this.compositeView!,
			resolveTarget: this.compositeMsaaView ? this.compositeView! : undefined,
			resolvedColorSampleView: this.compositeView!,
			depthView: rtTarget.depthView,
			depthSampleView: rtTarget.depthSampleView,
			colorFormat: "rgba16float",
			depthFormat: rtTarget.depthFormat,
			sampleCount: rtTarget.sampleCount,
			width: rtTarget.width,
			height: rtTarget.height,
			depthCompare: rtTarget.depthCompare
		};
	}

	private runBloomAndComposite(): void {
		const canvasTarget = extractCanvasViews(this.renderer);
		const encoder = this.device.createCommandEncoder({ label: "TFX Dual-Kawase Bloom & Composite" });
		const activeStrength = this.bloomEnabled && this.bloomStrength > 0 ? this.bloomStrength : 0;

		if (activeStrength > 0) {
			const radiusScale = Math.max(0.25, Math.min(2.0, this.bloomRadius));
			let slot = 0;

			const writeFilterSlot = (
				destW: number,
				destH: number,
				offsetX: number,
				offsetY: number,
				threshold: number,
				softKnee: number
			): number => {
				const offset = slot * UNIFORM_STRIDE;
				const f = offset >>> 2;
				this.filterF32[f + 0] = 1 / Math.max(1, destW);
				this.filterF32[f + 1] = 1 / Math.max(1, destH);
				this.filterF32[f + 2] = offsetX;
				this.filterF32[f + 3] = offsetY;
				this.filterF32[f + 4] = threshold;
				this.filterF32[f + 5] = softKnee;
				this.filterF32[f + 6] = 0;
				this.filterF32[f + 7] = 0;
				slot++;
				return offset;
			};

			if (this.bloomMipLevels === 1) {
				const dynOffset = writeFilterSlot(
					this.bloomWidth,
					this.bloomHeight,
					1 / Math.max(1, this.postWidth),
					1 / Math.max(1, this.postHeight),
					this.bloomThreshold,
					this.bloomSoftKnee
				);
				const pass = encoder.beginRenderPass({
					label: "TFX Bloom Downsample Single",
					colorAttachments: [{
						view: this.bloomUpsampleMipViews[0],
						loadOp: "clear",
						clearValue: { r: 0, g: 0, b: 0, a: 1 },
						storeOp: "store"
					}]
				});
				pass.setPipeline(this.downsamplePipeline);
				pass.setBindGroup(0, this.downsampleBindGroups[0], [dynOffset]);
				pass.draw(3, 1, 0, 0);
				pass.end();
			} else {
				//1. Downsample chain (5-tap Dual Kawase, threshold + soft-knee on mip 0)
				let srcW = this.postWidth;
				let srcH = this.postHeight;
				for (let mip = 0; mip < this.bloomMipLevels; mip++) {
					const dstW = Math.max(1, this.bloomWidth >>> mip);
					const dstH = Math.max(1, this.bloomHeight >>> mip);
					const dynOffset = writeFilterSlot(
						dstW,
						dstH,
						1 / Math.max(1, srcW),
						1 / Math.max(1, srcH),
						mip === 0 ? this.bloomThreshold : 0,
						mip === 0 ? this.bloomSoftKnee : 0
					);
					const pass = encoder.beginRenderPass({
						label: `TFX Bloom Downsample ${mip}`,
						colorAttachments: [{
							view: this.bloomDownsampleMipViews[mip],
							loadOp: "clear",
							clearValue: { r: 0, g: 0, b: 0, a: 1 },
							storeOp: "store"
						}]
					});
					pass.setPipeline(this.downsamplePipeline);
					pass.setBindGroup(0, this.downsampleBindGroups[mip], [dynOffset]);
					pass.draw(3, 1, 0, 0);
					pass.end();
					srcW = dstW;
					srcH = dstH;
				}

				//2. Upsample chain (4-tap bilinear tent + exact 1:1 matching downsample mip)
				const deepest = this.bloomMipLevels - 2;
				for (let mip = deepest; mip >= 0; mip--) {
					const dstW = Math.max(1, this.bloomWidth >>> mip);
					const dstH = Math.max(1, this.bloomHeight >>> mip);
					const upSrcW = Math.max(1, this.bloomWidth >>> (mip + 1));
					const upSrcH = Math.max(1, this.bloomHeight >>> (mip + 1));
					const dynOffset = writeFilterSlot(
						dstW,
						dstH,
						(0.5 * radiusScale) / Math.max(1, upSrcW),
						(0.5 * radiusScale) / Math.max(1, upSrcH),
						0,
						0
					);
					const pass = encoder.beginRenderPass({
						label: `TFX Bloom Upsample ${mip}`,
						colorAttachments: [{
							view: this.bloomUpsampleMipViews[mip],
							loadOp: "clear",
							clearValue: { r: 0, g: 0, b: 0, a: 1 },
							storeOp: "store"
						}]
					});
					pass.setPipeline(this.upsamplePipeline);
					pass.setBindGroup(0, this.upsampleBindGroups[mip], [dynOffset]);
					pass.draw(3, 1, 0, 0);
					pass.end();
				}
			}

			this.queue.writeBuffer(this.filterUniformBuffer, 0, this.filterStaging, 0, slot * UNIFORM_STRIDE);
		}

		//3. Direct additive composite (max(base, 0) + bloom * strength) straight to canvas swapchain
		this.compositeF32[0] = 1 / Math.max(1, canvasTarget.width);
		this.compositeF32[1] = 1 / Math.max(1, canvasTarget.height);
		this.compositeF32[2] = activeStrength;
		this.compositeU32[3] = this.currentToneMappingMode === "uncharted2-filmic" ? 1 : 0;
		this.queue.writeBuffer(this.compositeUniformBuffer, 0, this.compositeStaging);

		const compositePass = encoder.beginRenderPass({
			label: "TFX Bloom Composite",
			colorAttachments: [{
				view: canvasTarget.colorView,
				loadOp: "clear",
				clearValue: { r: 0, g: 0, b: 0, a: 1 },
				storeOp: "store"
			}]
		});
		compositePass.setPipeline(this.getCompositePipeline(canvasTarget.colorFormat));
		compositePass.setBindGroup(0, this.compositeBindGroup!);
		compositePass.draw(3, 1, 0, 0);
		compositePass.end();

		this.queue.submit([encoder.finish()]);
	}

	render(scene: THREE.Scene, camera: THREE.Camera, timelinefx: TimelineFXThreeSystem): void {
		if (this.disposed) {
			return;
		}
		const prevToneMapping = this.renderer.toneMapping;
		const prevOutputColorSpace = this.renderer.outputColorSpace;
		const prevMrt = this.renderer.getMRT();
		this.renderer.toneMapping = THREE.NoToneMapping;
		this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		this.renderer.setMRT(this.sceneMrt);
		this.renderer.setRenderTarget(this.renderTarget);
		try {
			this.renderer.render(scene, camera);
		} finally {
			this.renderer.setRenderTarget(null);
			this.renderer.setMRT(prevMrt);
			this.renderer.toneMapping = prevToneMapping;
			this.renderer.outputColorSpace = prevOutputColorSpace;
		}

		const rtTarget = extractRenderTargetViews(this.renderer, this.renderTarget);
		this.ensurePostTextures(rtTarget.width, rtTarget.height);

		//1. Tone-map & sRGB-encode Three.js scene before TimelineFX draws (adding only explicit MRT emissive post-tonemap)
		const colorView = rtTarget.resolvedColorSampleView ?? rtTarget.colorView;
		this.runSceneTonemapPass(colorView, rtTarget.emissiveSampleView ?? this.emptyEmissiveView, false);

		//2. Compute and draw TimelineFX particles/ribbons/soft passes directly in sRGB HDR space against scene depth
		timelinefx.renderToWebGPUTarget(this.buildCompositeTfxTarget(rtTarget), camera);

		//3. Dual-Kawase bloom pyramid + direct HDR composite to canvas
		this.runBloomAndComposite();
	}

	renderWithForeground(
		worldScene: THREE.Scene,
		worldCamera: THREE.Camera,
		worldTimelinefx: TimelineFXThreeSystem,
		foregroundScene: THREE.Scene,
		foregroundCamera: THREE.Camera,
		foregroundTimelinefx?: TimelineFXThreeStagePass | null
	): void {
		if (this.disposed) {
			return;
		}
		const prevToneMapping = this.renderer.toneMapping;
		const prevOutputColorSpace = this.renderer.outputColorSpace;
		const prevMrt = this.renderer.getMRT();
		const prevAutoClear = this.renderer.autoClear;
		const prevAutoClearColor = this.renderer.autoClearColor;
		const prevAutoClearDepth = this.renderer.autoClearDepth;
		const prevAutoClearStencil = this.renderer.autoClearStencil;
		this.renderer.getClearColor(this.savedClearColor);
		const prevClearAlpha = this.renderer.getClearAlpha();

		this.renderer.toneMapping = THREE.NoToneMapping;
		this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		this.renderer.setMRT(this.sceneMrt);

		let worldRt: ExtractedWebGPUTarget;
		try {
			//1. Render world Three.js scene into linear HDR MRT RenderTarget (output + emissive)
			this.renderer.autoClear = true;
			this.renderer.autoClearColor = true;
			this.renderer.autoClearDepth = true;
			this.renderer.autoClearStencil = true;
			this.renderer.setRenderTarget(this.renderTarget);
			this.renderer.render(worldScene, worldCamera);
			this.renderer.setRenderTarget(null);
		} finally {
			this.renderer.setRenderTarget(null);
			this.renderer.setMRT(prevMrt);
			this.renderer.toneMapping = prevToneMapping;
			this.renderer.outputColorSpace = prevOutputColorSpace;
			this.renderer.autoClear = prevAutoClear;
			this.renderer.autoClearColor = prevAutoClearColor;
			this.renderer.autoClearDepth = prevAutoClearDepth;
			this.renderer.autoClearStencil = prevAutoClearStencil;
		}

		worldRt = extractRenderTargetViews(this.renderer, this.renderTarget);
		this.ensurePostTextures(worldRt.width, worldRt.height);

		//2. Tone-map & sRGB-encode world scene into composite target before world TimelineFX draws
		const worldColorView = worldRt.resolvedColorSampleView ?? worldRt.colorView;
		this.runSceneTonemapPass(worldColorView, worldRt.emissiveSampleView ?? this.emptyEmissiveView, false);

		//3. Compute and draw world TimelineFX particles/ribbons/soft passes into composite target against world depth
		worldTimelinefx.renderToWebGPUTarget(this.buildCompositeTfxTarget(worldRt), worldCamera);

		//4. Render foreground viewmodel into cleared linear HDR MRT RenderTarget (alpha = 0 background, fresh weapon depth)
		this.renderer.toneMapping = THREE.NoToneMapping;
		this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		this.renderer.setMRT(this.sceneMrt);
		try {
			this.renderer.setClearColor(0x000000, 0);
			this.renderer.autoClear = true;
			this.renderer.autoClearColor = true;
			this.renderer.autoClearDepth = true;
			this.renderer.autoClearStencil = true;
			this.renderer.setRenderTarget(this.renderTarget);
			this.renderer.render(foregroundScene, foregroundCamera);
			this.renderer.setRenderTarget(null);
		} finally {
			this.renderer.setRenderTarget(null);
			this.renderer.setMRT(prevMrt);
			this.renderer.setClearColor(this.savedClearColor, prevClearAlpha);
			this.renderer.toneMapping = prevToneMapping;
			this.renderer.outputColorSpace = prevOutputColorSpace;
			this.renderer.autoClear = prevAutoClear;
			this.renderer.autoClearColor = prevAutoClearColor;
			this.renderer.autoClearDepth = prevAutoClearDepth;
			this.renderer.autoClearStencil = prevAutoClearStencil;
		}

		const fgRt = extractRenderTargetViews(this.renderer, this.renderTarget);

		//5. Tone-map & composite foreground weapon pixels onto composite target
		const fgColorView = fgRt.resolvedColorSampleView ?? fgRt.colorView;
		this.runSceneTonemapPass(fgColorView, fgRt.emissiveSampleView ?? this.emptyEmissiveView, true);

		//6. Draw foreground viewmodel TimelineFX stage (muzzle flashes) against cleared weapon depth
		foregroundTimelinefx?.renderToWebGPUTarget(this.buildCompositeTfxTarget(fgRt), foregroundCamera);

		//7. Dual-Kawase bloom pyramid + direct HDR composite to canvas
		this.runBloomAndComposite();
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.destroyPostTextures();
		this.tonemapBindGroup = null;
		this.tonemapSourceView = null;
		this.tonemapEmissiveView = null;
		this.emptyEmissiveTexture.destroy();
		this.tonemapUniformBuffer.destroy();
		this.filterUniformBuffer.destroy();
		this.compositeUniformBuffer.destroy();
		this.compositePipelines.clear();
		this.renderTarget.dispose();
	}
}
