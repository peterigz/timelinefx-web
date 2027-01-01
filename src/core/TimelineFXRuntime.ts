import {
	getHeapF32,
	getHeapU32,
	getHeapU8,
	readAtlasUploadInfo,
	readCStringBuffer,
	TFX_ABI,
	TFX_TRAIL_ANGLE_TYPE,
	TFX_TRAIL_UV_TYPE,
	withCString,
	type TimelineFXWasmModule
} from "../wasm/abi.js";
import { loadTimelineFXWasm } from "../wasm/loadWasm.js";
import { TimelineFXBakedManager } from "./TimelineFXBaked.js";
import { TimelineFXStage, type TimelineFXTemplateHandle } from "./TimelineFXStage.js";
import { TimelineFXTrailStyle } from "./TimelineFXTrail.js";
import type {
	ApproximateBounds,
	BinarySource,
	PendingAtlasUpload,
	StageOptions,
	TimelineFXRuntimeOptions,
	TrailAngleType,
	TrailStyleOptions,
	TrailUVType
} from "./types.js";

async function resolveBinarySource(source: BinarySource): Promise<Uint8Array> {
	if (source instanceof Uint8Array) {
		return source;
	}
	if (source instanceof ArrayBuffer) {
		return new Uint8Array(source);
	}
	const response = await fetch(source);
	if (!response.ok) {
		throw new Error(`Failed to fetch TimelineFX asset (${response.status} ${response.statusText}): ${String(source)}`);
	}
	return new Uint8Array(await response.arrayBuffer());
}

function trailAngleToInt(angle: TrailAngleType = "faceCamera"): number {
	switch (angle) {
		case "faceCamera": return TFX_TRAIL_ANGLE_TYPE.FACE_CAMERA;
		case "halfPipe": return TFX_TRAIL_ANGLE_TYPE.HALF_PIPE;
		case "blade": return TFX_TRAIL_ANGLE_TYPE.BLADE;
	}
}

function trailUVToInt(uv: TrailUVType = "stretch"): number {
	switch (uv) {
		case "stretch": return TFX_TRAIL_UV_TYPE.STRETCH;
		case "tileByTime": return TFX_TRAIL_UV_TYPE.TILE_BY_TIME;
	}
}

export class TimelineFXTemplate implements TimelineFXTemplateHandle {
	readonly templateId: number;
	readonly libraryId: number;
	readonly path: string;
	private readonly mod: TimelineFXWasmModule;
	private disposed = false;

	constructor(mod: TimelineFXWasmModule, templateId: number, libraryId: number, path: string) {
		this.mod = mod;
		this.templateId = templateId;
		this.libraryId = libraryId;
		this.path = path;
	}

	setWarmupTime(milliseconds: number): this {
		this.mod._tfx_web_SetTemplateWarmupTime(this.templateId, milliseconds);
		return this;
	}

	setGPUCapacityForLocations(locationCount: number): number {
		return this.mod._tfx_web_SetTemplateGPUCapacityForLocations(this.templateId, locationCount);
	}

	getGPUPoolSlots(): number {
		return this.mod._tfx_web_GetTemplateGPUPoolSlots(this.templateId);
	}

	get spawnsAtUserLocations(): boolean {
		return this.mod._tfx_web_EffectTemplateSpawnsAtUserLocations(this.templateId) !== 0;
	}

	getLifetime(): number {
		return this.mod._tfx_web_GetEffectLifetime(this.templateId);
	}

	getBookmarkIndex(name: string): number {
		const idx = withCString(this.mod, name, (ptr) => this.mod._tfx_web_GetBookmarkIndex(this.templateId, ptr));
		return idx === 0xFFFFFFFF ? -1 : idx;
	}

	/** @internal */
	markDisposed(): void {
		this.disposed = true;
	}

	dispose(): void {
		if (!this.disposed && this.templateId !== 0) {
			this.disposed = true;
			this.mod._tfx_web_FreeTemplate(this.templateId);
		}
	}
}

