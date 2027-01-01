import {
	createEmptyStageFrameSnapshot,
	getHeapF32,
	getHeapU32,
	readCStringBuffer,
	readStageFrameSnapshot,
	TFX_ABI,
	TFX_GLOBAL_FORCE_TYPE,
	type StageFrameSnapshot,
	type TimelineFXWasmModule
} from "../wasm/abi.js";
import { TimelineFXEffect } from "./TimelineFXEffect.js";
import { TimelineFXSpawnPool } from "./TimelineFXSpawnPool.js";
import { TimelineFXBladeTrail, TimelineFXTrail, type TimelineFXTrailStyle } from "./TimelineFXTrail.js";
import type { GlobalForceOptions, GlobalForceType, StageDiagnostics, StageOptions, Vec3Tuple } from "./types.js";

function globalForceTypeToInt(type: GlobalForceType): number {
	switch (type) {
		case "wind": return TFX_GLOBAL_FORCE_TYPE.WIND;
		case "attract": return TFX_GLOBAL_FORCE_TYPE.ATTRACT;
		case "vortex": return TFX_GLOBAL_FORCE_TYPE.VORTEX;
		case "shockwave": return TFX_GLOBAL_FORCE_TYPE.SHOCKWAVE;
	}
}

function writeGlobalForceParams(mod: TimelineFXWasmModule, ptr: number, options: GlobalForceOptions): void {
	const u32 = getHeapU32(mod);
	const f32 = getHeapF32(mod);
	const b = ptr >>> 2;
	const typeInt = globalForceTypeToInt(options.type);
	const defaultStrength = options.type === "wind" ? 1 : options.type === "attract" ? -1 : options.type === "vortex" ? 5 : 10;

	u32[b + 0] = typeInt;
	u32[b + 1] = options.enabled === false ? 0 : 1;
	const pos = options.position ?? [0, 0, 0];
	f32[b + 2] = pos[0]; f32[b + 3] = pos[1]; f32[b + 4] = pos[2];
	const dir = options.direction ?? [1, 0, 0];
	f32[b + 5] = dir[0]; f32[b + 6] = dir[1]; f32[b + 7] = dir[2];
	const axis = options.axis ?? [0, 1, 0];
	f32[b + 8] = axis[0]; f32[b + 9] = axis[1]; f32[b + 10] = axis[2];
	f32[b + 11] = options.strength ?? defaultStrength;
	f32[b + 12] = options.radius ?? 5;
	f32[b + 13] = options.radialRatio ?? 0;
	f32[b + 14] = options.axialRatio ?? 0;
	f32[b + 15] = options.fluctuation ?? 0;
	f32[b + 16] = options.fluctuationSpeed ?? 0.5;
	u32[b + 17] = options.fluctuationLobes ?? 3;
	u32[b + 18] = options.fluctuationSeed ?? 0;
	f32[b + 19] = options.speed ?? 5;
	f32[b + 20] = options.thickness ?? 1;
	const profile = options.profile ?? [1, 1, 1, 1];
	f32[b + 21] = profile[0]; f32[b + 22] = profile[1]; f32[b + 23] = profile[2]; f32[b + 24] = profile[3];
	u32[b + 25] = options.profileIsBezier ? 1 : 0;
}

export class TimelineFXGlobalForce {
	readonly stageId: number;
	readonly forceId: number;
	private readonly mod: TimelineFXWasmModule;
	private options: GlobalForceOptions;

	constructor(mod: TimelineFXWasmModule, stageId: number, forceId: number, options: GlobalForceOptions) {
		this.mod = mod;
		this.stageId = stageId;
		this.forceId = forceId;
		this.options = { ...options };
	}

	update(patch: Partial<GlobalForceOptions>): this {
		this.options = { ...this.options, ...patch };
		const ptr = this.mod._tfx_web_Alloc(TFX_ABI.SIZEOF_GLOBAL_FORCE_PARAMS);
		try {
			writeGlobalForceParams(this.mod, ptr, this.options);
			this.mod._tfx_web_UpdateGlobalForce(this.stageId, this.forceId, ptr);
		} finally {
			this.mod._tfx_web_Free(ptr);
		}
		return this;
	}

