import { TFX_WGSL_SHADERS, type TfxShaderEntryPoint } from "../generated/wgslShaders.js";
import {
	getHeapU32,
	getHeapU8,
	readColorRampLayerInfo,
	TFX_ABI,
	TFX_LAYER_FLAGS,
	TFX_RIBBON_DISPATCH_FLAGS,
	type BakedFrameSnapshot,
	type StageFrameSnapshot,
	type TimelineFXWasmModule
} from "../wasm/abi.js";
import type { TimelineFXBakedManager } from "../core/TimelineFXBaked.js";
import type { TimelineFXRuntime } from "../core/TimelineFXRuntime.js";
import { TimelineFXAtlasManager } from "./TimelineFXAtlasManager.js";
import type {
	TimelineFXCollisionDepthSource,
	TimelineFXDepthCollisionKeyMode,
	TimelineFXDepthCollisionOptions,
	TimelineFXRenderTargetConfig,
	TimelineFXSoftPassTarget,
	TimelineFXUniforms,
	TimelineFXWebGPURendererOptions
} from "./types.js";

const INITIAL_INSTANCE_CAPACITY = 10000;
const MAX_COLOR_RAMP_LAYERS = 256;
const RIBBON_GROUP_SIZE = 256;
const UNIFORM_BLOCK_SIZE = TFX_ABI.UNIFORM_BLOCK_SIZE;
const INITIAL_UNIFORM_BLOCKS = 64;
const COLLISION_PUSH_SIZE = 80;
const COLLISION_UNIFORM_SIZE = 192;