export class TimelineFXLibrary {
	readonly handleId: number;
	readonly firstAtlasLayer: number;
	readonly atlasLayerCount: number;
	private readonly mod: TimelineFXWasmModule;
	private readonly onDispose: (library: TimelineFXLibrary) => void;
	private readonly templates = new Map<string, TimelineFXTemplate>();
	private disposed = false;

	constructor(
		mod: TimelineFXWasmModule,
		handleId: number,
		firstAtlasLayer: number,
		atlasLayerCount: number,
		onDispose: (library: TimelineFXLibrary) => void
	) {
		this.mod = mod;
		this.handleId = handleId;
		this.firstAtlasLayer = firstAtlasLayer;
		this.atlasLayerCount = atlasLayerCount;
		this.onDispose = onDispose;
	}

	get isDisposed(): boolean {
		return this.disposed;
	}

	getEffectPaths(): string[] {
		const text = readCStringBuffer(this.mod, (ptr, size) =>
			this.mod._tfx_web_GetLibraryEffectPaths(this.handleId, ptr, size)
		);
		return text.split("\n").filter((line) => line.length > 0);
	}

	getTrailPaths(): string[] {
		const text = readCStringBuffer(this.mod, (ptr, size) =>
			this.mod._tfx_web_GetLibraryTrailPaths(this.handleId, ptr, size)
		);
		return text.split("\n").filter((line) => line.length > 0);
	}

	describe(): string {
		return readCStringBuffer(this.mod, (ptr, size) =>
			this.mod._tfx_web_DescribeLibrary(this.handleId, ptr, size)
		);
	}

	getLayerCount(): number {
		return this.mod._tfx_web_GetLayerCount(this.handleId);
	}

	getLayerFlags(layer: number): number {
		return this.mod._tfx_web_GetLayerFlags(this.handleId, layer);
	}

	getLayerName(layer: number): string {
		const ptr = this.mod._tfx_web_GetLayerName(this.handleId, layer);
		return ptr ? this.mod.UTF8ToString(ptr) : "";
	}

	getEffectApproximateBounds(effectPath: string): ApproximateBounds | null {
		const outPtr = this.mod._tfx_web_Alloc(24);
		try {
			const ok = withCString(this.mod, effectPath, (pathPtr) =>
				this.mod._tfx_web_GetEffectApproximateBounds(this.handleId, pathPtr, outPtr)
			);
			if (!ok) {
				return null;
			}
			const f32 = getHeapF32(this.mod);
			const b = outPtr >>> 2;
			return {
				min: [f32[b + 0], f32[b + 1], f32[b + 2]],
				max: [f32[b + 3], f32[b + 4], f32[b + 5]]
			};
		} finally {
			this.mod._tfx_web_Free(outPtr);
		}
	}

	createTemplate(effectPath: string): TimelineFXTemplate {
		const id = withCString(this.mod, effectPath, (pathPtr) =>
			this.mod._tfx_web_CreateTemplate(this.handleId, pathPtr)
		);
		if (id === 0) {
			throw new Error(`TimelineFX effect "${effectPath}" not found in library ${this.handleId}`);
		}
		return new TimelineFXTemplate(this.mod, id, this.handleId, effectPath);
	}

	getOrCreateTemplate(effectPath: string): TimelineFXTemplate {
		let template = this.templates.get(effectPath);
		if (!template) {
			template = this.createTemplate(effectPath);
			this.templates.set(effectPath, template);
		}
		return template;
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		for (const template of this.templates.values()) {
			template.markDisposed();
		}
		this.templates.clear();
		this.mod._tfx_web_FreeLibrary(this.handleId);
		this.onDispose(this);
	}
}

export class TimelineFXRuntime {
	readonly mod: TimelineFXWasmModule;
	readonly atlasLayerSize: number;
	private readonly onLog: (message: string) => void;
	private readonly libraries = new Set<TimelineFXLibrary>();
	private readonly stages = new Set<TimelineFXStage>();
	private readonly bakedManagers = new Set<TimelineFXBakedManager>();
	private readonly pendingAtlases: PendingAtlasUpload[] = [];
	private disposed = false;

	private constructor(mod: TimelineFXWasmModule, options: TimelineFXRuntimeOptions) {
		this.mod = mod;
		this.atlasLayerSize = options.atlasLayerSize ?? 2048;
		this.onLog = options.onLog ?? ((msg) => console.log(msg));
	}

