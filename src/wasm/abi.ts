//Fixed byte layouts matching wasm/tfx_web_bridge.h and TimelineFXLib/timelinefx.h

export const TFX_ABI = {
	VERSION: 1,
	MAX_LAYERS: 64,
	INSTANCE_SIZE: 48,
	RIBBON_SIZE: 48,
	RIBBON_VERTEX_SIZE: 32,
	GPU_PARTICLE_PUSH_SIZE: 64,
	RIBBON_BUCKET_GLOBALS_SIZE: 112,
	RIBBON_GLOBALS_LERP_OFFSET: 88,
	SPRITE_DATA_PUSH_SIZE: 48,
	RIBBON_DATA_PUSH_SIZE: 32,
	VIEW_LIGHT_OFFSET: 160,
	VIEW_UNIFORMS_SIZE: 224,
	DRAW_CONSTANTS_SIZE: 16,
	UNIFORM_BLOCK_SIZE: 256,

	SIZEOF_ATLAS_UPLOAD: 20,
	SIZEOF_COLOR_RAMP_LAYER: 24,
	SIZEOF_KEY_RANGE: 20,
	SIZEOF_RIBBON_BUCKET: 136,
	SIZEOF_FRAME_SNAPSHOT: 168,
	SIZEOF_BAKED_STATIC: 88,
	SIZEOF_BAKED_SNAPSHOT: 64,
	SIZEOF_DIAGNOSTICS: 48,
	SIZEOF_GLOBAL_FORCE_PARAMS: 104,
	SIZEOF_TRAIL_STYLE_PARAMS: 324,
	SIZEOF_ABI_LAYOUT: 48,
	TRAIL_MAX_COLOR_STOPS: 8
} as const;

export const TFX_LAYER_FLAGS = {
	NONE: 0,
	WRITES_DEPTH: 1 << 0,
	LIT: 1 << 1,
	BLEND_MULTIPLY: 1 << 2,
	BLEND_SUBTRACT: 2 << 2,
	BLEND_ABSORB: 3 << 2,
	BLEND_MASK: 3 << 2
} as const;

export const TFX_RIBBON_DISPATCH_FLAGS = {
	NONE: 0,
	TRAIL: 1 << 0
} as const;

export const TFX_SPAWN_LOCATION_FLAGS = {
	NONE: 0,
	TRANSIENT: 1 << 0,
	NO_AUTO_REMOVE: 1 << 1,
	EXPIRE_EFFECT: 1 << 2
} as const;

export const TFX_EFFECT_FACE = {
	UP: 0,
	DOWN: 1,
	RIGHT: 2,
	LEFT: 3,
	FORWARD: 4,
	BACK: 5
} as const;

export const TFX_GLOBAL_FORCE_TYPE = {
	WIND: 0,
	ATTRACT: 1,
	VORTEX: 2,
	SHOCKWAVE: 3
} as const;

export const TFX_TRAIL_ANGLE_TYPE = {
	FACE_CAMERA: 0,
	HALF_PIPE: 1,
	BLADE: 2
} as const;

export const TFX_TRAIL_UV_TYPE = {
	STRETCH: 0,
	TILE_BY_TIME: 1
} as const;

export interface TimelineFXWasmModule {
	HEAPU8: Uint8Array;
	HEAPU32: Uint32Array;
	HEAPF32: Float32Array;
	UTF8ToString(ptr: number, maxBytes?: number): string;
	stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
	lengthBytesUTF8(str: string): number;

	_tfx_web_GetABILayoutPointer(): number;
	_tfx_web_Init(memoryPoolBytes: number): number;
	_tfx_web_Shutdown(): void;
	_tfx_web_Alloc(bytes: number): number;
	_tfx_web_Free(ptr: number): void;
	_tfx_web_GetLogPointer(): number;
	_tfx_web_GetLogLength(): number;
	_tfx_web_ClearLogs(): void;
	_tfx_web_GetMemoryInUseBytes(): number;
	_tfx_web_SetGPUSizingUpdateRate(updatesPerSecond: number): void;

