import { TFX_SPAWN_LOCATION_FLAGS, type TimelineFXWasmModule } from "../wasm/abi.js";
import { effectFaceToInt } from "./TimelineFXEffect.js";
import type { EffectFace, SpawnLocationMultipliers, SpawnLocationOptions, Vec3Tuple } from "./types.js";

export class TimelineFXSpawnLocation {
	readonly stageId: number;
	readonly locationId: bigint;
	private readonly mod: TimelineFXWasmModule;

	constructor(mod: TimelineFXWasmModule, stageId: number, locationId: bigint) {
		this.mod = mod;
		this.stageId = stageId;
		this.locationId = locationId;
	}

	get isValid(): boolean {
		return this.locationId !== 0n && this.mod._tfx_web_IsSpawnLocationValid(this.stageId, this.locationId) !== 0;
	}

	get isSpawning(): boolean {
		return this.locationId !== 0n && this.mod._tfx_web_IsSpawnLocationSpawning(this.stageId, this.locationId) !== 0;
	}

	setPosition(x: number, y: number, z: number): this {
		this.mod._tfx_web_UpdateSpawnLocation(this.stageId, this.locationId, x, y, z);
		return this;
	}

	teleport(x: number, y: number, z: number): this {
		this.mod._tfx_web_TeleportSpawnLocation(this.stageId, this.locationId, x, y, z);
		return this;
	}

	setEndpoints(start: Vec3Tuple, end: Vec3Tuple): this {
		this.mod._tfx_web_SetSpawnLocationEndpoints(this.stageId, this.locationId, start[0], start[1], start[2], end[0], end[1], end[2]);
		return this;
	}

	teleportEndpoints(start: Vec3Tuple, end: Vec3Tuple): this {
		this.mod._tfx_web_TeleportSpawnLocationEndpoints(this.stageId, this.locationId, start[0], start[1], start[2], end[0], end[1], end[2]);
		return this;
	}

	setRotationQuaternion(x: number, y: number, z: number, w: number, isHamilton = true): this {
		if (isHamilton) {
			this.mod._tfx_web_SetSpawnLocationRotation(this.stageId, this.locationId, -x, -y, -z, w);
		} else {
			this.mod._tfx_web_SetSpawnLocationRotation(this.stageId, this.locationId, x, y, z, w);
		}
		return this;
	}

	setDirection(dx: number, dy: number, dz: number, face: EffectFace = "up"): this {
		this.mod._tfx_web_SetSpawnLocationDirection(this.stageId, this.locationId, dx, dy, dz, effectFaceToInt(face));
		return this;
	}

	setMultipliers(multipliers: SpawnLocationMultipliers): this {
		this.mod._tfx_web_SetSpawnLocationMultipliers(
			this.stageId,
			this.locationId,
			multipliers.life ?? 1,
			multipliers.width ?? 1,
			multipliers.height ?? 1,
			multipliers.velocity ?? 1,
			multipliers.spin ?? 1,
			multipliers.intensity ?? 1
		);
		return this;
	}

	pause(): this {
		this.mod._tfx_web_PauseSpawnLocation(this.stageId, this.locationId);
		return this;
	}

	resume(): this {
		this.mod._tfx_web_ResumeSpawnLocation(this.stageId, this.locationId);
		return this;
	}

	softExpire(milliseconds = 0): void {
		this.mod._tfx_web_SoftExpireSpawnLocation(this.stageId, this.locationId, milliseconds);
	}

	remove(): void {
		this.mod._tfx_web_RemoveSpawnLocation(this.stageId, this.locationId);
	}
}

export class TimelineFXSpawnPool {
	readonly stageId: number;
	readonly effectId: number;
	private readonly mod: TimelineFXWasmModule;

	constructor(mod: TimelineFXWasmModule, stageId: number, effectId: number) {
		this.mod = mod;
		this.stageId = stageId;
		this.effectId = effectId;
	}

	add(x: number, y: number, z: number, options: SpawnLocationOptions = {}): TimelineFXSpawnLocation {
		let flags = TFX_SPAWN_LOCATION_FLAGS.NONE;
		if (options.noAutoRemove) flags |= TFX_SPAWN_LOCATION_FLAGS.NO_AUTO_REMOVE;
		if (options.expireEffect) flags |= TFX_SPAWN_LOCATION_FLAGS.EXPIRE_EFFECT;
		if (options.transient) flags |= TFX_SPAWN_LOCATION_FLAGS.TRANSIENT;
		const id = this.mod._tfx_web_AddSpawnLocation(this.stageId, this.effectId, x, y, z, flags);
		return new TimelineFXSpawnLocation(this.mod, this.stageId, id);
	}

	addEndpoints(start: Vec3Tuple, end: Vec3Tuple, options: SpawnLocationOptions = {}): TimelineFXSpawnLocation {
		let flags = TFX_SPAWN_LOCATION_FLAGS.NONE;
		if (options.noAutoRemove) flags |= TFX_SPAWN_LOCATION_FLAGS.NO_AUTO_REMOVE;
		if (options.expireEffect) flags |= TFX_SPAWN_LOCATION_FLAGS.EXPIRE_EFFECT;
		if (options.transient) flags |= TFX_SPAWN_LOCATION_FLAGS.TRANSIENT;
		const id = this.mod._tfx_web_AddSpawnLocationEndpoints(
			this.stageId,
			this.effectId,
			start[0], start[1], start[2],
			end[0], end[1], end[2],
			flags
		);
		return new TimelineFXSpawnLocation(this.mod, this.stageId, id);
	}

	setAmountMultiplier(amount: number): this {
		this.mod._tfx_web_SetEffectAmountMultiplier(this.stageId, this.effectId, amount);
		return this;
	}

	setGPUKey(key: number): this {
		this.mod._tfx_web_SetEffectGPUKey(this.stageId, this.effectId, key >>> 0);
		return this;
	}

	setHue(degrees: number): this {
		this.mod._tfx_web_SetEffectHue(this.stageId, this.effectId, degrees);
		return this;
	}

	setScale(scale: number): this {
		this.mod._tfx_web_SetEffectOverallScale(this.stageId, this.effectId, scale);
		return this;
	}

	setSortKey(sortKey: number): this {
		this.mod._tfx_web_SetEffectSortKey(this.stageId, this.effectId, sortKey);
		return this;
	}

	softExpire(): void {
		this.mod._tfx_web_SoftExpireEffect(this.stageId, this.effectId);
	}

	dispose(): void {
		this.mod._tfx_web_HardExpireEffect(this.stageId, this.effectId);
	}
}