	static async create(options: TimelineFXRuntimeOptions = {}): Promise<TimelineFXRuntime> {
		const mod = await loadTimelineFXWasm({ wasmUrl: options.wasmUrl });
		const poolBytes = Math.max(4, options.memoryPoolMB ?? 32) * 1024 * 1024;
		if (!mod._tfx_web_Init(poolBytes)) {
			throw new Error("Failed to initialise TimelineFX WASM runtime");
		}
		const runtime = new TimelineFXRuntime(mod, options);
		runtime.flushLogs();
		return runtime;
	}

	get primaryLibraryId(): number {
		for (const lib of this.libraries) {
			if (!lib.isDisposed) {
				return lib.handleId;
			}
		}
		return 0;
	}

	get memoryInUseBytes(): number {
		return this.mod._tfx_web_GetMemoryInUseBytes();
	}

	flushLogs(): string[] {
		const length = this.mod._tfx_web_GetLogLength();
		if (length === 0) {
			return [];
		}
		const ptr = this.mod._tfx_web_GetLogPointer();
		const text = this.mod.UTF8ToString(ptr, length);
		this.mod._tfx_web_ClearLogs();
		const lines = text.split("\n").filter((line) => line.length > 0);
		for (const line of lines) {
			this.onLog(line);
		}
		return lines;
	}

	setGPUSizingUpdateRate(updatesPerSecond: number): void {
		this.mod._tfx_web_SetGPUSizingUpdateRate(updatesPerSecond);
	}

	async loadLibrary(source: BinarySource): Promise<TimelineFXLibrary> {
		const bytes = await resolveBinarySource(source);
		return this.loadLibraryFromBytes(bytes);
	}

	loadLibraryFromBytes(bytes: Uint8Array): TimelineFXLibrary {
		const dataPtr = this.mod._tfx_web_Alloc(bytes.byteLength);
		const outAtlasPtr = this.mod._tfx_web_Alloc(TFX_ABI.SIZEOF_ATLAS_UPLOAD);
		try {
			getHeapU8(this.mod).set(bytes, dataPtr);
			const handleId = this.mod._tfx_web_LoadLibraryFromMemory(
				dataPtr,
				bytes.byteLength,
				this.atlasLayerSize,
				outAtlasPtr
			);
			this.flushLogs();
			if (handleId === 0) {
				throw new Error("Failed to load TimelineFX library (.tfx) from memory");
			}
			const upload = readAtlasUploadInfo(this.mod, outAtlasPtr);
			if (upload.layerCount > 0 && upload.pixelsPtr !== 0) {
				this.pendingAtlases.push({
					kind: "library",
					handleId,
					pixelsPtr: upload.pixelsPtr,
					layerSize: upload.layerSize,
					firstLayer: upload.firstLayer,
					layerCount: upload.layerCount
				});
			}
			const library = new TimelineFXLibrary(
				this.mod,
				handleId,
				upload.firstLayer,
				upload.layerCount,
				(disposedLib) => {
					this.libraries.delete(disposedLib);
					this.flushLogs();
				}
			);
			this.libraries.add(library);
			return library;
		} finally {
			this.mod._tfx_web_Free(dataPtr);
			this.mod._tfx_web_Free(outAtlasPtr);
		}
	}

	async loadBakedData(source: BinarySource, maxInstances = 256): Promise<TimelineFXBakedManager> {
		const bytes = await resolveBinarySource(source);
		return this.loadBakedDataFromBytes(bytes, maxInstances);
	}