function multiplyMat4(a: Float32Array, b: Float32Array, out: Float32Array): void {
	const a00 = a[0], a01 = a[4], a02 = a[8], a03 = a[12];
	const a10 = a[1], a11 = a[5], a12 = a[9], a13 = a[13];
	const a20 = a[2], a21 = a[6], a22 = a[10], a23 = a[14];
	const a30 = a[3], a31 = a[7], a32 = a[11], a33 = a[15];
	for (let col = 0; col < 4; col++) {
		const o = col * 4;
		const b0 = b[o], b1 = b[o + 1], b2 = b[o + 2], b3 = b[o + 3];
		out[o + 0] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * b3;
		out[o + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * b3;
		out[o + 2] = a20 * b0 + a21 * b1 + a22 * b2 + a23 * b3;
		out[o + 3] = a30 * b0 + a31 * b1 + a32 * b2 + a33 * b3;
	}
}

function invertMat4(m: Float32Array, out: Float32Array): boolean {
	const n11 = m[0], n21 = m[1], n31 = m[2], n41 = m[3];
	const n12 = m[4], n22 = m[5], n32 = m[6], n42 = m[7];
	const n13 = m[8], n23 = m[9], n33 = m[10], n43 = m[11];
	const n14 = m[12], n24 = m[13], n34 = m[14], n44 = m[15];

	const t11 = n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44;
	const t12 = n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44;
	const t13 = n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44;
	const t14 = n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34;

	const det = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14;
	if (Math.abs(det) <= 1e-12) {
		return false;
	}
	const detInv = 1 / det;
	out[0] = t11 * detInv;
	out[1] = (n24 * n33 * n41 - n23 * n34 * n41 - n24 * n31 * n43 + n21 * n34 * n43 + n23 * n31 * n44 - n21 * n33 * n44) * detInv;
	out[2] = (n22 * n34 * n41 - n24 * n32 * n41 + n24 * n31 * n42 - n21 * n34 * n42 - n22 * n31 * n44 + n21 * n32 * n44) * detInv;
	out[3] = (n23 * n32 * n41 - n22 * n33 * n41 - n23 * n31 * n42 + n21 * n33 * n42 + n22 * n31 * n43 - n21 * n32 * n43) * detInv;

	out[4] = t12 * detInv;
	out[5] = (n13 * n34 * n41 - n14 * n33 * n41 + n14 * n31 * n43 - n11 * n34 * n43 - n13 * n31 * n44 + n11 * n33 * n44) * detInv;
	out[6] = (n14 * n32 * n41 - n12 * n34 * n41 - n14 * n31 * n42 + n11 * n34 * n42 + n12 * n31 * n44 - n11 * n32 * n44) * detInv;
	out[7] = (n12 * n33 * n41 - n13 * n32 * n41 + n13 * n31 * n42 - n11 * n33 * n42 - n12 * n31 * n43 + n11 * n32 * n43) * detInv;

	out[8] = t13 * detInv;
	out[9] = (n14 * n23 * n41 - n13 * n24 * n41 - n14 * n21 * n43 + n11 * n24 * n43 + n13 * n21 * n44 - n11 * n23 * n44) * detInv;
	out[10] = (n12 * n24 * n41 - n14 * n22 * n41 + n14 * n21 * n42 - n11 * n24 * n42 - n12 * n21 * n44 + n11 * n22 * n44) * detInv;
	out[11] = (n13 * n22 * n41 - n12 * n23 * n41 - n13 * n21 * n42 + n11 * n23 * n42 + n12 * n21 * n43 - n11 * n22 * n43) * detInv;

	out[12] = t14 * detInv;
	out[13] = (n13 * n24 * n31 - n14 * n23 * n31 + n14 * n21 * n33 - n11 * n24 * n33 - n13 * n21 * n34 + n11 * n23 * n34) * detInv;
	out[14] = (n14 * n22 * n31 - n12 * n24 * n31 - n14 * n21 * n32 + n11 * n24 * n32 + n12 * n21 * n34 - n11 * n22 * n34) * detInv;
	out[15] = (n12 * n23 * n31 - n13 * n22 * n31 + n13 * n21 * n32 - n11 * n23 * n32 - n12 * n21 * n33 + n11 * n22 * n33) * detInv;
	return true;
}

interface ManagedBuffer {
	buffer: GPUBuffer | null;
	capacity: number;
}

interface CachedBindGroup {
	bindGroup: GPUBindGroup | null;
	generation: number;
}

interface SavedKeyRange {
	sortKey: number;
	cpuStart: number;
	cpuCount: number;
	gpuStart: number;
	gpuCount: number;
}

interface SavedRibbonBucket {
	layer: number;
	sortKey: number;
	indexOffset: number;
	indexCount: number;
	totalSegments: number;
	flags: number;
	globalsOffset: number;
}

interface RibbonSet {
	segments: ManagedBuffer;
	instances: ManagedBuffer;
	emitters: ManagedBuffer;
	vertices: ManagedBuffer;
	indices: ManagedBuffer;
	graphLookups: ManagedBuffer;
	computeBindGroup: CachedBindGroup;
	renderBindGroup: CachedBindGroup;
	firstGlobalsBlock: number;
	buckets: SavedRibbonBucket[];
	bucketCount: number;
	globalsStaging: Uint8Array<ArrayBuffer>;
	active: boolean;
}

interface RenderPipelineSet {
	billboardCutout: [GPURenderPipeline, GPURenderPipeline];
	billboardBlended: [GPURenderPipeline[], GPURenderPipeline[]];
	ribbonCutout: [GPURenderPipeline, GPURenderPipeline];
	ribbonBlended: [GPURenderPipeline[], GPURenderPipeline[]];
	bakedBillboard: GPURenderPipeline;
}

interface SoftPipelineSet {
	billboardBlended: [GPURenderPipeline[], GPURenderPipeline[]];
	ribbonBlended: [GPURenderPipeline[], GPURenderPipeline[]];
	upsample: GPURenderPipeline;
}

interface CachedDepthBindGroup {
	bindGroup: GPUBindGroup | null;
	generation: number;
	depthView: GPUTextureView | null;
}

function createCachedDepthBindGroup(): CachedDepthBindGroup {
	return { bindGroup: null, generation: -1, depthView: null };
}

function createManagedBuffer(): ManagedBuffer {
	return { buffer: null, capacity: 0 };
}

function createCachedBindGroup(): CachedBindGroup {
	return { bindGroup: null, generation: -1 };
}

function createRibbonSet(): RibbonSet {
	return {
		segments: createManagedBuffer(),
		instances: createManagedBuffer(),
		emitters: createManagedBuffer(),
		vertices: createManagedBuffer(),
		indices: createManagedBuffer(),
		graphLookups: createManagedBuffer(),
		computeBindGroup: createCachedBindGroup(),
		renderBindGroup: createCachedBindGroup(),
		firstGlobalsBlock: 0,
		buckets: [],
		bucketCount: 0,
		globalsStaging: new Uint8Array(0),
		active: false
	};
}

function colorRampFormat(bytesPerPixel: number): GPUTextureFormat {
	if (bytesPerPixel === 4) return "rgba8unorm";
	if (bytesPerPixel === 16) return "rgba32float";
	return "rgba16float";
}

function blendStateForMode(mode: number): GPUBlendState {
	switch (mode) {
		case 1: //multiply
			return {
				color: { operation: "add", srcFactor: "dst", dstFactor: "one-minus-src-alpha" },
				alpha: { operation: "add", srcFactor: "zero", dstFactor: "one" }
			};
		case 2: //subtract
			return {
				color: { operation: "reverse-subtract", srcFactor: "one", dstFactor: "one" },
				alpha: { operation: "add", srcFactor: "zero", dstFactor: "one" }
			};
		case 3: //absorb
			return {
				color: { operation: "add", srcFactor: "zero", dstFactor: "one-minus-src" },
				alpha: { operation: "add", srcFactor: "zero", dstFactor: "one" }
			};
		default: //premultiplied
			return {
				color: { operation: "add", srcFactor: "one", dstFactor: "one-minus-src-alpha" },
				alpha: { operation: "add", srcFactor: "one", dstFactor: "one-minus-src-alpha" }
			};
	}
}

export class TimelineFXWebGPURenderer {
	readonly device: GPUDevice;
	readonly queue: GPUQueue;
	readonly atlas: TimelineFXAtlasManager;
	private readonly ownsAtlas: boolean;
	private readonly ownsPipelines: boolean;

	private readonly shaderModules: Map<TfxShaderEntryPoint, GPUShaderModule>;
	private readonly pipelineSets: Map<string, RenderPipelineSet>;
	private readonly softPipelineSets: Map<string, SoftPipelineSet>;

	private readonly billboardLayout: GPUBindGroupLayout;
	private readonly softBillboardLayout: GPUBindGroupLayout;
	private readonly bakedBillboardLayout: GPUBindGroupLayout;
	private readonly ribbonLayout: GPUBindGroupLayout;
	private readonly softRibbonLayout: GPUBindGroupLayout;
	private readonly softDepthDownsampleLayout: GPUBindGroupLayout;
	private readonly softUpsampleLayout: GPUBindGroupLayout;
	private readonly softDepthDownsamplePipeline: GPURenderPipeline;
	private readonly particleKernelLayout: GPUBindGroupLayout;
	private readonly particleCollisionLayout: GPUBindGroupLayout;
	private readonly copyCollisionDepthLayout: GPUBindGroupLayout;
	private readonly ribbonComputeLayout: GPUBindGroupLayout;
	private readonly playbackLayout: GPUBindGroupLayout;

	private readonly particleKernel: GPUComputePipeline;
	private readonly particleCollisionKernel: GPUComputePipeline;
	private readonly copyCollisionDepthPipeline: GPUComputePipeline;
	private readonly ribbonComputePipeline: GPUComputePipeline;
	private readonly trailComputePipeline: GPUComputePipeline;
	private readonly spritePlaybackPipeline: GPUComputePipeline;
	private readonly ribbonPlaybackPipeline: GPUComputePipeline;
	private readonly atlasSampler: GPUSampler;

	private uniforms: ManagedBuffer = createManagedBuffer();
	private uniformStaging: Uint8Array<ArrayBuffer> = new Uint8Array(0);
	private uniformStagingF32: Float32Array = new Float32Array(0);
	private uniformStagingU32: Uint32Array = new Uint32Array(0);
	private uniformBlockCapacity = 0;
	private resourceGeneration = 1;
	private lastAtlasGeneration = -1;

	//Global library GPU buffers
	private colorRamps: GPUTexture | null = null;
	private colorRampsView: GPUTextureView | null = null;
	private colorRampLayerCapacity = 0;
	private colorRampLayerVersions = new Uint32Array(0);
	private imageData: ManagedBuffer = createManagedBuffer();
	private emitterProperties: ManagedBuffer = createManagedBuffer();
	private graphLookups: ManagedBuffer = createManagedBuffer();
	private propertiesVersion = 0;
	private shapesVersion = 0;
	private colorRampsVersion = 0;
	private graphLookupsVersion = 0;

	//Live billboard ping-pong instance buffers & per-layer sort-key ranges
	private instanceBuffers: [ManagedBuffer, ManagedBuffer] = [createManagedBuffer(), createManagedBuffer()];
	private billboardBindGroups: [CachedBindGroup, CachedBindGroup] = [createCachedBindGroup(), createCachedBindGroup()];
	private softBillboardFullBindGroups: [CachedDepthBindGroup, CachedDepthBindGroup] = [createCachedDepthBindGroup(), createCachedDepthBindGroup()];
	private softBillboardQuarterBindGroups: [CachedDepthBindGroup, CachedDepthBindGroup] = [createCachedDepthBindGroup(), createCachedDepthBindGroup()];
	private softRibbonFullBindGroup: CachedDepthBindGroup = createCachedDepthBindGroup();
	private softRibbonQuarterBindGroup: CachedDepthBindGroup = createCachedDepthBindGroup();
	private currentInstanceBuffer = 0;
	private instanceCapacity = 0;
	private instanceCount = 0;
	private libraryLayerCount = 0;
	private layerFlags = new Uint32Array(TFX_ABI.MAX_LAYERS);
	private layerKeyOffsets = new Uint32Array(TFX_ABI.MAX_LAYERS);
	private layerKeyCounts = new Uint32Array(TFX_ABI.MAX_LAYERS);
	private keyRanges: SavedKeyRange[] = [];
	private keyRangeCount = 0;

	//Soft particle layer masks & quarter-res bilateral upsample resources
	private softLayerMask = 0;
	private quarterSoftLayerMask = 0;
	private softQuarterScale = 2;
	private renderDrawBlock = 1;
	private frameViewUniformsReady = false;
	private quarterColorTexture: GPUTexture | null = null;
	private quarterColorView: GPUTextureView | null = null;
	private quarterDepthTexture: GPUTexture | null = null;
	private quarterDepthView: GPUTextureView | null = null;
	private quarterWidth = 0;
	private quarterHeight = 0;
	private softDownsampleUniformBuffer: GPUBuffer | null = null;
	private softUpsampleUniformBuffer: GPUBuffer | null = null;
	private readonly softDownsampleStaging = new ArrayBuffer(32);
	private readonly softDownsampleU32 = new Uint32Array(this.softDownsampleStaging);
	private readonly softDownsampleF32 = new Float32Array(this.softDownsampleStaging);
	private readonly softUpsampleStaging = new ArrayBuffer(32);
	private readonly softUpsampleU32 = new Uint32Array(this.softUpsampleStaging);
	private readonly softUpsampleF32 = new Float32Array(this.softUpsampleStaging);
	private softDownsampleBindGroup: CachedDepthBindGroup = createCachedDepthBindGroup();
	private softUpsampleBindGroup: CachedDepthBindGroup = createCachedDepthBindGroup();

	//GPU simulated particles & screen-space depth collision
	private particlePool: ManagedBuffer = createManagedBuffer();
	private particleUpload: ManagedBuffer = createManagedBuffer();
	private particleKernelBindGroups: [CachedBindGroup, CachedBindGroup] = [createCachedBindGroup(), createCachedBindGroup()];
	private particleCollisionBindGroups: [CachedBindGroup, CachedBindGroup] = [createCachedBindGroup(), createCachedBindGroup()];
	private copyCollisionBindGroup: CachedDepthBindGroup = createCachedDepthBindGroup();
	private particlePushBytes = new Uint8Array(TFX_ABI.GPU_PARTICLE_PUSH_SIZE);
	private particleDispatchSlots = new Uint32Array(0);
	private particleDispatchKeys = new Uint32Array(0);
	private particleDispatchCount = 0;

	private depthCollisionEnabled = false;
	private collisionGroundHeight = 0;
	private collisionDefaultBounce = 0.5;
	private collisionDefaultFriction = 0.85;
	private readonly collisionKeyModes = new Map<number, TimelineFXDepthCollisionKeyMode>();
	private collisionDepthBuffer: ManagedBuffer = createManagedBuffer();
	private collisionUniformBuffer: GPUBuffer | null = null;
	private collisionCopyUniformBuffer: GPUBuffer | null = null;
	private readonly collisionUniformStaging = new ArrayBuffer(COLLISION_UNIFORM_SIZE);
	private readonly collisionUniformF32 = new Float32Array(this.collisionUniformStaging);
	private readonly collisionUniformU32 = new Uint32Array(this.collisionUniformStaging);
	private readonly collisionCopyStaging = new Uint32Array(4);
	private readonly tempViewProj = new Float32Array(16);
	private readonly tempInvViewProj = new Float32Array(16);

	//Baked sprite data playback
	private bakedColorRamps: GPUTexture | null = null;
	private bakedColorRampsView: GPUTextureView | null = null;
	private bakedImageData: ManagedBuffer = createManagedBuffer();
	private bakedEmitterProperties: ManagedBuffer = createManagedBuffer();
	private bakedSprites: ManagedBuffer = createManagedBuffer();
	private animationOffsets: ManagedBuffer = createManagedBuffer();
	private animationInstances: ManagedBuffer = createManagedBuffer();
	private playbackInstances: ManagedBuffer = createManagedBuffer();
	private spritePlaybackBindGroup: CachedBindGroup = createCachedBindGroup();
	private bakedBillboardBindGroup: CachedBindGroup = createCachedBindGroup();
	private spriteDataPushBytes = new Uint8Array(TFX_ABI.SPRITE_DATA_PUSH_SIZE);
	private playbackSpriteCount = 0;
	private bakedRibbonData: ManagedBuffer = createManagedBuffer();
	private bakedRibbonProperties: ManagedBuffer = createManagedBuffer();
	private animationRibbonOffsets: ManagedBuffer = createManagedBuffer();
	private ribbonPlaybackBindGroup: CachedBindGroup = createCachedBindGroup();
	private ribbonDataPushBytes = new Uint8Array(TFX_ABI.RIBBON_DATA_PUSH_SIZE);
	private playbackRibbonCount = 0;

	private liveRibbons: RibbonSet = createRibbonSet();
	private bakedRibbons: RibbonSet = createRibbonSet();

	private disposed = false;

	constructor(device: GPUDevice, options: TimelineFXWebGPURendererOptions = {}) {
		this.device = device;
		this.queue = device.queue;
		const shared = options.sharedFrom;
		this.ownsAtlas = !shared && !options.atlas;
		this.ownsPipelines = !shared;
		this.atlas = shared?.atlas ?? options.atlas ?? new TimelineFXAtlasManager(device);

		if (shared) {
			this.shaderModules = shared.shaderModules;
			this.pipelineSets = shared.pipelineSets;
			this.softPipelineSets = shared.softPipelineSets;
			this.billboardLayout = shared.billboardLayout;
			this.softBillboardLayout = shared.softBillboardLayout;
			this.bakedBillboardLayout = shared.bakedBillboardLayout;
			this.ribbonLayout = shared.ribbonLayout;
			this.softRibbonLayout = shared.softRibbonLayout;
			this.softDepthDownsampleLayout = shared.softDepthDownsampleLayout;
			this.softUpsampleLayout = shared.softUpsampleLayout;
			this.softDepthDownsamplePipeline = shared.softDepthDownsamplePipeline;
			this.particleKernelLayout = shared.particleKernelLayout;
			this.particleCollisionLayout = shared.particleCollisionLayout;
			this.copyCollisionDepthLayout = shared.copyCollisionDepthLayout;
			this.ribbonComputeLayout = shared.ribbonComputeLayout;
			this.playbackLayout = shared.playbackLayout;
			this.particleKernel = shared.particleKernel;
			this.particleCollisionKernel = shared.particleCollisionKernel;
			this.copyCollisionDepthPipeline = shared.copyCollisionDepthPipeline;
			this.ribbonComputePipeline = shared.ribbonComputePipeline;
			this.trailComputePipeline = shared.trailComputePipeline;
			this.spritePlaybackPipeline = shared.spritePlaybackPipeline;
			this.ribbonPlaybackPipeline = shared.ribbonPlaybackPipeline;
			this.atlasSampler = shared.atlasSampler;
		} else {
			this.shaderModules = new Map();
			this.pipelineSets = new Map();
			this.softPipelineSets = new Map();
			const shaderOverrides = options.shaders ?? {};
			for (const entryPoint of Object.keys(TFX_WGSL_SHADERS) as TfxShaderEntryPoint[]) {
				const code = shaderOverrides[entryPoint] ?? TFX_WGSL_SHADERS[entryPoint];
				this.shaderModules.set(entryPoint, device.createShaderModule({ label: entryPoint, code }));
			}

			this.billboardLayout = this.createRenderLayout(4, TFX_ABI.DRAW_CONSTANTS_SIZE, "TFX Billboard Layout", false);
			this.softBillboardLayout = this.createRenderLayout(4, TFX_ABI.DRAW_CONSTANTS_SIZE, "TFX Soft Billboard Layout", true);
			this.bakedBillboardLayout = this.createRenderLayout(3, TFX_ABI.DRAW_CONSTANTS_SIZE, "TFX Baked Billboard Layout", false);
			this.ribbonLayout = this.createRenderLayout(5, TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE, "TFX Ribbon Layout", false);
			this.softRibbonLayout = this.createRenderLayout(5, TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE, "TFX Soft Ribbon Layout", true);

			this.softDepthDownsampleLayout = device.createBindGroupLayout({
				label: "TFX Soft Depth Downsample Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
					{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", minBindingSize: 32 } }
				]
			});
			this.softUpsampleLayout = device.createBindGroupLayout({
				label: "TFX Soft Upsample Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
					{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
					{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
					{ binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", minBindingSize: 32 } }
				]
			});
			this.softDepthDownsamplePipeline = device.createRenderPipeline({
				label: "soft_depth_downsample",
				layout: device.createPipelineLayout({ bindGroupLayouts: [this.softDepthDownsampleLayout] }),
				vertex: {
					module: this.shaderModules.get("soft_fullscreen_vertex")!,
					entryPoint: "soft_fullscreen_vertex"
				},
				fragment: {
					module: this.shaderModules.get("soft_depth_downsample_fragment")!,
					entryPoint: "soft_depth_downsample_fragment",
					targets: [{ format: "r32float" }]
				},
				primitive: { topology: "triangle-list", cullMode: "none" }
			});

			this.particleKernelLayout = device.createBindGroupLayout({
				label: "TFX Particle Kernel Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: TFX_ABI.GPU_PARTICLE_PUSH_SIZE } }
				]
			});
			this.particleCollisionLayout = device.createBindGroupLayout({
				label: "TFX Particle Collision Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: COLLISION_PUSH_SIZE } },
					{ binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", minBindingSize: COLLISION_UNIFORM_SIZE } },
					{ binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } }
				]
			});
			this.copyCollisionDepthLayout = device.createBindGroupLayout({
				label: "TFX Copy Collision Depth Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float", viewDimension: "2d" } },
					{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", minBindingSize: 16 } }
				]
			});
			this.ribbonComputeLayout = device.createBindGroupLayout({
				label: "TFX Ribbon Compute Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE } }
				]
			});
			this.playbackLayout = device.createBindGroupLayout({
				label: "TFX Playback Layout",
				entries: [
					{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
					{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
					{ binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 0 } }
				]
			});

			this.particleKernel = this.createComputePipeline("simulate_particles", this.particleKernelLayout);
			this.particleCollisionKernel = this.createComputePipeline("simulate_particles_collision", this.particleCollisionLayout);
			this.copyCollisionDepthPipeline = this.createComputePipeline("copy_collision_depth", this.copyCollisionDepthLayout);
			this.ribbonComputePipeline = this.createComputePipeline("tfx_ribbon_compute", this.ribbonComputeLayout);
			this.trailComputePipeline = this.createComputePipeline("tfx_trail_compute", this.ribbonComputeLayout);
			this.spritePlaybackPipeline = this.createComputePipeline("tfx_sprite_playback", this.playbackLayout);
			this.ribbonPlaybackPipeline = this.createComputePipeline("tfx_ribbon_playback", this.playbackLayout);

			this.atlasSampler = device.createSampler({
				label: "TFX Atlas Sampler",
				magFilter: "linear",
				minFilter: "linear",
				mipmapFilter: "linear"
			});
		}

		this.ensureUniformBlocks(INITIAL_UNIFORM_BLOCKS);
	}

	private createRenderLayout(storageCount: number, drawBlockSize: number, label: string, includeSoftDepth: boolean): GPUBindGroupLayout {
		const entries: GPUBindGroupLayoutEntry[] = [];
		for (let binding = 0; binding < storageCount; binding++) {
			entries.push({ binding, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } });
		}
		entries.push(
			{ binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform", minBindingSize: TFX_ABI.VIEW_UNIFORMS_SIZE } },
			{ binding: 10, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", minBindingSize: TFX_ABI.VIEW_UNIFORMS_SIZE } },
			{ binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: drawBlockSize } },
			{ binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d-array" } },
			{ binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float", viewDimension: "2d-array" } },
			{ binding: 9, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } }
		);
		if (includeSoftDepth) {
			entries.push({
				binding: 11,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: "unfilterable-float", viewDimension: "2d" }
			});
		}
		return this.device.createBindGroupLayout({ label, entries });
	}

	private createComputePipeline(entryPoint: TfxShaderEntryPoint, layout: GPUBindGroupLayout): GPUComputePipeline {
		const pipelineLayout = this.device.createPipelineLayout({ bindGroupLayouts: [layout] });
		return this.device.createComputePipeline({
			label: entryPoint,
			layout: pipelineLayout,
			compute: {
				module: this.shaderModules.get(entryPoint)!,
				entryPoint
			}
		});
	}

	private createRenderPipeline(
		vertexEntry: TfxShaderEntryPoint,
		fragmentEntry: TfxShaderEntryPoint,
		layout: GPUBindGroupLayout,
		target: TimelineFXRenderTargetConfig,
		writesDepth: boolean,
		blendMode: number
	): GPURenderPipeline {
		const pipelineLayout = this.device.createPipelineLayout({ bindGroupLayouts: [layout] });
		const sampleCount = target.sampleCount ?? 1;
		const depthCompare = target.depthCompare ?? "less-equal";
		const colorTarget: GPUColorTargetState = {
			format: target.colorFormat,
			blend: writesDepth ? undefined : blendStateForMode(blendMode)
		};
		const descriptor: GPURenderPipelineDescriptor = {
			label: `${vertexEntry}/${fragmentEntry}`,
			layout: pipelineLayout,
			vertex: {
				module: this.shaderModules.get(vertexEntry)!,
				entryPoint: vertexEntry
			},
			fragment: {
				module: this.shaderModules.get(fragmentEntry)!,
				entryPoint: fragmentEntry,
				targets: [colorTarget]
			},
			primitive: {
				topology: "triangle-list",
				cullMode: "none"
			},
			multisample: { count: sampleCount }
		};
		if (target.depthFormat !== null) {
			descriptor.depthStencil = {
				format: target.depthFormat,
				depthWriteEnabled: writesDepth,
				depthCompare
			};
		}
		return this.device.createRenderPipeline(descriptor);
	}

	private getOrCreatePipelineSet(target: TimelineFXRenderTargetConfig): RenderPipelineSet {
		const sampleCount = target.sampleCount ?? 1;
		const depthCompare = target.depthCompare ?? "less-equal";
		const key = `${target.colorFormat}|${target.depthFormat ?? "none"}|${sampleCount}|${depthCompare}`;
		let set = this.pipelineSets.get(key);
		if (set) {
			return set;
		}

		const bbVert: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_billboard_vertex", "tfx_billboard_lit_vertex"];
		const bbFragBlended: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_billboard_fragment", "tfx_billboard_lit_fragment"];
		const bbFragCutout: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_billboard_cutout_fragment", "tfx_billboard_lit_cutout_fragment"];
		const rbVert: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_ribbon_vertex", "tfx_ribbon_lit_vertex"];
		const rbFragBlended: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_ribbon_fragment", "tfx_ribbon_lit_fragment"];
		const rbFragCutout: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_ribbon_cutout_fragment", "tfx_ribbon_lit_cutout_fragment"];

		const billboardCutout: [GPURenderPipeline, GPURenderPipeline] = [
			this.createRenderPipeline(bbVert[0], bbFragCutout[0], this.billboardLayout, target, true, 0),
			this.createRenderPipeline(bbVert[1], bbFragCutout[1], this.billboardLayout, target, true, 0)
		];
		const ribbonCutout: [GPURenderPipeline, GPURenderPipeline] = [
			this.createRenderPipeline(rbVert[0], rbFragCutout[0], this.ribbonLayout, target, true, 0),
			this.createRenderPipeline(rbVert[1], rbFragCutout[1], this.ribbonLayout, target, true, 0)
		];

		const billboardBlended: [GPURenderPipeline[], GPURenderPipeline[]] = [[], []];
		const ribbonBlended: [GPURenderPipeline[], GPURenderPipeline[]] = [[], []];
		for (let lit = 0; lit < 2; lit++) {
			for (let mode = 0; mode < 4; mode++) {
				billboardBlended[lit].push(this.createRenderPipeline(bbVert[lit], bbFragBlended[lit], this.billboardLayout, target, false, mode));
				ribbonBlended[lit].push(this.createRenderPipeline(rbVert[lit], rbFragBlended[lit], this.ribbonLayout, target, false, mode));
			}
		}

		const bakedBillboard = this.createRenderPipeline(
			"tfx_billboard_baked_vertex",
			"tfx_billboard_fragment",
			this.bakedBillboardLayout,
			target,
			false,
			0
		);

		set = { billboardCutout, billboardBlended, ribbonCutout, ribbonBlended, bakedBillboard };
		this.pipelineSets.set(key, set);
		return set;
	}

	private getOrCreateSoftPipelineSet(colorFormat: GPUTextureFormat, sampleCount = 1): SoftPipelineSet {
		const key = `${colorFormat}|s${sampleCount}`;
		let set = this.softPipelineSets.get(key);
		if (set) {
			return set;
		}
		const targetNoDepth: TimelineFXRenderTargetConfig = {
			colorFormat,
			depthFormat: null,
			sampleCount
		};
		const bbVert: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_billboard_vertex", "tfx_billboard_lit_vertex"];
		const bbSoftFrag: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["soft_billboard_fragment", "soft_billboard_lit_fragment"];
		const rbVert: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["tfx_ribbon_vertex", "tfx_ribbon_lit_vertex"];
		const rbSoftFrag: [TfxShaderEntryPoint, TfxShaderEntryPoint] = ["soft_ribbon_fragment", "soft_ribbon_lit_fragment"];

		const billboardBlended: [GPURenderPipeline[], GPURenderPipeline[]] = [[], []];
		const ribbonBlended: [GPURenderPipeline[], GPURenderPipeline[]] = [[], []];
		for (let lit = 0; lit < 2; lit++) {
			for (let mode = 0; mode < 4; mode++) {
				billboardBlended[lit].push(this.createRenderPipeline(bbVert[lit], bbSoftFrag[lit], this.softBillboardLayout, targetNoDepth, false, mode));
				ribbonBlended[lit].push(this.createRenderPipeline(rbVert[lit], rbSoftFrag[lit], this.softRibbonLayout, targetNoDepth, false, mode));
			}
		}

		const upsample = this.device.createRenderPipeline({
			label: `soft_upsample/${colorFormat}`,
			layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.softUpsampleLayout] }),
			vertex: {
				module: this.shaderModules.get("soft_fullscreen_vertex")!,
				entryPoint: "soft_fullscreen_vertex"
			},
			fragment: {
				module: this.shaderModules.get("soft_upsample_fragment")!,
				entryPoint: "soft_upsample_fragment",
				targets: [{
					format: colorFormat,
					blend: blendStateForMode(0)
				}]
			},
			primitive: { topology: "triangle-list", cullMode: "none" },
			multisample: { count: sampleCount }
		});

		set = { billboardBlended, ribbonBlended, upsample };
		this.softPipelineSets.set(key, set);
		return set;
	}

	setSoftLayerMasks(fullSoftMask: number, quarterSoftMask: number, quarterScale = 2): void {
		const sanitizedFull = fullSoftMask | 0;
		const sanitizedQuarter = (quarterSoftMask & ~sanitizedFull) | 0;
		const sanitizedScale = Math.max(2, Math.min(4, Math.round(quarterScale)));
		this.softLayerMask = sanitizedFull;
		this.quarterSoftLayerMask = sanitizedQuarter;
		this.softQuarterScale = sanitizedScale;
	}

	setDepthCollision(options: TimelineFXDepthCollisionOptions): void {
		this.depthCollisionEnabled = options.enabled;
		if (options.groundHeight !== undefined) {
			this.collisionGroundHeight = options.groundHeight;
		}
		if (options.defaultBounce !== undefined) {
			this.collisionDefaultBounce = options.defaultBounce;
		}
		if (options.defaultFriction !== undefined) {
			this.collisionDefaultFriction = options.defaultFriction;
		}
		if (options.keyModes !== undefined) {
			this.collisionKeyModes.clear();
			for (const [keyStr, mode] of Object.entries(options.keyModes)) {
				this.collisionKeyModes.set(Number(keyStr) >>> 0, {
					bounce: mode.bounce,
					friction: mode.friction
				});
			}
		}
	}

	private ensureCollisionBuffers(minDepthBytes: number): void {
		if (!this.collisionUniformBuffer) {
			this.collisionUniformBuffer = this.device.createBuffer({
				label: "TFX Collision Uniforms",
				size: COLLISION_UNIFORM_SIZE,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
			});
			this.bumpGeneration();
		}
		if (!this.collisionCopyUniformBuffer) {
			this.collisionCopyUniformBuffer = this.device.createBuffer({
				label: "TFX Collision Copy Uniforms",
				size: 16,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
			});
			this.bumpGeneration();
		}
		this.ensureBuffer(Math.max(16, minDepthBytes), GPUBufferUsage.STORAGE, this.collisionDepthBuffer);
	}

	private isLayerInMask(layer: number, mask: number): boolean {
		return layer >= 0 && layer < 32 && ((mask & (1 << layer)) !== 0);
	}

	canUseSoftParticles(target: TimelineFXRenderTargetConfig): boolean {
		return Boolean(
			target.depthSampleView &&
			(this.softLayerMask | this.quarterSoftLayerMask) !== 0 &&
			(target.sampleCount ?? 1) === 1
		);
	}

	private getCachedDepthBindGroup(cached: CachedDepthBindGroup, depthView: GPUTextureView): GPUBindGroup | null {
		return cached.bindGroup &&
			cached.generation === this.getCurrentGeneration() &&
			cached.depthView === depthView
			? cached.bindGroup
			: null;
	}

	private createCachedDepthBindGroup(
		cached: CachedDepthBindGroup,
		depthView: GPUTextureView,
		layout: GPUBindGroupLayout,
		entries: GPUBindGroupEntry[]
	): GPUBindGroup {
		const gen = this.getCurrentGeneration();
		cached.bindGroup = this.device.createBindGroup({ layout, entries });
		cached.generation = gen;
		cached.depthView = depthView;
		return cached.bindGroup;
	}

	private ensureQuarterTargets(fullWidth: number, fullHeight: number): void {
		const qWidth = Math.max(1, Math.ceil(fullWidth / this.softQuarterScale));
		const qHeight = Math.max(1, Math.ceil(fullHeight / this.softQuarterScale));
		if (this.quarterColorTexture && this.quarterDepthTexture && this.quarterWidth === qWidth && this.quarterHeight === qHeight) {
			return;
		}
		if (this.quarterColorTexture) {
			this.quarterColorTexture.destroy();
			this.quarterColorTexture = null;
			this.quarterColorView = null;
		}
		if (this.quarterDepthTexture) {
			this.quarterDepthTexture.destroy();
			this.quarterDepthTexture = null;
			this.quarterDepthView = null;
		}
		this.quarterColorTexture = this.device.createTexture({
			label: "TFX Quarter Soft Color",
			size: { width: qWidth, height: qHeight },
			format: "rgba16float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		});
		this.quarterColorView = this.quarterColorTexture.createView();
		this.quarterDepthTexture = this.device.createTexture({
			label: "TFX Quarter Soft Depth",
			size: { width: qWidth, height: qHeight },
			format: "r32float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
		});
		this.quarterDepthView = this.quarterDepthTexture.createView();
		this.quarterWidth = qWidth;
		this.quarterHeight = qHeight;
		this.bumpGeneration();
	}

	private ensureSoftUniformBuffers(): void {
		if (!this.softDownsampleUniformBuffer) {
			this.softDownsampleUniformBuffer = this.device.createBuffer({
				label: "TFX Soft Depth Downsample Uniforms",
				size: 32,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
			});
			this.bumpGeneration();
		}
		if (!this.softUpsampleUniformBuffer) {
			this.softUpsampleUniformBuffer = this.device.createBuffer({
				label: "TFX Soft Upsample Uniforms",
				size: 32,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
			});
			this.bumpGeneration();
		}
	}

	private bumpGeneration(): void {
		this.resourceGeneration++;
	}

	private releaseBuffer(managed: ManagedBuffer): void {
		if (managed.buffer) {
			managed.buffer.destroy();
			managed.buffer = null;
		}
		managed.capacity = 0;
	}

	private createBuffer(sizeInBytes: number, usage: GPUBufferUsageFlags, managed: ManagedBuffer): void {
		this.releaseBuffer(managed);
		this.bumpGeneration();
		const aligned = (Math.max(16, sizeInBytes) + 15) & ~15;
		managed.buffer = this.device.createBuffer({ size: aligned, usage });
		managed.capacity = aligned;
	}

	private ensureBuffer(sizeInBytes: number, usage: GPUBufferUsageFlags, managed: ManagedBuffer): void {
		const needed = Math.max(16, sizeInBytes);
		if (managed.buffer && managed.capacity >= needed) {
			return;
		}
		this.createBuffer(needed + (needed >>> 1), usage, managed);
	}

	private writeWasmBuffer(gpuBuffer: GPUBuffer, dstOffset: number, mod: TimelineFXWasmModule, srcPtr: number, byteLength: number): void {
		if (byteLength === 0 || srcPtr === 0) {
			return;
		}
		const alignedBytes = (byteLength + 3) & ~3;
		const heap = getHeapU8(mod) as Uint8Array<ArrayBuffer>;
		this.queue.writeBuffer(gpuBuffer, dstOffset, heap, srcPtr, alignedBytes);
	}

	private uploadWasmBuffer(mod: TimelineFXWasmModule, srcPtr: number, byteLength: number, usage: GPUBufferUsageFlags, managed: ManagedBuffer): void {
		this.ensureBuffer(byteLength, usage | GPUBufferUsage.COPY_DST, managed);
		this.writeWasmBuffer(managed.buffer!, 0, mod, srcPtr, byteLength);
	}

	private ensureUniformBlocks(blockCount: number): void {
		if (this.uniforms.buffer && blockCount <= this.uniformBlockCapacity) {
			return;
		}
		const capacity = blockCount + (blockCount >>> 1) + 8;
		const totalBytes = capacity * UNIFORM_BLOCK_SIZE;
		const nextStaging = new Uint8Array(totalBytes);
		if (this.uniformStaging.byteLength > 0) {
			nextStaging.set(this.uniformStaging);
		}
		this.uniformStaging = nextStaging;
		this.uniformStagingF32 = new Float32Array(nextStaging.buffer);
		this.uniformStagingU32 = new Uint32Array(nextStaging.buffer);
		this.createBuffer(totalBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, this.uniforms);
		this.uniformBlockCapacity = capacity;
	}

	private writeUniformBlocks(firstBlock: number, endBlock: number): void {
		if (endBlock <= firstBlock) {
			return;
		}
		const offset = firstBlock * UNIFORM_BLOCK_SIZE;
		const bytes = (endBlock - firstBlock) * UNIFORM_BLOCK_SIZE;
		this.queue.writeBuffer(this.uniforms.buffer!, offset, this.uniformStaging, offset, bytes);
	}

	private getCurrentGeneration(): number {
		if (this.atlas.resourceGeneration !== this.lastAtlasGeneration) {
			this.lastAtlasGeneration = this.atlas.resourceGeneration;
			this.resourceGeneration++;
		}
		return this.resourceGeneration;
	}

	private getCachedBindGroup(cached: CachedBindGroup): GPUBindGroup | null {
		return cached.bindGroup && cached.generation === this.getCurrentGeneration() ? cached.bindGroup : null;
	}

	private createCachedBindGroup(cached: CachedBindGroup, layout: GPUBindGroupLayout, entries: GPUBindGroupEntry[]): GPUBindGroup {
		const gen = this.getCurrentGeneration();
		cached.bindGroup = this.device.createBindGroup({ layout, entries });
		cached.generation = gen;
		return cached.bindGroup;
	}

	private appendRenderEntries(entries: GPUBindGroupEntry[], drawBlockSize: number, colorRampsView: GPUTextureView): void {
		entries.push(
			{ binding: 5, resource: { buffer: this.uniforms.buffer!, size: TFX_ABI.VIEW_UNIFORMS_SIZE } },
			{ binding: 10, resource: { buffer: this.uniforms.buffer!, size: TFX_ABI.VIEW_UNIFORMS_SIZE } },
			{ binding: 6, resource: { buffer: this.uniforms.buffer!, size: drawBlockSize } },
			{ binding: 7, resource: this.atlas.view! },
			{ binding: 8, resource: colorRampsView },
			{ binding: 9, resource: this.atlasSampler }
		);
	}

	uploadPendingAtlases(runtime: TimelineFXRuntime): void {
		const uploads = runtime.takePendingAtlasUploads();
		for (const upload of uploads) {
			this.atlas.upload(runtime.mod, upload);
			runtime.releaseAtlasUploadPixels(upload);
		}
	}

	uploadBakedStatic(mod: TimelineFXWasmModule, bakedManager: TimelineFXBakedManager): void {
		const info = bakedManager.getStaticInfo();
		if (this.bakedColorRamps) {
			this.bakedColorRamps.destroy();
			this.bakedColorRamps = null;
			this.bakedColorRampsView = null;
			this.bumpGeneration();
		}
		if (info.rampCount > 0) {
			const format = colorRampFormat(info.rampBytesPerPixel);
			this.bakedColorRamps = this.device.createTexture({
				label: "TFX Baked Color Ramps",
				size: { width: info.rampWidth, height: info.rampHeight, depthOrArrayLayers: info.rampCount },
				format,
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
			});
			this.bakedColorRampsView = this.bakedColorRamps.createView({
				format,
				dimension: "2d-array",
				arrayLayerCount: info.rampCount
			});
			this.bumpGeneration();
			const heap = getHeapU8(mod) as Uint8Array<ArrayBuffer>;
			const sliceBytes = info.rampWidth * info.rampHeight * info.rampBytesPerPixel;
			for (let index = 0; index < info.rampCount; index++) {
				const ptr = bakedManager.getColorRampDataPointer(index);
				if (ptr) {
					this.queue.writeTexture(
						{ texture: this.bakedColorRamps, mipLevel: 0, origin: { x: 0, y: 0, z: index } },
						heap.subarray(ptr, ptr + sliceBytes),
						{ bytesPerRow: info.rampWidth * info.rampBytesPerPixel, rowsPerImage: info.rampHeight },
						{ width: info.rampWidth, height: info.rampHeight, depthOrArrayLayers: 1 }
					);
				}
			}
		}

		this.uploadWasmBuffer(mod, info.imageDataPtr, info.imageDataBytes, GPUBufferUsage.STORAGE, this.bakedImageData);
		this.uploadWasmBuffer(mod, info.emitterPropertiesPtr, info.emitterPropertiesBytes, GPUBufferUsage.STORAGE, this.bakedEmitterProperties);
		this.uploadWasmBuffer(mod, info.spritesPtr, info.spritesBytes, GPUBufferUsage.STORAGE, this.bakedSprites);

		if (info.hasRibbons) {
			this.uploadWasmBuffer(mod, info.ribbonGraphLookupsPtr, info.ribbonGraphLookupsBytes, GPUBufferUsage.STORAGE, this.bakedRibbons.graphLookups);
			this.uploadWasmBuffer(mod, info.ribbonDataPtr, info.ribbonDataBytes, GPUBufferUsage.STORAGE, this.bakedRibbonData);
			this.uploadWasmBuffer(mod, info.ribbonPropertiesPtr, info.ribbonPropertiesBytes, GPUBufferUsage.STORAGE, this.bakedRibbonProperties);
			this.uploadWasmBuffer(mod, info.ribbonSegmentsPtr, info.ribbonSegmentsBytes, GPUBufferUsage.STORAGE, this.bakedRibbons.segments);
			this.uploadWasmBuffer(mod, info.ribbonEmittersPtr, info.ribbonEmittersBytes, GPUBufferUsage.STORAGE, this.bakedRibbons.emitters);
		}
		bakedManager.staticUploaded = true;
	}

	private uploadColorRamps(mod: TimelineFXWasmModule, layerCount: number): void {
		let firstWidth = 0;
		let firstHeight = 0;
		let firstBpp = 8;
		for (let layer = 0; layer < layerCount; layer++) {
			const info = readColorRampLayerInfo(mod, layer);
			if (info.valid) {
				firstWidth = info.width;
				firstHeight = info.height;
				firstBpp = info.bytesPerPixel;
				break;
			}
		}
		if (firstWidth === 0 || firstHeight === 0) {
			return;
		}
		const recreate = layerCount > this.colorRampLayerCapacity || !this.colorRamps;
		if (recreate) {
			const capacity = Math.min(MAX_COLOR_RAMP_LAYERS, layerCount + (layerCount >>> 1) + 1);
			if (this.colorRamps) {
				this.colorRamps.destroy();
			}
			const format = colorRampFormat(firstBpp);
			this.colorRamps = this.device.createTexture({
				label: "TFX Global Color Ramps",
				size: { width: firstWidth, height: firstHeight, depthOrArrayLayers: capacity },
				format,
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
			});
			this.colorRampsView = this.colorRamps.createView({
				format,
				dimension: "2d-array",
				arrayLayerCount: capacity
			});
			this.colorRampLayerCapacity = capacity;
			this.colorRampLayerVersions = new Uint32Array(capacity);
			this.bumpGeneration();
		}

		const heap = getHeapU8(mod) as Uint8Array<ArrayBuffer>;
		const sliceBytes = firstWidth * firstHeight * firstBpp;
		for (let layer = 0; layer < layerCount; layer++) {
			const info = readColorRampLayerInfo(mod, layer);
			if (!recreate && info.version === this.colorRampLayerVersions[layer]) {
				continue;
			}
			this.colorRampLayerVersions[layer] = info.version;
			if (info.valid && info.dataPtr) {
				this.queue.writeTexture(
					{ texture: this.colorRamps!, mipLevel: 0, origin: { x: 0, y: 0, z: layer } },
					heap.subarray(info.dataPtr, info.dataPtr + sliceBytes),
					{ bytesPerRow: firstWidth * firstBpp, rowsPerImage: firstHeight },
					{ width: firstWidth, height: firstHeight, depthOrArrayLayers: 1 }
				);
			}
		}
	}

	private growInstanceBuffers(needed: number): void {
		let capacity = this.instanceCapacity > 0 ? this.instanceCapacity : INITIAL_INSTANCE_CAPACITY;
		while (capacity < needed) {
			capacity += capacity >>> 1;
		}
		const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
		let encoder: GPUCommandEncoder | null = null;
		const oldBuffers: GPUBuffer[] = [];
		for (let i = 0; i < 2; i++) {
			const oldBuf = this.instanceBuffers[i].buffer;
			const oldCap = this.instanceBuffers[i].capacity;
			this.instanceBuffers[i].buffer = null;
			this.createBuffer(capacity * TFX_ABI.INSTANCE_SIZE, usage, this.instanceBuffers[i]);
			if (oldBuf) {
				encoder = encoder ?? this.device.createCommandEncoder({ label: "TFX Grow Instance Buffers" });
				encoder.copyBufferToBuffer(oldBuf, 0, this.instanceBuffers[i].buffer!, 0, oldCap);
				oldBuffers.push(oldBuf);
			}
		}
		if (encoder) {
			this.queue.submit([encoder.finish()]);
			for (const oldBuf of oldBuffers) {
				oldBuf.destroy();
			}
		}
		this.instanceCapacity = capacity;
	}

	private copyRibbonBuckets(mod: TimelineFXWasmModule, bucketsPtr: number, bucketCount: number, set: RibbonSet): void {
		set.bucketCount = 0;
		if (bucketCount === 0 || bucketsPtr === 0) {
			set.active = false;
			return;
		}
		const globalsNeeded = bucketCount * TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE;
		if (set.globalsStaging.byteLength < globalsNeeded) {
			set.globalsStaging = new Uint8Array(globalsNeeded + (globalsNeeded >>> 1));
		}
		const u32 = getHeapU32(mod);
		const heap = getHeapU8(mod);
		const strideU32 = TFX_ABI.SIZEOF_RIBBON_BUCKET >>> 2;
		const baseU32 = bucketsPtr >>> 2;
		for (let i = 0; i < bucketCount; i++) {
			const b = baseU32 + i * strideU32;
			const globalsOffset = i * TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE;
			const srcByte = bucketsPtr + i * TFX_ABI.SIZEOF_RIBBON_BUCKET + 24;
			set.globalsStaging.set(heap.subarray(srcByte, srcByte + TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE), globalsOffset);
			let bucket = set.buckets[i];
			if (!bucket) {
				bucket = { layer: 0, sortKey: 0, indexOffset: 0, indexCount: 0, totalSegments: 0, flags: 0, globalsOffset: 0 };
				set.buckets[i] = bucket;
			}
			bucket.layer = u32[b + 0];
			bucket.sortKey = u32[b + 1];
			bucket.indexOffset = u32[b + 2];
			bucket.indexCount = u32[b + 3];
			bucket.totalSegments = u32[b + 4];
			bucket.flags = u32[b + 5];
			bucket.globalsOffset = globalsOffset;
		}
		set.bucketCount = bucketCount;
		set.active = true;
	}

	uploadFrame(mod: TimelineFXWasmModule, frame: StageFrameSnapshot | null, baked: BakedFrameSnapshot | null): void {
		//Baked playback updates every frame
		this.playbackSpriteCount = 0;
		this.playbackRibbonCount = 0;
		this.bakedRibbons.active = false;
		this.bakedRibbons.bucketCount = 0;

		if (baked && this.bakedSprites.buffer && (baked.spriteCount > 0 || baked.ribbonCount > 0)) {
			this.uploadWasmBuffer(mod, baked.animationInstancesPtr, baked.animationInstancesBytes, GPUBufferUsage.STORAGE, this.animationInstances);
			if (baked.spriteCount > 0) {
				this.uploadWasmBuffer(mod, baked.offsetsPtr, baked.offsetsBytes, GPUBufferUsage.STORAGE, this.animationOffsets);
				this.ensureBuffer(baked.spriteCount * TFX_ABI.INSTANCE_SIZE, GPUBufferUsage.STORAGE, this.playbackInstances);
				const heap = getHeapU8(mod);
				this.spriteDataPushBytes.set(heap.subarray(baked.spritePushPtr, baked.spritePushPtr + TFX_ABI.SPRITE_DATA_PUSH_SIZE));
				this.playbackSpriteCount = baked.spriteCount;
			}
			if (baked.ribbonCount > 0 && this.bakedRibbonData.buffer) {
				this.uploadWasmBuffer(mod, baked.ribbonOffsetsPtr, baked.ribbonOffsetsBytes, GPUBufferUsage.STORAGE, this.animationRibbonOffsets);
				this.ensureBuffer(baked.ribbonCount * TFX_ABI.RIBBON_SIZE, GPUBufferUsage.STORAGE, this.bakedRibbons.instances);
				this.ensureBuffer(baked.ribbonVertexBytes, GPUBufferUsage.STORAGE, this.bakedRibbons.vertices);
				this.ensureBuffer(baked.ribbonIndexBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX, this.bakedRibbons.indices);
				const heap = getHeapU8(mod);
				this.ribbonDataPushBytes.set(heap.subarray(baked.ribbonPushPtr, baked.ribbonPushPtr + TFX_ABI.RIBBON_DATA_PUSH_SIZE));
				this.playbackRibbonCount = baked.ribbonCount;
				this.copyRibbonBuckets(mod, baked.ribbonBucketsPtr, baked.ribbonBucketCount, this.bakedRibbons);
			}
		}

		if (!frame) {
			return;
		}

		this.libraryLayerCount = frame.libraryLayerCount;
		if (frame.libraryLayerCount === 0) {
			this.instanceCount = 0;
			this.keyRangeCount = 0;
			this.particleDispatchCount = 0;
			this.liveRibbons.active = false;
			this.liveRibbons.bucketCount = 0;
		} else if (frame.layerFlagsPtr) {
			const u32 = getHeapU32(mod);
			const base = frame.layerFlagsPtr >>> 2;
			for (let layer = 0; layer < frame.libraryLayerCount; layer++) {
				this.layerFlags[layer] = u32[base + layer];
			}
		}

		if (!frame.stageUpdated) {
			return;
		}

		//Global library buffers (only re-uploaded when version changes)
		if (!this.emitterProperties.buffer || frame.propertiesVersion !== this.propertiesVersion) {
			this.uploadWasmBuffer(mod, frame.propertiesPtr, frame.propertiesBytes, GPUBufferUsage.STORAGE, this.emitterProperties);
			this.propertiesVersion = frame.propertiesVersion;
		}
		if (!this.imageData.buffer || frame.shapesVersion !== this.shapesVersion) {
			this.uploadWasmBuffer(mod, frame.shapesPtr, frame.shapesBytes, GPUBufferUsage.STORAGE, this.imageData);
			this.shapesVersion = frame.shapesVersion;
		}
		if (!this.graphLookups.buffer || frame.graphLookupsVersion !== this.graphLookupsVersion) {
			this.uploadWasmBuffer(mod, frame.graphLookupsPtr, frame.graphLookupsBytes, GPUBufferUsage.STORAGE, this.graphLookups);
			this.graphLookupsVersion = frame.graphLookupsVersion;
		}
		if (!this.colorRamps || frame.colorRampsVersion !== this.colorRampsVersion) {
			this.uploadColorRamps(mod, frame.colorRampLayerCount);
			this.colorRampsVersion = frame.colorRampsVersion;
		}

		//Instance ping-pong buffers
		const needed = frame.neededInstanceCapacity;
		if (needed > this.instanceCapacity || this.instanceCapacity === 0) {
			this.growInstanceBuffers(Math.max(1, needed));
		}
		this.currentInstanceBuffer ^= 1;
		this.writeWasmBuffer(
			this.instanceBuffers[this.currentInstanceBuffer].buffer!,
			0,
			mod,
			frame.instancesPtr,
			frame.instanceCount * TFX_ABI.INSTANCE_SIZE
		);
		this.instanceCount = needed;

		//Copy per-layer key ranges so non-update interpolation frames reuse them
		const u32 = getHeapU32(mod);
		const offsetBase = frame.layerKeyOffsetPtr >>> 2;
		const countBase = frame.layerKeyCountPtr >>> 2;
		for (let layer = 0; layer < frame.libraryLayerCount; layer++) {
			this.layerKeyOffsets[layer] = u32[offsetBase + layer];
			this.layerKeyCounts[layer] = u32[countBase + layer];
		}
		this.keyRangeCount = frame.keyRangeCount;
		const rangeBase = frame.keyRangesPtr >>> 2;
		const rangeStride = TFX_ABI.SIZEOF_KEY_RANGE >>> 2;
		for (let i = 0; i < frame.keyRangeCount; i++) {
			const r = rangeBase + i * rangeStride;
			let range = this.keyRanges[i];
			if (!range) {
				range = { sortKey: 0, cpuStart: 0, cpuCount: 0, gpuStart: 0, gpuCount: 0 };
				this.keyRanges[i] = range;
			}
			range.sortKey = u32[r + 0];
			range.cpuStart = u32[r + 1];
			range.cpuCount = u32[r + 2];
			range.gpuStart = u32[r + 3];
			range.gpuCount = u32[r + 4];
		}

		//GPU simulated particles
		this.particleDispatchCount = 0;
		if (frame.hasGpuParticles && frame.gpuDispatchCount > 0) {
			if ((!this.particlePool.buffer || this.particlePool.capacity < frame.gpuPoolBytes) && frame.gpuPoolBytes > 0) {
				this.createBuffer(frame.gpuPoolBytes, GPUBufferUsage.STORAGE, this.particlePool);
			}
			this.uploadWasmBuffer(mod, frame.gpuUploadPtr, frame.gpuUploadBytes, GPUBufferUsage.STORAGE, this.particleUpload);
			const heap = getHeapU8(mod);
			this.particlePushBytes.set(heap.subarray(frame.gpuPushConstantsPtr, frame.gpuPushConstantsPtr + TFX_ABI.GPU_PARTICLE_PUSH_SIZE));
			if (this.particleDispatchSlots.length < frame.gpuDispatchCount) {
				const nextLen = frame.gpuDispatchCount + (frame.gpuDispatchCount >>> 1);
				this.particleDispatchSlots = new Uint32Array(nextLen);
				this.particleDispatchKeys = new Uint32Array(nextLen);
			}
			const slotBase = frame.gpuDispatchSlotCountsPtr >>> 2;
			const keyBase = frame.gpuDispatchKeysPtr >>> 2;
			for (let i = 0; i < frame.gpuDispatchCount; i++) {
				this.particleDispatchSlots[i] = u32[slotBase + i];
				this.particleDispatchKeys[i] = keyBase ? u32[keyBase + i] : 0;
			}
			this.particleDispatchCount = frame.gpuDispatchCount;
		}

		//Live ribbons and lightweight trails
		if (frame.hasRibbons && frame.ribbonBucketCount > 0) {
			this.uploadWasmBuffer(mod, frame.ribbonSegmentsPtr, frame.ribbonSegmentsBytes, GPUBufferUsage.STORAGE, this.liveRibbons.segments);
			this.uploadWasmBuffer(mod, frame.ribbonInstancesPtr, frame.ribbonInstancesBytes, GPUBufferUsage.STORAGE, this.liveRibbons.instances);
			this.uploadWasmBuffer(mod, frame.ribbonEmittersPtr, frame.ribbonEmittersBytes, GPUBufferUsage.STORAGE, this.liveRibbons.emitters);
			this.ensureBuffer(frame.ribbonVertexBytes, GPUBufferUsage.STORAGE, this.liveRibbons.vertices);
			this.ensureBuffer(frame.ribbonIndexBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX, this.liveRibbons.indices);
			this.copyRibbonBuckets(mod, frame.ribbonBucketsPtr, frame.ribbonBucketCount, this.liveRibbons);
		} else {
			this.liveRibbons.active = false;
			this.liveRibbons.bucketCount = 0;
		}
	}

	private countRenderBlocks(): number {
		//Block 0: view uniforms, plus up to 2 draw blocks per key range, plus 1 for baked billboards
		return 2 + this.keyRangeCount * 2;
	}

	private buildRibbonGeometry(
		computePass: GPUComputePassEncoder,
		set: RibbonSet,
		isLive: boolean,
		uniforms: TimelineFXUniforms,
		block: number
	): number {
		const graphBuffer = isLive ? this.graphLookups.buffer! : set.graphLookups.buffer!;
		const bindGroup = this.getCachedBindGroup(set.computeBindGroup) ?? this.createCachedBindGroup(
			set.computeBindGroup,
			this.ribbonComputeLayout,
			[
				{ binding: 0, resource: { buffer: set.vertices.buffer! } },
				{ binding: 1, resource: { buffer: set.indices.buffer! } },
				{ binding: 2, resource: { buffer: set.emitters.buffer! } },
				{ binding: 3, resource: { buffer: graphBuffer } },
				{ binding: 4, resource: { buffer: set.instances.buffer! } },
				{ binding: 5, resource: { buffer: set.segments.buffer! } },
				{ binding: 6, resource: { buffer: this.uniforms.buffer!, size: TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE } }
			]
		);
		set.firstGlobalsBlock = block;

		let boundTrail = false;
		computePass.setPipeline(this.ribbonComputePipeline);
		for (let i = 0; i < set.bucketCount; i++) {
			const bucket = set.buckets[i];
			const isTrail = (bucket.flags & TFX_RIBBON_DISPATCH_FLAGS.TRAIL) !== 0;
			if (isTrail !== boundTrail) {
				boundTrail = isTrail;
				computePass.setPipeline(isTrail ? this.trailComputePipeline : this.ribbonComputePipeline);
			}
			const blockByteOffset = block * UNIFORM_BLOCK_SIZE;
			this.uniformStaging.set(
				set.globalsStaging.subarray(bucket.globalsOffset, bucket.globalsOffset + TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE),
				blockByteOffset
			);
			const f32Base = blockByteOffset >>> 2;
			if (isLive) {
				this.uniformStagingF32[f32Base + (TFX_ABI.RIBBON_GLOBALS_LERP_OFFSET >>> 2)] = uniforms.timerLerp;
			} else {
				this.uniformStagingF32[f32Base + 0] = uniforms.cameraPosition[0];
				this.uniformStagingF32[f32Base + 1] = uniforms.cameraPosition[1];
				this.uniformStagingF32[f32Base + 2] = uniforms.cameraPosition[2];
			}
			computePass.setBindGroup(0, bindGroup, [blockByteOffset]);
			computePass.dispatchWorkgroups(Math.ceil(bucket.totalSegments / RIBBON_GROUP_SIZE), 1, 1);
			block++;
		}
		return block;
	}

	compute(encoder: GPUCommandEncoder, uniforms: TimelineFXUniforms, collisionDepth?: TimelineFXCollisionDepthSource | null): void {
		this.renderDrawBlock = 1;
		this.frameViewUniformsReady = false;

		let computeBlocks = 0;
		for (let i = 0; i < this.particleDispatchCount; i++) {
			if (this.particleDispatchSlots[i] > 0) computeBlocks++;
		}
		if (this.playbackSpriteCount > 0) computeBlocks++;
		if (this.playbackRibbonCount > 0) computeBlocks++;
		if (this.liveRibbons.active) computeBlocks += this.liveRibbons.bucketCount;
		if (this.bakedRibbons.active) computeBlocks += this.bakedRibbons.bucketCount;

		const renderBlocks = this.countRenderBlocks();
		this.ensureUniformBlocks(renderBlocks + computeBlocks);
		if (computeBlocks === 0) {
			this.particleDispatchCount = 0;
			return;
		}

		//0. Capture half-res world depth buffer right before collision simulation (current frame, zero cutout particles yet)
		const runCollision = this.depthCollisionEnabled && this.particleDispatchCount > 0
			&& this.particlePool.buffer !== null && this.graphLookups.buffer !== null && this.particleUpload.buffer !== null;
		if (runCollision) {
			const hasDepthView = Boolean(collisionDepth?.depthSampleView && collisionDepth.width > 0 && collisionDepth.height > 0);
			const halfWidth = hasDepthView ? Math.max(1, (collisionDepth!.width + 1) >>> 1) : 0;
			const halfHeight = hasDepthView ? Math.max(1, (collisionDepth!.height + 1) >>> 1) : 0;
			this.ensureCollisionBuffers(halfWidth * halfHeight * 4);

			if (hasDepthView) {
				const depthView = collisionDepth!.depthSampleView!;
				const srcW = collisionDepth!.width >>> 0;
				const srcH = collisionDepth!.height >>> 0;
				this.collisionCopyStaging[0] = srcW;
				this.collisionCopyStaging[1] = srcH;
				this.collisionCopyStaging[2] = halfWidth >>> 0;
				this.collisionCopyStaging[3] = halfHeight >>> 0;
				this.queue.writeBuffer(this.collisionCopyUniformBuffer!, 0, this.collisionCopyStaging);

				let copyBg = this.getCachedDepthBindGroup(this.copyCollisionBindGroup, depthView);
				if (!copyBg) {
					copyBg = this.createCachedDepthBindGroup(
						this.copyCollisionBindGroup,
						depthView,
						this.copyCollisionDepthLayout,
						[
							{ binding: 0, resource: depthView },
							{ binding: 1, resource: { buffer: this.collisionDepthBuffer.buffer! } },
							{ binding: 2, resource: { buffer: this.collisionCopyUniformBuffer! } }
						]
					);
				}
				const copyPass = encoder.beginComputePass({ label: "TimelineFX Copy Collision Depth" });
				copyPass.setPipeline(this.copyCollisionDepthPipeline);
				copyPass.setBindGroup(0, copyBg);
				copyPass.dispatchWorkgroups(Math.ceil(halfWidth / 8), Math.ceil(halfHeight / 8), 1);
				copyPass.end();

				multiplyMat4(uniforms.projection, uniforms.view, this.tempViewProj);
				const invertible = invertMat4(this.tempViewProj, this.tempInvViewProj);
				if (invertible) {
					this.collisionUniformF32.set(this.tempViewProj, 0);
					this.collisionUniformF32.set(this.tempInvViewProj, 16);
					this.collisionUniformF32[32] = uniforms.cameraPosition[0];
					this.collisionUniformF32[33] = uniforms.cameraPosition[1];
					this.collisionUniformF32[34] = uniforms.cameraPosition[2];
					this.collisionUniformF32[35] = uniforms.projection[10];
					this.collisionUniformF32[36] = uniforms.projection[14];
					this.collisionUniformF32[37] = 1 / Math.max(1, srcW);
					this.collisionUniformF32[38] = 1 / Math.max(1, srcH);
					this.collisionUniformF32[39] = collisionDepth!.depthCompare === "greater-equal" ? -1 : 1;
					this.collisionUniformU32[40] = halfWidth >>> 0;
					this.collisionUniformU32[41] = halfHeight >>> 0;
					this.collisionUniformU32[42] = srcW;
					this.collisionUniformU32[43] = srcH;
					this.collisionUniformU32[44] = 0;
					this.collisionUniformU32[45] = 0;
					this.collisionUniformU32[46] = 0;
					this.collisionUniformU32[47] = 0;
				} else {
					this.collisionUniformU32.fill(0);
				}
			} else {
				this.collisionUniformU32.fill(0);
			}
			this.queue.writeBuffer(this.collisionUniformBuffer!, 0, this.collisionUniformStaging);
		}

		const pass = encoder.beginComputePass({ label: "TimelineFX Compute" });
		let block = renderBlocks;

		//1. GPU particle kernel (stock or depth-buffer collision hook)
		if (this.particleDispatchCount > 0 && this.particlePool.buffer && this.graphLookups.buffer && this.particleUpload.buffer) {
			const current = this.currentInstanceBuffer;
			if (runCollision) {
				const bindGroup = this.getCachedBindGroup(this.particleCollisionBindGroups[current]) ?? this.createCachedBindGroup(
					this.particleCollisionBindGroups[current],
					this.particleCollisionLayout,
					[
						{ binding: 0, resource: { buffer: this.particlePool.buffer } },
						{ binding: 1, resource: { buffer: this.instanceBuffers[current].buffer! } },
						{ binding: 2, resource: { buffer: this.graphLookups.buffer } },
						{ binding: 3, resource: { buffer: this.particleUpload.buffer } },
						{ binding: 6, resource: { buffer: this.uniforms.buffer!, size: COLLISION_PUSH_SIZE } },
						{ binding: 7, resource: { buffer: this.collisionUniformBuffer!, size: COLLISION_UNIFORM_SIZE } },
						{ binding: 8, resource: { buffer: this.collisionDepthBuffer.buffer! } }
					]
				);
				pass.setPipeline(this.particleCollisionKernel);
				for (let index = 0; index < this.particleDispatchCount; index++) {
					const slotCount = this.particleDispatchSlots[index];
					if (slotCount === 0) continue;
					const offset = block * UNIFORM_BLOCK_SIZE;
					const f32Base = offset >>> 2;
					const mode = this.collisionKeyModes.get(this.particleDispatchKeys[index]);
					this.uniformStaging.set(this.particlePushBytes, offset);
					this.uniformStagingU32[f32Base + 0] = index;
					this.uniformStagingF32[f32Base + 16] = this.collisionGroundHeight;
					this.uniformStagingF32[f32Base + 17] = mode ? mode.bounce : this.collisionDefaultBounce;
					this.uniformStagingF32[f32Base + 18] = mode ? mode.friction : this.collisionDefaultFriction;
					this.uniformStagingU32[f32Base + 19] = 0;
					pass.setBindGroup(0, bindGroup, [offset]);
					pass.dispatchWorkgroups(Math.ceil(slotCount / 256), 1, 1);
					block++;
				}
			} else {
				const bindGroup = this.getCachedBindGroup(this.particleKernelBindGroups[current]) ?? this.createCachedBindGroup(
					this.particleKernelBindGroups[current],
					this.particleKernelLayout,
					[
						{ binding: 0, resource: { buffer: this.particlePool.buffer } },
						{ binding: 1, resource: { buffer: this.instanceBuffers[current].buffer! } },
						{ binding: 2, resource: { buffer: this.graphLookups.buffer } },
						{ binding: 3, resource: { buffer: this.particleUpload.buffer } },
						{ binding: 6, resource: { buffer: this.uniforms.buffer!, size: TFX_ABI.GPU_PARTICLE_PUSH_SIZE } }
					]
				);
				pass.setPipeline(this.particleKernel);
				for (let index = 0; index < this.particleDispatchCount; index++) {
					const slotCount = this.particleDispatchSlots[index];
					if (slotCount === 0) continue;
					const offset = block * UNIFORM_BLOCK_SIZE;
					this.uniformStaging.set(this.particlePushBytes, offset);
					this.uniformStagingU32[offset >>> 2] = index;
					pass.setBindGroup(0, bindGroup, [offset]);
					pass.dispatchWorkgroups(Math.ceil(slotCount / 256), 1, 1);
					block++;
				}
			}
			this.particleDispatchCount = 0;
		}

		//2. Baked sprite playback
		if (this.playbackSpriteCount > 0) {
			const bindGroup = this.getCachedBindGroup(this.spritePlaybackBindGroup) ?? this.createCachedBindGroup(
				this.spritePlaybackBindGroup,
				this.playbackLayout,
				[
					{ binding: 0, resource: { buffer: this.playbackInstances.buffer! } },
					{ binding: 2, resource: { buffer: this.animationOffsets.buffer! } },
					{ binding: 3, resource: { buffer: this.animationInstances.buffer! } },
					{ binding: 4, resource: { buffer: this.bakedSprites.buffer! } },
					{ binding: 5, resource: { buffer: this.bakedEmitterProperties.buffer! } },
					{ binding: 6, resource: { buffer: this.uniforms.buffer!, size: TFX_ABI.SPRITE_DATA_PUSH_SIZE } }
				]
			);
			const offset = block * UNIFORM_BLOCK_SIZE;
			this.uniformStaging.set(this.spriteDataPushBytes, offset);
			pass.setPipeline(this.spritePlaybackPipeline);
			pass.setBindGroup(0, bindGroup, [offset]);
			pass.dispatchWorkgroups(Math.ceil(this.playbackSpriteCount / 128), 1, 1);
			block++;
		}

		//3. Baked ribbon playback
		if (this.playbackRibbonCount > 0) {
			const bindGroup = this.getCachedBindGroup(this.ribbonPlaybackBindGroup) ?? this.createCachedBindGroup(
				this.ribbonPlaybackBindGroup,
				this.playbackLayout,
				[
					{ binding: 0, resource: { buffer: this.bakedRibbons.instances.buffer! } },
					{ binding: 2, resource: { buffer: this.animationRibbonOffsets.buffer! } },
					{ binding: 3, resource: { buffer: this.animationInstances.buffer! } },
					{ binding: 4, resource: { buffer: this.bakedRibbonData.buffer! } },
					{ binding: 5, resource: { buffer: this.bakedRibbonProperties.buffer! } },
					{ binding: 6, resource: { buffer: this.uniforms.buffer!, size: TFX_ABI.RIBBON_DATA_PUSH_SIZE } }
				]
			);
			const offset = block * UNIFORM_BLOCK_SIZE;
			this.uniformStaging.set(this.ribbonDataPushBytes, offset);
			pass.setPipeline(this.ribbonPlaybackPipeline);
			pass.setBindGroup(0, bindGroup, [offset]);
			pass.dispatchWorkgroups(Math.ceil(this.playbackRibbonCount / 128), 1, 1);
			block++;
		}

		//4. Live ribbons & trails geometry
		if (this.liveRibbons.active && this.graphLookups.buffer) {
			block = this.buildRibbonGeometry(pass, this.liveRibbons, true, uniforms, block);
		}

		//5. Baked ribbons geometry
		if (this.bakedRibbons.active) {
			block = this.buildRibbonGeometry(pass, this.bakedRibbons, false, uniforms, block);
		}

		pass.end();
		this.writeUniformBlocks(renderBlocks, block);
	}

	private writeViewUniforms(uniforms: TimelineFXUniforms, depthCompare: GPUCompareFunction = "less-equal"): void {
		const f32 = this.uniformStagingF32;
		const u32 = this.uniformStagingU32;
		f32.set(uniforms.view, 0);
		f32.set(uniforms.projection, 16);
		f32[32] = uniforms.screenWidth;
		f32[33] = uniforms.screenHeight;
		u32[34] = uniforms.milliseconds >>> 0;
		f32[35] = uniforms.timerLerp;
		f32[36] = uniforms.updateTime;
		f32[37] = uniforms.cameraPosition[0];
		f32[38] = uniforms.cameraPosition[1];
		f32[39] = uniforms.cameraPosition[2];
		//tfx_view_light_t at byte offset 160 (float index 40); .w padding slots carry soft-particle depth params
		f32[40] = uniforms.light.direction[0];
		f32[41] = uniforms.light.direction[1];
		f32[42] = uniforms.light.direction[2];
		f32[43] = uniforms.softDistance > 0 ? 1 / uniforms.softDistance : 0;
		f32[44] = uniforms.light.color[0];
		f32[45] = uniforms.light.color[1];
		f32[46] = uniforms.light.color[2];
		f32[47] = uniforms.projection[10];
		f32[48] = uniforms.light.skyColor[0];
		f32[49] = uniforms.light.skyColor[1];
		f32[50] = uniforms.light.skyColor[2];
		f32[51] = uniforms.projection[14];
		f32[52] = uniforms.light.groundColor[0];
		f32[53] = uniforms.light.groundColor[1];
		f32[54] = uniforms.light.groundColor[2];
		f32[55] = depthCompare === "greater-equal" ? -1 : 1;
	}

	private drawInstanceRange(
		pass: GPURenderPassEncoder,
		bindGroup: GPUBindGroup,
		start: number,
		count: number,
		block: number
	): number {
		if (count === 0) {
			return block;
		}
		const offset = block * UNIFORM_BLOCK_SIZE;
		const u32Base = offset >>> 2;
		this.uniformStagingU32[u32Base + 0] = start;
		this.uniformStagingU32[u32Base + 1] = 0;
		this.uniformStagingF32[u32Base + 2] = 0;
		this.uniformStagingF32[u32Base + 3] = 0;
		pass.setBindGroup(0, bindGroup, [offset]);
		pass.draw(6, count, 0, 0);
		return block + 1;
	}

	private renderRibbons(
		pass: GPURenderPassEncoder,
		pipelines: RenderPipelineSet,
		set: RibbonSet,
		isLive: boolean,
		imageData: GPUBuffer,
		colorRampsView: GPUTextureView,
		writesDepth: boolean,
		skipLayerMask: number
	): void {
		let bindGroup = this.getCachedBindGroup(set.renderBindGroup);
		if (!bindGroup) {
			const graphBuffer = isLive ? this.graphLookups.buffer! : set.graphLookups.buffer!;
			const entries: GPUBindGroupEntry[] = [
				{ binding: 0, resource: { buffer: set.vertices.buffer! } },
				{ binding: 1, resource: { buffer: set.instances.buffer! } },
				{ binding: 2, resource: { buffer: set.emitters.buffer! } },
				{ binding: 3, resource: { buffer: graphBuffer } },
				{ binding: 4, resource: { buffer: imageData } }
			];
			this.appendRenderEntries(entries, TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE, colorRampsView);
			bindGroup = this.createCachedBindGroup(set.renderBindGroup, this.ribbonLayout, entries);
		}
		pass.setIndexBuffer(set.indices.buffer!, "uint32");

		let boundPipeline: GPURenderPipeline | null = null;
		for (let i = 0; i < set.bucketCount; i++) {
			const bucket = set.buckets[i];
			const flags = this.layerFlags[bucket.layer] ?? 0;
			const layerWritesDepth = (flags & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0;
			if (layerWritesDepth !== writesDepth) {
				continue;
			}
			if (!writesDepth && skipLayerMask !== 0 && this.isLayerInMask(bucket.layer, skipLayerMask)) {
				continue;
			}
			const lit = (flags & TFX_LAYER_FLAGS.LIT) !== 0 ? 1 : 0;
			const blendMode = (flags & TFX_LAYER_FLAGS.BLEND_MASK) >>> 2;
			const pipeline = writesDepth ? pipelines.ribbonCutout[lit] : pipelines.ribbonBlended[lit][blendMode];
			if (pipeline !== boundPipeline) {
				pass.setPipeline(pipeline);
				boundPipeline = pipeline;
			}
			const offset = (set.firstGlobalsBlock + i) * UNIFORM_BLOCK_SIZE;
			pass.setBindGroup(0, bindGroup, [offset]);
			pass.drawIndexed(bucket.indexCount, 1, bucket.indexOffset, 0, 0);
		}
	}

	private hasLayerMaskWork(mask: number): boolean {
		if (mask === 0 || this.atlas.view === null || this.colorRampsView === null || this.imageData.buffer === null) {
			return false;
		}
		if (this.instanceCount > 0 && this.emitterProperties.buffer !== null) {
			for (let layer = 0; layer < this.libraryLayerCount; layer++) {
				if (this.layerKeyCounts[layer] === 0) continue;
				if ((this.layerFlags[layer] & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0) continue;
				if (this.isLayerInMask(layer, mask)) {
					return true;
				}
			}
		}
		if (this.liveRibbons.active) {
			for (let i = 0; i < this.liveRibbons.bucketCount; i++) {
				const layer = this.liveRibbons.buckets[i].layer;
				const flags = this.layerFlags[layer] ?? 0;
				if ((flags & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0) continue;
				if (this.isLayerInMask(layer, mask)) {
					return true;
				}
			}
		}
		return false;
	}

	get hasDrawableWork(): boolean {
		return this.atlas.view !== null && (
			this.instanceCount > 0 ||
			this.playbackSpriteCount > 0 ||
			this.liveRibbons.active ||
			this.bakedRibbons.active
		);
	}

	get hasFullSoftWork(): boolean {
		return this.hasLayerMaskWork(this.softLayerMask);
	}

	get hasQuarterSoftWork(): boolean {
		return this.hasLayerMaskWork(this.quarterSoftLayerMask);
	}

	get hasSoftWork(): boolean {
		return this.hasFullSoftWork || this.hasQuarterSoftWork;
	}

	hasRegularWork(useSoft: boolean): boolean {
		if (!this.hasDrawableWork) {
			return false;
		}
		if (!useSoft) {
			return true;
		}
		if (this.playbackSpriteCount > 0 || this.bakedRibbons.active) {
			return true;
		}
		const anySoftMask = this.softLayerMask | this.quarterSoftLayerMask;
		if (anySoftMask === 0) {
			return true;
		}
		if (this.instanceCount > 0 && this.colorRampsView !== null && this.imageData.buffer !== null && this.emitterProperties.buffer !== null) {
			for (let layer = 0; layer < this.libraryLayerCount; layer++) {
				if (this.layerKeyCounts[layer] === 0) continue;
				const writesDepth = (this.layerFlags[layer] & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0;
				if (writesDepth || !this.isLayerInMask(layer, anySoftMask)) {
					return true;
				}
			}
		}
		if (this.liveRibbons.active && this.colorRampsView !== null && this.imageData.buffer !== null) {
			for (let i = 0; i < this.liveRibbons.bucketCount; i++) {
				const layer = this.liveRibbons.buckets[i].layer;
				const flags = this.layerFlags[layer] ?? 0;
				const writesDepth = (flags & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0;
				if (writesDepth || !this.isLayerInMask(layer, anySoftMask)) {
					return true;
				}
			}
		}
		return false;
	}

	render(pass: GPURenderPassEncoder, target: TimelineFXRenderTargetConfig, uniforms: TimelineFXUniforms): void {
		if (!this.hasDrawableWork) {
			return;
		}
		const skipSoftMask = this.canUseSoftParticles(target) ? (this.softLayerMask | this.quarterSoftLayerMask) : 0;

		this.ensureUniformBlocks(this.countRenderBlocks());
		this.writeViewUniforms(uniforms, target.depthCompare);
		let block = 1;

		const pipelines = this.getOrCreatePipelineSet(target);
		const liveDataReady = this.colorRampsView !== null && this.imageData.buffer !== null && this.emitterProperties.buffer !== null;

		let billboardBindGroup: GPUBindGroup | null = null;
		if (liveDataReady && this.instanceCount > 0) {
			const current = this.currentInstanceBuffer;
			billboardBindGroup = this.getCachedBindGroup(this.billboardBindGroups[current]);
			if (!billboardBindGroup) {
				const entries: GPUBindGroupEntry[] = [
					{ binding: 0, resource: { buffer: this.instanceBuffers[current].buffer! } },
					{ binding: 1, resource: { buffer: this.instanceBuffers[current ^ 1].buffer! } },
					{ binding: 2, resource: { buffer: this.imageData.buffer! } },
					{ binding: 3, resource: { buffer: this.emitterProperties.buffer! } }
				];
				this.appendRenderEntries(entries, TFX_ABI.DRAW_CONSTANTS_SIZE, this.colorRampsView!);
				billboardBindGroup = this.createCachedBindGroup(this.billboardBindGroups[current], this.billboardLayout, entries);
			}
		}

		//Group 0: depth-writing cutout layers first, then Group 1: blended layers over them
		for (let group = 0; group < 2; group++) {
			const writesDepth = group === 0;
			if (billboardBindGroup) {
				let boundPipeline: GPURenderPipeline | null = null;
				for (let layer = 0; layer < this.libraryLayerCount; layer++) {
					const flags = this.layerFlags[layer];
					const layerWritesDepth = (flags & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0;
					const rangeCount = this.layerKeyCounts[layer];
					if (layerWritesDepth !== writesDepth || rangeCount === 0) {
						continue;
					}
					if (!writesDepth && skipSoftMask !== 0 && this.isLayerInMask(layer, skipSoftMask)) {
						continue;
					}
					const lit = (flags & TFX_LAYER_FLAGS.LIT) !== 0 ? 1 : 0;
					const blendMode = (flags & TFX_LAYER_FLAGS.BLEND_MASK) >>> 2;
					const pipeline = writesDepth ? pipelines.billboardCutout[lit] : pipelines.billboardBlended[lit][blendMode];
					if (pipeline !== boundPipeline) {
						pass.setPipeline(pipeline);
						boundPipeline = pipeline;
					}
					const startRange = this.layerKeyOffsets[layer];
					for (let r = startRange; r < startRange + rangeCount; r++) {
						const range = this.keyRanges[r];
						block = this.drawInstanceRange(pass, billboardBindGroup, range.cpuStart, range.cpuCount, block);
						block = this.drawInstanceRange(pass, billboardBindGroup, range.gpuStart, range.gpuCount, block);
					}
				}
			}

			if (liveDataReady && this.liveRibbons.active) {
				this.renderRibbons(pass, pipelines, this.liveRibbons, true, this.imageData.buffer!, this.colorRampsView!, writesDepth, skipSoftMask);
			}

			if (!this.bakedColorRampsView) {
				continue;
			}
			if (!writesDepth && this.playbackSpriteCount > 0) {
				let bindGroup = this.getCachedBindGroup(this.bakedBillboardBindGroup);
				if (!bindGroup) {
					const entries: GPUBindGroupEntry[] = [
						{ binding: 0, resource: { buffer: this.playbackInstances.buffer! } },
						{ binding: 1, resource: { buffer: this.bakedImageData.buffer! } },
						{ binding: 2, resource: { buffer: this.bakedEmitterProperties.buffer! } }
					];
					this.appendRenderEntries(entries, TFX_ABI.DRAW_CONSTANTS_SIZE, this.bakedColorRampsView);
					bindGroup = this.createCachedBindGroup(this.bakedBillboardBindGroup, this.bakedBillboardLayout, entries);
				}
				pass.setPipeline(pipelines.bakedBillboard);
				block = this.drawInstanceRange(pass, bindGroup, 0, this.playbackSpriteCount, block);
			}
			if (this.bakedRibbons.active) {
				this.renderRibbons(pass, pipelines, this.bakedRibbons, false, this.bakedImageData.buffer!, this.bakedColorRampsView, writesDepth, 0);
			}
		}

		this.renderDrawBlock = block;
		this.frameViewUniformsReady = true;
		this.writeUniformBlocks(0, block);
	}

	private drawSoftLayers(
		pass: GPURenderPassEncoder,
		pipelines: SoftPipelineSet,
		layerMask: number,
		depthView: GPUTextureView,
		billboardCache: [CachedDepthBindGroup, CachedDepthBindGroup],
		ribbonCache: CachedDepthBindGroup,
		block: number
	): number {
		const liveDataReady = this.colorRampsView !== null && this.imageData.buffer !== null && this.emitterProperties.buffer !== null;
		if (!liveDataReady) {
			return block;
		}

		if (this.instanceCount > 0) {
			const current = this.currentInstanceBuffer;
			let bindGroup = this.getCachedDepthBindGroup(billboardCache[current], depthView);
			if (!bindGroup) {
				const entries: GPUBindGroupEntry[] = [
					{ binding: 0, resource: { buffer: this.instanceBuffers[current].buffer! } },
					{ binding: 1, resource: { buffer: this.instanceBuffers[current ^ 1].buffer! } },
					{ binding: 2, resource: { buffer: this.imageData.buffer! } },
					{ binding: 3, resource: { buffer: this.emitterProperties.buffer! } }
				];
				this.appendRenderEntries(entries, TFX_ABI.DRAW_CONSTANTS_SIZE, this.colorRampsView!);
				entries.push({ binding: 11, resource: depthView });
				bindGroup = this.createCachedDepthBindGroup(billboardCache[current], depthView, this.softBillboardLayout, entries);
			}
			let boundPipeline: GPURenderPipeline | null = null;
			for (let layer = 0; layer < this.libraryLayerCount; layer++) {
				const flags = this.layerFlags[layer];
				if ((flags & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0) continue;
				if (!this.isLayerInMask(layer, layerMask)) continue;
				const rangeCount = this.layerKeyCounts[layer];
				if (rangeCount === 0) continue;
				const lit = (flags & TFX_LAYER_FLAGS.LIT) !== 0 ? 1 : 0;
				const blendMode = (flags & TFX_LAYER_FLAGS.BLEND_MASK) >>> 2;
				const pipeline = pipelines.billboardBlended[lit][blendMode];
				if (pipeline !== boundPipeline) {
					pass.setPipeline(pipeline);
					boundPipeline = pipeline;
				}
				const startRange = this.layerKeyOffsets[layer];
				for (let r = startRange; r < startRange + rangeCount; r++) {
					const range = this.keyRanges[r];
					block = this.drawInstanceRange(pass, bindGroup, range.cpuStart, range.cpuCount, block);
					block = this.drawInstanceRange(pass, bindGroup, range.gpuStart, range.gpuCount, block);
				}
			}
		}

		if (this.liveRibbons.active && this.graphLookups.buffer) {
			let bindGroup = this.getCachedDepthBindGroup(ribbonCache, depthView);
			if (!bindGroup) {
				const entries: GPUBindGroupEntry[] = [
					{ binding: 0, resource: { buffer: this.liveRibbons.vertices.buffer! } },
					{ binding: 1, resource: { buffer: this.liveRibbons.instances.buffer! } },
					{ binding: 2, resource: { buffer: this.liveRibbons.emitters.buffer! } },
					{ binding: 3, resource: { buffer: this.graphLookups.buffer } },
					{ binding: 4, resource: { buffer: this.imageData.buffer! } }
				];
				this.appendRenderEntries(entries, TFX_ABI.RIBBON_BUCKET_GLOBALS_SIZE, this.colorRampsView!);
				entries.push({ binding: 11, resource: depthView });
				bindGroup = this.createCachedDepthBindGroup(ribbonCache, depthView, this.softRibbonLayout, entries);
			}
			pass.setIndexBuffer(this.liveRibbons.indices.buffer!, "uint32");
			let boundPipeline: GPURenderPipeline | null = null;
			for (let i = 0; i < this.liveRibbons.bucketCount; i++) {
				const bucket = this.liveRibbons.buckets[i];
				const flags = this.layerFlags[bucket.layer] ?? 0;
				if ((flags & TFX_LAYER_FLAGS.WRITES_DEPTH) !== 0) continue;
				if (!this.isLayerInMask(bucket.layer, layerMask)) continue;
				const lit = (flags & TFX_LAYER_FLAGS.LIT) !== 0 ? 1 : 0;
				const blendMode = (flags & TFX_LAYER_FLAGS.BLEND_MASK) >>> 2;
				const pipeline = pipelines.ribbonBlended[lit][blendMode];
				if (pipeline !== boundPipeline) {
					pass.setPipeline(pipeline);
					boundPipeline = pipeline;
				}
				const offset = (this.liveRibbons.firstGlobalsBlock + i) * UNIFORM_BLOCK_SIZE;
				pass.setBindGroup(0, bindGroup, [offset]);
				pass.drawIndexed(bucket.indexCount, 1, bucket.indexOffset, 0, 0);
			}
		}

		return block;
	}

	renderSoftPasses(encoder: GPUCommandEncoder, target: TimelineFXSoftPassTarget, uniforms: TimelineFXUniforms): void {
		if (!this.canUseSoftParticles(target)) {
			return;
		}
		const doFull = this.hasFullSoftWork;
		const doQuarter = this.hasQuarterSoftWork;
		if (!doFull && !doQuarter) {
			return;
		}

		const depthView = target.depthSampleView!;
		const sampleCount = target.sampleCount ?? 1;
		const depthCompare = target.depthCompare ?? "less-equal";

		if (!this.frameViewUniformsReady) {
			this.ensureUniformBlocks(this.countRenderBlocks());
			this.writeViewUniforms(uniforms, depthCompare);
			this.renderDrawBlock = 1;
			this.writeUniformBlocks(0, 1);
			this.frameViewUniformsReady = true;
		}

		const startBlock = this.renderDrawBlock;
		let block = startBlock;
		const fullPipelines = this.getOrCreateSoftPipelineSet(target.colorFormat, sampleCount);

		//1. Full-resolution soft particle layers (color-only pass sampling scene depth directly)
		if (doFull) {
			const fullPass = encoder.beginRenderPass({
				label: "TimelineFX Full Soft Render",
				colorAttachments: [{
					view: target.colorView,
					resolveTarget: target.resolveTarget,
					loadOp: "load",
					storeOp: "store"
				}]
			});
			block = this.drawSoftLayers(
				fullPass,
				fullPipelines,
				this.softLayerMask,
				depthView,
				this.softBillboardFullBindGroups,
				this.softRibbonFullBindGroup,
				block
			);
			fullPass.end();
		}

		//2. Quarter-resolution soft particle layers: furthest-depth downsample -> low-res soft pass -> 4-tap bilateral upsample
		if (doQuarter) {
			this.ensureQuarterTargets(target.width, target.height);
			this.ensureSoftUniformBuffers();

			const depthSign = depthCompare === "greater-equal" ? -1 : 1;
			this.softDownsampleU32[0] = target.width >>> 0;
			this.softDownsampleU32[1] = target.height >>> 0;
			this.softDownsampleU32[2] = this.quarterWidth >>> 0;
			this.softDownsampleU32[3] = this.quarterHeight >>> 0;
			this.softDownsampleF32[4] = depthSign;
			this.softDownsampleF32[5] = 0;
			this.softDownsampleF32[6] = 0;
			this.softDownsampleF32[7] = 0;
			this.queue.writeBuffer(this.softDownsampleUniformBuffer!, 0, this.softDownsampleStaging);

			this.softUpsampleU32[0] = this.quarterWidth >>> 0;
			this.softUpsampleU32[1] = this.quarterHeight >>> 0;
			this.softUpsampleF32[2] = uniforms.projection[10];
			this.softUpsampleF32[3] = uniforms.projection[14];
			this.softUpsampleF32[4] = 400.0;
			this.softUpsampleF32[5] = this.quarterWidth / Math.max(1, target.width);
			this.softUpsampleF32[6] = this.quarterHeight / Math.max(1, target.height);
			this.softUpsampleF32[7] = 0;
			this.queue.writeBuffer(this.softUpsampleUniformBuffer!, 0, this.softUpsampleStaging);

			//2a. Downsample full-res scene depth into r32float quarterDepthView (furthest depth per footprint)
			let downsampleBg = this.getCachedDepthBindGroup(this.softDownsampleBindGroup, depthView);
			if (!downsampleBg) {
				downsampleBg = this.createCachedDepthBindGroup(
					this.softDownsampleBindGroup,
					depthView,
					this.softDepthDownsampleLayout,
					[
						{ binding: 0, resource: depthView },
						{ binding: 1, resource: { buffer: this.softDownsampleUniformBuffer! } }
					]
				);
			}
			const downsamplePass = encoder.beginRenderPass({
				label: "TimelineFX Soft Depth Downsample",
				colorAttachments: [{
					view: this.quarterDepthView!,
					loadOp: "clear",
					clearValue: { r: depthSign > 0 ? 1 : 0, g: 0, b: 0, a: 1 },
					storeOp: "store"
				}]
			});
			downsamplePass.setPipeline(this.softDepthDownsamplePipeline);
			downsamplePass.setBindGroup(0, downsampleBg);
			downsamplePass.draw(3, 1, 0, 0);
			downsamplePass.end();

			//2b. Render quarter-soft layers into rgba16float quarterColorView against quarterDepthView
			const quarterPipelines = this.getOrCreateSoftPipelineSet("rgba16float", 1);
			const quarterPass = encoder.beginRenderPass({
				label: "TimelineFX Quarter Soft Render",
				colorAttachments: [{
					view: this.quarterColorView!,
					loadOp: "clear",
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					storeOp: "store"
				}]
			});
			block = this.drawSoftLayers(
				quarterPass,
				quarterPipelines,
				this.quarterSoftLayerMask,
				this.quarterDepthView!,
				this.softBillboardQuarterBindGroups,
				this.softRibbonQuarterBindGroup,
				block
			);
			quarterPass.end();

			//2c. Depth-aware 4-tap bilateral upsample back onto full-res scene color
			let upsampleBg = this.getCachedDepthBindGroup(this.softUpsampleBindGroup, depthView);
			if (!upsampleBg) {
				upsampleBg = this.createCachedDepthBindGroup(
					this.softUpsampleBindGroup,
					depthView,
					this.softUpsampleLayout,
					[
						{ binding: 0, resource: this.quarterColorView! },
						{ binding: 1, resource: this.quarterDepthView! },
						{ binding: 2, resource: depthView },
						{ binding: 3, resource: { buffer: this.softUpsampleUniformBuffer! } }
					]
				);
			}
			const upsamplePass = encoder.beginRenderPass({
				label: "TimelineFX Soft Bilateral Upsample",
				colorAttachments: [{
					view: target.colorView,
					resolveTarget: target.resolveTarget,
					loadOp: "load",
					storeOp: "store"
				}]
			});
			upsamplePass.setPipeline(fullPipelines.upsample);
			upsamplePass.setBindGroup(0, upsampleBg);
			upsamplePass.draw(3, 1, 0, 0);
			upsamplePass.end();
		}

		this.renderDrawBlock = block;
		this.writeUniformBlocks(startBlock, block);
	}

	private releaseRibbonSet(set: RibbonSet): void {
		this.releaseBuffer(set.segments);
		this.releaseBuffer(set.instances);
		this.releaseBuffer(set.emitters);
		this.releaseBuffer(set.vertices);
		this.releaseBuffer(set.indices);
		this.releaseBuffer(set.graphLookups);
		set.computeBindGroup.bindGroup = null;
		set.renderBindGroup.bindGroup = null;
		set.buckets.length = 0;
		set.bucketCount = 0;
		set.active = false;
	}

	resetStageState(): void {
		this.instanceCount = 0;
		this.keyRangeCount = 0;
		this.particleDispatchCount = 0;
		this.releaseBuffer(this.particlePool);
		this.releaseBuffer(this.particleUpload);
		this.releaseBuffer(this.collisionDepthBuffer);
		if (this.collisionUniformBuffer) {
			this.collisionUniformBuffer.destroy();
			this.collisionUniformBuffer = null;
		}
		if (this.collisionCopyUniformBuffer) {
			this.collisionCopyUniformBuffer.destroy();
			this.collisionCopyUniformBuffer = null;
		}
		this.copyCollisionBindGroup.bindGroup = null;
		this.copyCollisionBindGroup.depthView = null;
		this.particleCollisionBindGroups[0].bindGroup = null;
		this.particleCollisionBindGroups[1].bindGroup = null;
		this.bumpGeneration();
		this.liveRibbons.active = false;
		this.liveRibbons.bucketCount = 0;
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.releaseBuffer(this.instanceBuffers[0]);
		this.releaseBuffer(this.instanceBuffers[1]);
		this.releaseBuffer(this.uniforms);
		this.releaseBuffer(this.imageData);
		this.releaseBuffer(this.emitterProperties);
		this.releaseBuffer(this.graphLookups);
		this.releaseBuffer(this.particlePool);
		this.releaseBuffer(this.particleUpload);
		this.releaseBuffer(this.collisionDepthBuffer);
		if (this.collisionUniformBuffer) {
			this.collisionUniformBuffer.destroy();
			this.collisionUniformBuffer = null;
		}
		if (this.collisionCopyUniformBuffer) {
			this.collisionCopyUniformBuffer.destroy();
			this.collisionCopyUniformBuffer = null;
		}
		this.releaseBuffer(this.bakedImageData);
		this.releaseBuffer(this.bakedEmitterProperties);
		this.releaseBuffer(this.bakedSprites);
		this.releaseBuffer(this.animationOffsets);
		this.releaseBuffer(this.animationInstances);
		this.releaseBuffer(this.playbackInstances);
		this.releaseBuffer(this.bakedRibbonData);
		this.releaseBuffer(this.bakedRibbonProperties);
		this.releaseBuffer(this.animationRibbonOffsets);
		this.releaseRibbonSet(this.liveRibbons);
		this.releaseRibbonSet(this.bakedRibbons);
		if (this.colorRamps) {
			this.colorRamps.destroy();
			this.colorRamps = null;
			this.colorRampsView = null;
		}
		if (this.bakedColorRamps) {
			this.bakedColorRamps.destroy();
			this.bakedColorRamps = null;
			this.bakedColorRampsView = null;
		}
		if (this.quarterColorTexture) {
			this.quarterColorTexture.destroy();
			this.quarterColorTexture = null;
			this.quarterColorView = null;
		}
		if (this.quarterDepthTexture) {
			this.quarterDepthTexture.destroy();
			this.quarterDepthTexture = null;
			this.quarterDepthView = null;
		}
		if (this.softDownsampleUniformBuffer) {
			this.softDownsampleUniformBuffer.destroy();
			this.softDownsampleUniformBuffer = null;
		}
		if (this.softUpsampleUniformBuffer) {
			this.softUpsampleUniformBuffer.destroy();
			this.softUpsampleUniformBuffer = null;
		}
		if (this.ownsAtlas) {
			this.atlas.dispose();
		}
		if (this.ownsPipelines) {
			this.pipelineSets.clear();
			this.softPipelineSets.clear();
			this.shaderModules.clear();
		}
	}
}