	_tfx_web_LoadLibraryFromMemory(dataPtr: number, size: number, atlasLayerSize: number, outAtlasPtr: number): number;
	_tfx_web_FreeLibraryAtlasPixels(libraryId: number): void;
	_tfx_web_FreeLibrary(libraryId: number): void;
	_tfx_web_GetLibraryEffectPaths(libraryId: number, bufferPtr: number, bufferSize: number): number;
	_tfx_web_GetLibraryTrailPaths(libraryId: number, bufferPtr: number, bufferSize: number): number;
	_tfx_web_DescribeLibrary(libraryId: number, bufferPtr: number, bufferSize: number): number;
	_tfx_web_GetEffectApproximateBounds(libraryId: number, pathPtr: number, outMinMaxPtr: number): number;
	_tfx_web_GetLayerCount(libraryId: number): number;
	_tfx_web_GetLayerFlags(libraryId: number, layer: number): number;
	_tfx_web_GetLayerName(libraryId: number, layer: number): number;

	_tfx_web_CreateStage(maxParticles: number, gpuParticleCapacity: number, maxEffects: number, maxRibbonSegments: number, autoOrderEffects: number): number;
	_tfx_web_FreeStage(stageId: number): void;
	_tfx_web_SetStageCamera(stageId: number, fx: number, fy: number, fz: number, px: number, py: number, pz: number): void;
	_tfx_web_SetStageLODDistanceScale(stageId: number, scale: number): void;
	_tfx_web_UpdateStage(stageId: number, elapsedMs: number): void;
	_tfx_web_UpdateStageSubSteps(stageId: number, stepLengthMs: number, stepCount: number): void;
	_tfx_web_GetStageInterpolation(stageId: number, alpha: number, tickLength: number): number;
	_tfx_web_ClearStage(stageId: number, freeParticleBanks: number): void;
	_tfx_web_SoftExpireAll(stageId: number): void;
	_tfx_web_GetRibbonCount(stageId: number): number;
	_tfx_web_SetStageGlobalForcesEnabled(stageId: number, enabled: number): void;
	_tfx_web_GetStageGlobalForcesEnabled(stageId: number): number;
	_tfx_web_GetStageDiagnosticsPointer(stageId: number): number;
	_tfx_web_DescribeStage(stageId: number, bufferPtr: number, bufferSize: number): number;

	_tfx_web_CreateTemplate(libraryId: number, effectPathPtr: number): number;
	_tfx_web_FreeTemplate(templateId: number): void;
	_tfx_web_SetTemplateWarmupTime(templateId: number, milliseconds: number): void;
	_tfx_web_SetTemplateGPUCapacityForLocations(templateId: number, locationCount: number): number;
	_tfx_web_GetTemplateGPUPoolSlots(templateId: number): number;
	_tfx_web_EffectTemplateSpawnsAtUserLocations(templateId: number): number;
	_tfx_web_GetEffectLifetime(templateId: number): number;
	_tfx_web_GetBookmarkIndex(templateId: number, namePtr: number): number;

	_tfx_web_AddEffect(stageId: number, templateId: number): number;
	_tfx_web_SetEffectPosition(stageId: number, effectId: number, x: number, y: number, z: number): void;
	_tfx_web_TeleportEffect(stageId: number, effectId: number, x: number, y: number, z: number): void;
	_tfx_web_SetEffectRotation(stageId: number, effectId: number, x: number, y: number, z: number, w: number): void;
	_tfx_web_SetEffectDirection(stageId: number, effectId: number, dx: number, dy: number, dz: number, face: number): void;
	_tfx_web_PointEffectAt(stageId: number, effectId: number, x: number, y: number, z: number, face: number): void;
	_tfx_web_SetEffectEndpoints(stageId: number, effectId: number, sx: number, sy: number, sz: number, ex: number, ey: number, ez: number): void;
	_tfx_web_TeleportEffectEndpoints(stageId: number, effectId: number, sx: number, sy: number, sz: number, ex: number, ey: number, ez: number): void;
	_tfx_web_ClearEffectEndpoints(stageId: number, effectId: number): void;
	_tfx_web_SetEffectAmountMultiplier(stageId: number, effectId: number, amount: number): void;
	_tfx_web_SetEffectGPUKey(stageId: number, effectId: number, key: number): void;
	_tfx_web_SetEffectOverallScale(stageId: number, effectId: number, scale: number): void;
	_tfx_web_SetEffectHue(stageId: number, effectId: number, degrees: number): void;
	_tfx_web_SetEffectSortKey(stageId: number, effectId: number, sortKey: number): void;
	_tfx_web_SetEffectEnableGlobalForces(stageId: number, effectId: number, enabled: number): void;
	_tfx_web_SoftExpireEffect(stageId: number, effectId: number): void;
	_tfx_web_HardExpireEffect(stageId: number, effectId: number): void;
	_tfx_web_IsEffectActive(stageId: number, effectId: number): number;
	_tfx_web_IsEffectExpired(stageId: number, effectId: number): number;
	_tfx_web_IsBookmarkCrossed(stageId: number, effectId: number, bookmarkIndex: number): number;