	loadBakedDataFromBytes(bytes: Uint8Array, maxInstances = 256): TimelineFXBakedManager {
		const dataPtr = this.mod._tfx_web_Alloc(bytes.byteLength);
		const outAtlasPtr = this.mod._tfx_web_Alloc(TFX_ABI.SIZEOF_ATLAS_UPLOAD);
		try {
			getHeapU8(this.mod).set(bytes, dataPtr);
			const handleId = this.mod._tfx_web_LoadBakedDataFromMemory(
				dataPtr,
				bytes.byteLength,
				maxInstances,
				this.atlasLayerSize,
				outAtlasPtr
			);
			this.flushLogs();
			if (handleId === 0) {
				throw new Error("Failed to load TimelineFX baked sprite data (.tfxsd) from memory");
			}
			const upload = readAtlasUploadInfo(this.mod, outAtlasPtr);
			if (upload.layerCount > 0 && upload.pixelsPtr !== 0) {
				this.pendingAtlases.push({
					kind: "baked",
					handleId,
					pixelsPtr: upload.pixelsPtr,
					layerSize: upload.layerSize,
					firstLayer: upload.firstLayer,
					layerCount: upload.layerCount
				});
			}
			const manager = new TimelineFXBakedManager(
				this.mod,
				handleId,
				upload.firstLayer,
				upload.layerCount,
				(disposedMgr) => {
					this.bakedManagers.delete(disposedMgr);
					this.flushLogs();
				}
			);
			this.bakedManagers.add(manager);
			return manager;
		} finally {
			this.mod._tfx_web_Free(dataPtr);
			this.mod._tfx_web_Free(outAtlasPtr);
		}
	}

	takePendingAtlasUploads(): PendingAtlasUpload[] {
		if (this.pendingAtlases.length === 0) {
			return [];
		}
		return this.pendingAtlases.splice(0, this.pendingAtlases.length);
	}

	releaseAtlasUploadPixels(upload: PendingAtlasUpload): void {
		if (upload.kind === "library") {
			this.mod._tfx_web_FreeLibraryAtlasPixels(upload.handleId);
		} else if (upload.kind === "baked") {
			this.mod._tfx_web_FreeBakedAtlasPixels(upload.handleId);
		} else {
			this.mod._tfx_web_FreeStandaloneTrailAtlasPixels();
		}
	}

	createStage(options: StageOptions = {}): TimelineFXStage {
		const gpuParticleCapacity = options.gpuParticleCapacity ?? 250000;
		const id = this.mod._tfx_web_CreateStage(
			options.maxParticles ?? 10000,
			gpuParticleCapacity,
			options.maxEffects ?? 1000,
			options.maxRibbonSegments ?? 131072,
			options.autoOrderEffects ? 1 : 0
		);
		this.flushLogs();
		if (id === 0) {
			throw new Error("Failed to create TimelineFX stage");
		}
		const stage = new TimelineFXStage(this.mod, id, { ...options, gpuParticleCapacity }, (disposedStage) => {
			this.stages.delete(disposedStage);
			this.flushLogs();
		});
		this.stages.add(stage);
		return stage;
	}