	trigger(): this {
		this.mod._tfx_web_TriggerGlobalForce(this.stageId, this.forceId);
		return this;
	}

	remove(): void {
		this.mod._tfx_web_RemoveGlobalForce(this.stageId, this.forceId);
	}
}

export interface TimelineFXTemplateHandle {
	readonly templateId: number;
}

export class TimelineFXStage {
	readonly handleId: number;
	readonly gpuParticleCapacity: number;
	readonly updateFrequency: number;
	readonly updateLengthMs: number;
	readonly maxTicksPerFrame: number;

	private readonly mod: TimelineFXWasmModule;
	private readonly onDispose: (stage: TimelineFXStage) => void;
	private readonly snapshot: StageFrameSnapshot = createEmptyStageFrameSnapshot();
	private accumulatorMs = 0;
	private lerpAlpha = 0;
	private totalMilliseconds = 0;
	private disposed = false;

	constructor(
		mod: TimelineFXWasmModule,
		handleId: number,
		options: StageOptions,
		onDispose: (stage: TimelineFXStage) => void
	) {
		this.mod = mod;
		this.handleId = handleId;
		this.gpuParticleCapacity = options.gpuParticleCapacity ?? 250000;
		this.updateFrequency = options.updateFrequency ?? 60;
		this.updateLengthMs = 1000 / this.updateFrequency;
		this.maxTicksPerFrame = options.maxTicksPerFrame ?? 8;
		this.onDispose = onDispose;
	}

	get elapsedMilliseconds(): number {
		return this.totalMilliseconds;
	}

	get interpolation(): number {
		return this.mod._tfx_web_GetStageInterpolation(this.handleId, this.lerpAlpha, this.updateLengthMs);
	}

	setCamera(position: Vec3Tuple, front: Vec3Tuple): void {
		this.mod._tfx_web_SetStageCamera(this.handleId, front[0], front[1], front[2], position[0], position[1], position[2]);
	}

	setLODDistanceScale(scale: number): void {
		this.mod._tfx_web_SetStageLODDistanceScale(this.handleId, scale);
	}

	addEffect(template: TimelineFXTemplateHandle, position?: Vec3Tuple): TimelineFXEffect {
		const id = this.mod._tfx_web_AddEffect(this.handleId, template.templateId);
		const effect = new TimelineFXEffect(this.mod, this.handleId, id);
		if (id !== 0 && position) {
			effect.setPosition(position[0], position[1], position[2]);
		}
		return effect;
	}

	createSpawnPool(template: TimelineFXTemplateHandle): TimelineFXSpawnPool {
		const id = this.mod._tfx_web_AddEffect(this.handleId, template.templateId);
		return new TimelineFXSpawnPool(this.mod, this.handleId, id);
	}

	addGlobalForce(options: GlobalForceOptions): TimelineFXGlobalForce {
		const ptr = this.mod._tfx_web_Alloc(TFX_ABI.SIZEOF_GLOBAL_FORCE_PARAMS);
		let id = 0;
		try {
			writeGlobalForceParams(this.mod, ptr, options);
			id = this.mod._tfx_web_AddGlobalForce(this.handleId, ptr);
		} finally {
			this.mod._tfx_web_Free(ptr);
		}
		return new TimelineFXGlobalForce(this.mod, this.handleId, id, options);
	}

	createTrail(style: TimelineFXTrailStyle, position: Vec3Tuple): TimelineFXTrail {
		const id = this.mod._tfx_web_CreateTrail(this.handleId, style.styleId, position[0], position[1], position[2]);
		return new TimelineFXTrail(this.mod, this.handleId, id);
	}

	createBladeTrail(style: TimelineFXTrailStyle, hilt: Vec3Tuple, tip: Vec3Tuple): TimelineFXBladeTrail {
		const id = this.mod._tfx_web_CreateBladeTrail(
			this.handleId,
			style.styleId,
			hilt[0], hilt[1], hilt[2],
			tip[0], tip[1], tip[2]
		);
		return new TimelineFXBladeTrail(this.mod, this.handleId, id);
	}