	_tfx_web_AddSpawnLocation(stageId: number, effectId: number, x: number, y: number, z: number, flags: number): bigint;
	_tfx_web_AddSpawnLocationEndpoints(stageId: number, effectId: number, sx: number, sy: number, sz: number, ex: number, ey: number, ez: number, flags: number): bigint;
	_tfx_web_SetSpawnLocationEndpoints(stageId: number, locationId: bigint, sx: number, sy: number, sz: number, ex: number, ey: number, ez: number): void;
	_tfx_web_TeleportSpawnLocationEndpoints(stageId: number, locationId: bigint, sx: number, sy: number, sz: number, ex: number, ey: number, ez: number): void;
	_tfx_web_UpdateSpawnLocation(stageId: number, locationId: bigint, x: number, y: number, z: number): void;
	_tfx_web_TeleportSpawnLocation(stageId: number, locationId: bigint, x: number, y: number, z: number): void;
	_tfx_web_SetSpawnLocationRotation(stageId: number, locationId: bigint, x: number, y: number, z: number, w: number): void;
	_tfx_web_SetSpawnLocationDirection(stageId: number, locationId: bigint, dx: number, dy: number, dz: number, face: number): void;
	_tfx_web_SetSpawnLocationMultipliers(stageId: number, locationId: bigint, life: number, width: number, height: number, velocity: number, spin: number, intensity: number): void;
	_tfx_web_PauseSpawnLocation(stageId: number, locationId: bigint): void;
	_tfx_web_ResumeSpawnLocation(stageId: number, locationId: bigint): void;
	_tfx_web_SoftExpireSpawnLocation(stageId: number, locationId: bigint, milliseconds: number): void;
	_tfx_web_RemoveSpawnLocation(stageId: number, locationId: bigint): void;
	_tfx_web_IsSpawnLocationValid(stageId: number, locationId: bigint): number;
	_tfx_web_IsSpawnLocationSpawning(stageId: number, locationId: bigint): number;

	_tfx_web_AddGlobalForce(stageId: number, paramsPtr: number): number;
	_tfx_web_UpdateGlobalForce(stageId: number, forceId: number, paramsPtr: number): void;
	_tfx_web_TriggerGlobalForce(stageId: number, forceId: number): void;
	_tfx_web_RemoveGlobalForce(stageId: number, forceId: number): void;

	_tfx_web_CreateTrailStyle(paramsPtr: number, sourceRibbonPathPtr: number, atlasLayerSize: number, outAtlasPtr: number): number;
	_tfx_web_FreeStandaloneTrailAtlasPixels(): void;
	_tfx_web_CreateTrailStyleFromLibrary(libraryId: number, pathPtr: number): number;
	_tfx_web_SetTrailStyleSortKey(styleId: number, sortKey: number): void;
	_tfx_web_FreeTrailStyle(styleId: number): void;
	_tfx_web_CreateTrail(stageId: number, styleId: number, x: number, y: number, z: number): number;
	_tfx_web_CreateBladeTrail(stageId: number, styleId: number, hx: number, hy: number, hz: number, tx: number, ty: number, tz: number): number;
	_tfx_web_UpdateTrail(stageId: number, trailId: number, x: number, y: number, z: number): void;
	_tfx_web_UpdateBladeTrail(stageId: number, trailId: number, hx: number, hy: number, hz: number, tx: number, ty: number, tz: number): void;
	_tfx_web_BreakTrail(stageId: number, trailId: number, x: number, y: number, z: number): void;
	_tfx_web_BreakBladeTrail(stageId: number, trailId: number, hx: number, hy: number, hz: number, tx: number, ty: number, tz: number): void;
	_tfx_web_DetachTrail(stageId: number, trailId: number): void;
	_tfx_web_FreeTrail(stageId: number, trailId: number): void;
	_tfx_web_SetTrailHue(stageId: number, trailId: number, hueDegrees: number): void;
	_tfx_web_SetTrailWidth(stageId: number, trailId: number, width: number): void;
	_tfx_web_SetTrailIntensity(stageId: number, trailId: number, intensity: number): void;
	_tfx_web_ClearTrails(stageId: number): void;