	createTrailStyle(options: TrailStyleOptions = {}): TimelineFXTrailStyle {
		const paramsPtr = this.mod._tfx_web_Alloc(TFX_ABI.SIZEOF_TRAIL_STYLE_PARAMS);
		const outAtlasPtr = this.mod._tfx_web_Alloc(TFX_ABI.SIZEOF_ATLAS_UPLOAD);
		try {
			const u32 = getHeapU32(this.mod);
			const f32 = getHeapF32(this.mod);
			const b = paramsPtr >>> 2;
			u32[b + 0] = options.library?.handleId ?? 0;
			u32[b + 1] = options.shapeIndex ?? 0;
			f32[b + 2] = options.trailTime ?? 400;
			u32[b + 3] = options.maxPoints ?? 0;
			u32[b + 4] = options.segmentCount ?? 32;
			u32[b + 5] = options.tessellation ?? 1;
			u32[b + 6] = trailAngleToInt(options.angleType);
			u32[b + 7] = trailUVToInt(options.uvType);
			u32[b + 8] = options.overlengthFollowsLive ? 1 : 0;
			f32[b + 9] = options.width ?? 1;
			f32[b + 10] = options.intensity ?? 1;
			f32[b + 11] = options.uvOffset ?? 0;
			f32[b + 12] = options.uvScale ?? 1;
			f32[b + 13] = options.uvScroll ?? 0;
			f32[b + 14] = options.minSpeed ?? 0;
			f32[b + 15] = options.fullWidthSpeed ?? 0;
			f32[b + 16] = options.minWidthScale ?? 0;
			f32[b + 17] = options.minIntensitySpeed ?? 0;
			f32[b + 18] = options.maxIntensitySpeed ?? 0;
			f32[b + 19] = options.minIntensityScale ?? 0;
			f32[b + 20] = options.stopGraceTime ?? 35;
			f32[b + 21] = options.alphaThreshold ?? 0.5;
			f32[b + 22] = options.roundness ?? 0;
			u32[b + 23] = options.layer ?? 0;
			u32[b + 24] = options.sortKey ?? 0;
			const widthProfile = options.widthProfile ?? [1, 1, 1, 1];
			f32[b + 25] = widthProfile[0]; f32[b + 26] = widthProfile[1]; f32[b + 27] = widthProfile[2]; f32[b + 28] = widthProfile[3];
			u32[b + 29] = options.widthProfileIsBezier ? 1 : 0;
			const alphaProfile = options.alphaProfile ?? [1, 0, 0, 0];
			f32[b + 30] = alphaProfile[0]; f32[b + 31] = alphaProfile[1]; f32[b + 32] = alphaProfile[2]; f32[b + 33] = alphaProfile[3];
			u32[b + 34] = options.alphaProfileIsBezier ? 1 : 0;
			const intensityProfile = options.intensityProfile ?? [1, 1, 1, 1];
			f32[b + 35] = intensityProfile[0]; f32[b + 36] = intensityProfile[1]; f32[b + 37] = intensityProfile[2]; f32[b + 38] = intensityProfile[3];
			u32[b + 39] = options.intensityProfileIsBezier ? 1 : 0;

			const stops = options.colorStops ?? [];
			const stopCount = Math.min(stops.length, TFX_ABI.TRAIL_MAX_COLOR_STOPS);
			u32[b + 40] = stopCount;
			for (let i = 0; i < stopCount; i++) {
				f32[b + 41 + i] = stops[i].position;
				const color = stops[i].color;
				f32[b + 49 + i * 4 + 0] = color[0];
				f32[b + 49 + i * 4 + 1] = color[1];
				f32[b + 49 + i * 4 + 2] = color[2];
				f32[b + 49 + i * 4 + 3] = color[3];
			}

			const styleId = options.sourceRibbonPath
				? withCString(this.mod, options.sourceRibbonPath, (pathPtr) =>
					this.mod._tfx_web_CreateTrailStyle(paramsPtr, pathPtr, this.atlasLayerSize, outAtlasPtr)
				)
				: this.mod._tfx_web_CreateTrailStyle(paramsPtr, 0, this.atlasLayerSize, outAtlasPtr);
			this.flushLogs();
			if (styleId === 0) {
				throw new Error("Failed to create TimelineFX trail style");
			}
			const upload = readAtlasUploadInfo(this.mod, outAtlasPtr);
			if (upload.layerCount > 0 && upload.pixelsPtr !== 0) {
				this.pendingAtlases.push({
					kind: "trail",
					handleId: 0,
					pixelsPtr: upload.pixelsPtr,
					layerSize: upload.layerSize,
					firstLayer: upload.firstLayer,
					layerCount: upload.layerCount
				});
			}
			return new TimelineFXTrailStyle(this.mod, styleId);
		} finally {
			this.mod._tfx_web_Free(paramsPtr);
			this.mod._tfx_web_Free(outAtlasPtr);
		}
	}

	createTrailStyleFromLibrary(library: TimelineFXLibrary, path: string): TimelineFXTrailStyle {
		const styleId = withCString(this.mod, path, (pathPtr) =>
			this.mod._tfx_web_CreateTrailStyleFromLibrary(library.handleId, pathPtr)
		);
		this.flushLogs();
		if (styleId === 0) {
			throw new Error(`TimelineFX trail "${path}" not found in library ${library.handleId}`);
		}
		return new TimelineFXTrailStyle(this.mod, styleId);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.pendingAtlases.length = 0;
		this.stages.clear();
		this.bakedManagers.clear();
		this.libraries.clear();
		this.mod._tfx_web_Shutdown();
		this.flushLogs();
	}
}