	clearTrails(): void {
		this.mod._tfx_web_ClearTrails(this.handleId);
	}

	//Advances fixed-timestep simulation and returns true if one or more simulation ticks ran this frame
	advance(elapsedMilliseconds: number, forceSync = false): boolean {
		const clamped = elapsedMilliseconds < 0 ? 0 : elapsedMilliseconds > 250 ? 250 : elapsedMilliseconds;
		this.totalMilliseconds += clamped;
		this.accumulatorMs += clamped;
		let ticks = Math.floor(this.accumulatorMs / this.updateLengthMs);
		if (ticks > this.maxTicksPerFrame) {
			ticks = this.maxTicksPerFrame;
			this.accumulatorMs = ticks * this.updateLengthMs;
		}
		this.accumulatorMs -= ticks * this.updateLengthMs;
		this.lerpAlpha = this.accumulatorMs / this.updateLengthMs;

		if (ticks === 1) {
			this.mod._tfx_web_UpdateStage(this.handleId, this.updateLengthMs);
			return true;
		}
		if (ticks > 1) {
			this.mod._tfx_web_UpdateStageSubSteps(this.handleId, this.updateLengthMs, ticks);
			return true;
		}
		if (forceSync) {
			this.mod._tfx_web_UpdateStage(this.handleId, 0);
			return true;
		}
		return false;
	}

	stepFixed(stepMs = this.updateLengthMs, subSteps = 1): void {
		this.totalMilliseconds += stepMs * subSteps;
		this.lerpAlpha = 0;
		if (subSteps <= 1) {
			this.mod._tfx_web_UpdateStage(this.handleId, stepMs);
		} else {
			this.mod._tfx_web_UpdateStageSubSteps(this.handleId, stepMs, subSteps);
		}
	}

	gatherFrame(layerLibraryId: number, stageUpdated: boolean, fetchGpuParticles = this.gpuParticleCapacity > 0): StageFrameSnapshot {
		const ptr = this.mod._tfx_web_GatherStageFrame(
			this.handleId,
			layerLibraryId,
			stageUpdated ? 1 : 0,
			fetchGpuParticles ? 1 : 0
		);
		return readStageFrameSnapshot(this.mod, ptr, this.snapshot);
	}

	clear(freeParticleBanks = false): void {
		this.mod._tfx_web_ClearStage(this.handleId, freeParticleBanks ? 1 : 0);
	}

	softExpireAll(): void {
		this.mod._tfx_web_SoftExpireAll(this.handleId);
	}

	getRibbonCount(): number {
		return this.mod._tfx_web_GetRibbonCount(this.handleId);
	}

	get globalForcesEnabled(): boolean {
		return this.mod._tfx_web_GetStageGlobalForcesEnabled(this.handleId) !== 0;
	}

	setGlobalForcesEnabled(enabled: boolean): this {
		this.mod._tfx_web_SetStageGlobalForcesEnabled(this.handleId, enabled ? 1 : 0);
		return this;
	}

	getDiagnostics(): StageDiagnostics {
		const ptr = this.mod._tfx_web_GetStageDiagnosticsPointer(this.handleId);
		const u32 = getHeapU32(this.mod);
		const b = ptr >>> 2;
		const low = BigInt(u32[b + 10]);
		const high = BigInt(u32[b + 11]);
		return {
			effectCount: u32[b + 0],
			emitterCount: u32[b + 1],
			cpuParticles: u32[b + 2],
			globalForceCount: u32[b + 3],
			gpu: {
				capacity: u32[b + 4],
				allocated: u32[b + 5],
				slotsInUse: u32[b + 6],
				estimatedLive: u32[b + 7],
				ringCount: u32[b + 8],
				blockedEmitters: u32[b + 9],
				droppedSpawns: (high << 32n) | low
			}
		};
	}

	describe(): string {
		return readCStringBuffer(this.mod, (ptr, size) => this.mod._tfx_web_DescribeStage(this.handleId, ptr, size));
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.mod._tfx_web_FreeStage(this.handleId);
		this.onDispose(this);
	}
}