	_tfx_web_GetColorRampLayerInfoPointer(layer: number): number;
	_tfx_web_GatherStageFrame(stageId: number, layerLibraryId: number, stageUpdated: number, fetchGpuParticles: number): number;

	_tfx_web_LoadBakedDataFromMemory(dataPtr: number, size: number, maxInstances: number, atlasLayerSize: number, outAtlasPtr: number): number;
	_tfx_web_FreeBakedAtlasPixels(bakedId: number): void;
	_tfx_web_GetBakedStaticInfoPointer(bakedId: number): number;
	_tfx_web_GetBakedColorRampDataPointer(bakedId: number, index: number): number;
	_tfx_web_GetAnimationCount(bakedId: number): number;
	_tfx_web_GetAnimationNamePointer(bakedId: number, index: number): number;
	_tfx_web_AddAnimationInstance(bakedId: number, namePtr: number, startFrame: number): number;
	_tfx_web_SetAnimationPosition(bakedId: number, animationId: number, x: number, y: number, z: number): void;
	_tfx_web_SetAnimationScale(bakedId: number, animationId: number, scale: number): void;
	_tfx_web_SoftExpireAnimation(bakedId: number, animationId: number): void;
	_tfx_web_SkipAnimationWarmup(bakedId: number, animationId: number): void;
	_tfx_web_RemoveAnimationInstance(bakedId: number, animationId: number): void;
	_tfx_web_IsAnimationActive(bakedId: number, animationId: number): number;
	_tfx_web_UpdateAnimationManager(bakedId: number, elapsedMs: number): void;
	_tfx_web_GatherBakedFrame(bakedId: number): number;
	_tfx_web_FreeBakedManager(bakedId: number): void;
}

//Always read HEAPU8 / HEAPU32 / HEAPF32 fresh through these helpers so -sALLOW_MEMORY_GROWTH=1 never leaves a detached view
export function getHeapU8(mod: TimelineFXWasmModule): Uint8Array {
	return mod.HEAPU8;
}

export function getHeapU32(mod: TimelineFXWasmModule): Uint32Array {
	return mod.HEAPU32;
}

export function getHeapF32(mod: TimelineFXWasmModule): Float32Array {
	return mod.HEAPF32;
}

export function withCString<T>(mod: TimelineFXWasmModule, value: string, fn: (ptr: number) => T): T {
	const byteLength = mod.lengthBytesUTF8(value) + 1;
	const ptr = mod._tfx_web_Alloc(byteLength);
	try {
		mod.stringToUTF8(value, ptr, byteLength);
		return fn(ptr);
	} finally {
		mod._tfx_web_Free(ptr);
	}
}

export function readCStringBuffer(mod: TimelineFXWasmModule, queryFn: (ptr: number, size: number) => number): string {
	const needed = queryFn(0, 0);
	if (needed <= 1) {
		return "";
	}
	const ptr = mod._tfx_web_Alloc(needed);
	try {
		queryFn(ptr, needed);
		return mod.UTF8ToString(ptr);
	} finally {
		mod._tfx_web_Free(ptr);
	}
}

export function verifyABILayout(mod: TimelineFXWasmModule): void {
	const ptr = mod._tfx_web_GetABILayoutPointer();
	const u32 = getHeapU32(mod);
	const base = ptr >>> 2;
	const checks: Array<[string, number, number]> = [
		["abi_version", u32[base + 0], TFX_ABI.VERSION],
		["sizeof_atlas_upload", u32[base + 1], TFX_ABI.SIZEOF_ATLAS_UPLOAD],
		["sizeof_color_ramp_layer", u32[base + 2], TFX_ABI.SIZEOF_COLOR_RAMP_LAYER],
		["sizeof_key_range", u32[base + 3], TFX_ABI.SIZEOF_KEY_RANGE],
		["sizeof_ribbon_bucket", u32[base + 4], TFX_ABI.SIZEOF_RIBBON_BUCKET],
		["sizeof_frame_snapshot", u32[base + 5], TFX_ABI.SIZEOF_FRAME_SNAPSHOT],
		["sizeof_baked_static", u32[base + 6], TFX_ABI.SIZEOF_BAKED_STATIC],
		["sizeof_baked_snapshot", u32[base + 7], TFX_ABI.SIZEOF_BAKED_SNAPSHOT],
		["sizeof_diagnostics", u32[base + 8], TFX_ABI.SIZEOF_DIAGNOSTICS],
		["sizeof_global_force_params", u32[base + 9], TFX_ABI.SIZEOF_GLOBAL_FORCE_PARAMS],
		["sizeof_trail_style_params", u32[base + 10], TFX_ABI.SIZEOF_TRAIL_STYLE_PARAMS],
		["offsetof_ribbon_lerp", u32[base + 11], TFX_ABI.RIBBON_GLOBALS_LERP_OFFSET]
	];
	for (const [name, actual, expected] of checks) {
		if (actual !== expected) {
			throw new Error(`TimelineFX WASM ABI mismatch on ${name}: expected ${expected}, got ${actual}`);
		}
	}
}

export interface AtlasUploadInfo {
	pixelsPtr: number;
	layerSize: number;
	firstLayer: number;
	layerCount: number;
	handleId: number;
}

export function readAtlasUploadInfo(mod: TimelineFXWasmModule, ptr: number): AtlasUploadInfo {
	const u32 = getHeapU32(mod);
	const b = ptr >>> 2;
	return {
		pixelsPtr: u32[b + 0],
		layerSize: u32[b + 1],
		firstLayer: u32[b + 2],
		layerCount: u32[b + 3],
		handleId: u32[b + 4]
	};
}

export interface ColorRampLayerInfo {
	dataPtr: number;
	width: number;
	height: number;
	bytesPerPixel: number;
	version: number;
	valid: boolean;
}

export function readColorRampLayerInfo(mod: TimelineFXWasmModule, layer: number): ColorRampLayerInfo {
	const ptr = mod._tfx_web_GetColorRampLayerInfoPointer(layer);
	const u32 = getHeapU32(mod);
	const b = ptr >>> 2;
	return {
		dataPtr: u32[b + 0],
		width: u32[b + 1],
		height: u32[b + 2],
		bytesPerPixel: u32[b + 3],
		version: u32[b + 4],
		valid: u32[b + 5] !== 0
	};
}

export interface StageFrameSnapshot {
	stageUpdated: boolean;
	libraryLayerCount: number;
	layerFlagsPtr: number;
	instancesPtr: number;
	instanceCount: number;
	neededInstanceCapacity: number;
	keyRangesPtr: number;
	keyRangeCount: number;
	layerKeyOffsetPtr: number;
	layerKeyCountPtr: number;
	propertiesPtr: number;
	propertiesBytes: number;
	propertiesVersion: number;
	shapesPtr: number;
	shapesBytes: number;
	shapesVersion: number;
	graphLookupsPtr: number;
	graphLookupsBytes: number;
	graphLookupsVersion: number;
	colorRampsVersion: number;
	colorRampLayerCount: number;
	hasGpuParticles: boolean;
	gpuPoolBytes: number;
	gpuUploadPtr: number;
	gpuUploadBytes: number;
	gpuPushConstantsPtr: number;
	gpuDispatchSlotCountsPtr: number;
	gpuDispatchKeysPtr: number;
	gpuDispatchCount: number;
	hasRibbons: boolean;
	ribbonSegmentsPtr: number;
	ribbonSegmentsBytes: number;
	ribbonInstancesPtr: number;
	ribbonInstancesBytes: number;
	ribbonEmittersPtr: number;
	ribbonEmittersBytes: number;
	ribbonVertexBytes: number;
	ribbonIndexBytes: number;
	ribbonBucketsPtr: number;
	ribbonBucketCount: number;
}

export function readStageFrameSnapshot(mod: TimelineFXWasmModule, ptr: number, out: StageFrameSnapshot): StageFrameSnapshot {
	const u32 = getHeapU32(mod);
	const b = ptr >>> 2;
	out.stageUpdated = u32[b + 0] !== 0;
	out.libraryLayerCount = u32[b + 1];
	out.layerFlagsPtr = u32[b + 2];
	out.instancesPtr = u32[b + 3];
	out.instanceCount = u32[b + 4];
	out.neededInstanceCapacity = u32[b + 5];
	out.keyRangesPtr = u32[b + 6];
	out.keyRangeCount = u32[b + 7];
	out.layerKeyOffsetPtr = u32[b + 8];
	out.layerKeyCountPtr = u32[b + 9];
	out.propertiesPtr = u32[b + 10];
	out.propertiesBytes = u32[b + 11];
	out.propertiesVersion = u32[b + 12];
	out.shapesPtr = u32[b + 13];
	out.shapesBytes = u32[b + 14];
	out.shapesVersion = u32[b + 15];
	out.graphLookupsPtr = u32[b + 16];
	out.graphLookupsBytes = u32[b + 17];
	out.graphLookupsVersion = u32[b + 18];
	out.colorRampsVersion = u32[b + 19];
	out.colorRampLayerCount = u32[b + 20];
	out.hasGpuParticles = u32[b + 21] !== 0;
	out.gpuPoolBytes = u32[b + 22];
	out.gpuUploadPtr = u32[b + 23];
	out.gpuUploadBytes = u32[b + 24];
	out.gpuPushConstantsPtr = u32[b + 25];
	out.gpuDispatchSlotCountsPtr = u32[b + 26];
	out.gpuDispatchCount = u32[b + 27];
	out.hasRibbons = u32[b + 28] !== 0;
	out.ribbonSegmentsPtr = u32[b + 29];
	out.ribbonSegmentsBytes = u32[b + 30];
	out.ribbonInstancesPtr = u32[b + 31];
	out.ribbonInstancesBytes = u32[b + 32];
	out.ribbonEmittersPtr = u32[b + 33];
	out.ribbonEmittersBytes = u32[b + 34];
	out.ribbonVertexBytes = u32[b + 35];
	out.ribbonIndexBytes = u32[b + 36];
	out.ribbonBucketsPtr = u32[b + 37];
	out.ribbonBucketCount = u32[b + 38];
	out.gpuDispatchKeysPtr = u32[b + 39];
	return out;
}

export function createEmptyStageFrameSnapshot(): StageFrameSnapshot {
	return {
		stageUpdated: false,
		libraryLayerCount: 0,
		layerFlagsPtr: 0,
		instancesPtr: 0,
		instanceCount: 0,
		neededInstanceCapacity: 0,
		keyRangesPtr: 0,
		keyRangeCount: 0,
		layerKeyOffsetPtr: 0,
		layerKeyCountPtr: 0,
		propertiesPtr: 0,
		propertiesBytes: 0,
		propertiesVersion: 0,
		shapesPtr: 0,
		shapesBytes: 0,
		shapesVersion: 0,
		graphLookupsPtr: 0,
		graphLookupsBytes: 0,
		graphLookupsVersion: 0,
		colorRampsVersion: 0,
		colorRampLayerCount: 0,
		hasGpuParticles: false,
		gpuPoolBytes: 0,
		gpuUploadPtr: 0,
		gpuUploadBytes: 0,
		gpuPushConstantsPtr: 0,
		gpuDispatchSlotCountsPtr: 0,
		gpuDispatchKeysPtr: 0,
		gpuDispatchCount: 0,
		hasRibbons: false,
		ribbonSegmentsPtr: 0,
		ribbonSegmentsBytes: 0,
		ribbonInstancesPtr: 0,
		ribbonInstancesBytes: 0,
		ribbonEmittersPtr: 0,
		ribbonEmittersBytes: 0,
		ribbonVertexBytes: 0,
		ribbonIndexBytes: 0,
		ribbonBucketsPtr: 0,
		ribbonBucketCount: 0
	};
}

export interface BakedStaticInfo {
	rampCount: number;
	rampWidth: number;
	rampHeight: number;
	rampBytesPerPixel: number;
	imageDataPtr: number;
	imageDataBytes: number;
	emitterPropertiesPtr: number;
	emitterPropertiesBytes: number;
	spritesPtr: number;
	spritesBytes: number;
	hasRibbons: boolean;
	ribbonGraphLookupsPtr: number;
	ribbonGraphLookupsBytes: number;
	ribbonDataPtr: number;
	ribbonDataBytes: number;
	ribbonPropertiesPtr: number;
	ribbonPropertiesBytes: number;
	ribbonSegmentsPtr: number;
	ribbonSegmentsBytes: number;
	ribbonEmittersPtr: number;
	ribbonEmittersBytes: number;
}

export function readBakedStaticInfo(mod: TimelineFXWasmModule, bakedId: number): BakedStaticInfo {
	const ptr = mod._tfx_web_GetBakedStaticInfoPointer(bakedId);
	const u32 = getHeapU32(mod);
	const b = ptr >>> 2;
	return {
		rampCount: u32[b + 0],
		rampWidth: u32[b + 1],
		rampHeight: u32[b + 2],
		rampBytesPerPixel: u32[b + 3],
		imageDataPtr: u32[b + 4],
		imageDataBytes: u32[b + 5],
		emitterPropertiesPtr: u32[b + 6],
		emitterPropertiesBytes: u32[b + 7],
		spritesPtr: u32[b + 8],
		spritesBytes: u32[b + 9],
		hasRibbons: u32[b + 10] !== 0,
		ribbonGraphLookupsPtr: u32[b + 11],
		ribbonGraphLookupsBytes: u32[b + 12],
		ribbonDataPtr: u32[b + 13],
		ribbonDataBytes: u32[b + 14],
		ribbonPropertiesPtr: u32[b + 15],
		ribbonPropertiesBytes: u32[b + 16],
		ribbonSegmentsPtr: u32[b + 17],
		ribbonSegmentsBytes: u32[b + 18],
		ribbonEmittersPtr: u32[b + 19],
		ribbonEmittersBytes: u32[b + 20]
	};
}

export interface BakedFrameSnapshot {
	spriteCount: number;
	animationInstanceCount: number;
	animatedShapes: boolean;
	offsetsPtr: number;
	offsetsBytes: number;
	animationInstancesPtr: number;
	animationInstancesBytes: number;
	spritePushPtr: number;
	ribbonCount: number;
	ribbonOffsetsPtr: number;
	ribbonOffsetsBytes: number;
	ribbonPushPtr: number;
	ribbonVertexBytes: number;
	ribbonIndexBytes: number;
	ribbonBucketsPtr: number;
	ribbonBucketCount: number;
}

export function createEmptyBakedFrameSnapshot(): BakedFrameSnapshot {
	return {
		spriteCount: 0,
		animationInstanceCount: 0,
		animatedShapes: false,
		offsetsPtr: 0,
		offsetsBytes: 0,
		animationInstancesPtr: 0,
		animationInstancesBytes: 0,
		spritePushPtr: 0,
		ribbonCount: 0,
		ribbonOffsetsPtr: 0,
		ribbonOffsetsBytes: 0,
		ribbonPushPtr: 0,
		ribbonVertexBytes: 0,
		ribbonIndexBytes: 0,
		ribbonBucketsPtr: 0,
		ribbonBucketCount: 0
	};
}

export function readBakedFrameSnapshot(mod: TimelineFXWasmModule, ptr: number, out: BakedFrameSnapshot): BakedFrameSnapshot {
	const u32 = getHeapU32(mod);
	const b = ptr >>> 2;
	out.spriteCount = u32[b + 0];
	out.animationInstanceCount = u32[b + 1];
	out.animatedShapes = u32[b + 2] !== 0;
	out.offsetsPtr = u32[b + 3];
	out.offsetsBytes = u32[b + 4];
	out.animationInstancesPtr = u32[b + 5];
	out.animationInstancesBytes = u32[b + 6];
	out.spritePushPtr = u32[b + 7];
	out.ribbonCount = u32[b + 8];
	out.ribbonOffsetsPtr = u32[b + 9];
	out.ribbonOffsetsBytes = u32[b + 10];
	out.ribbonPushPtr = u32[b + 11];
	out.ribbonVertexBytes = u32[b + 12];
	out.ribbonIndexBytes = u32[b + 13];
	out.ribbonBucketsPtr = u32[b + 14];
	out.ribbonBucketCount = u32[b + 15];
	return out;
}
