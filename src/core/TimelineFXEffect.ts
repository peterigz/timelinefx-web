import { TFX_EFFECT_FACE, type TimelineFXWasmModule } from "../wasm/abi.js";
import type { EffectFace, Vec3Tuple } from "./types.js";

export function effectFaceToInt(face: EffectFace = "up"): number {
	switch (face) {
		case "up": return TFX_EFFECT_FACE.UP;
		case "down": return TFX_EFFECT_FACE.DOWN;
		case "right": return TFX_EFFECT_FACE.RIGHT;
		case "left": return TFX_EFFECT_FACE.LEFT;
		case "forward": return TFX_EFFECT_FACE.FORWARD;
		case "back": return TFX_EFFECT_FACE.BACK;
	}
}

export class TimelineFXEffect {
	readonly stageId: number;
	readonly effectId: number;
	private readonly mod: TimelineFXWasmModule;

	constructor(mod: TimelineFXWasmModule, stageId: number, effectId: number) {
		this.mod = mod;
		this.stageId = stageId;
		this.effectId = effectId;
	}

	get isValid(): boolean {
		return this.effectId !== 0;
	}

	get isActive(): boolean {
		return this.effectId !== 0 && this.mod._tfx_web_IsEffectActive(this.stageId, this.effectId) !== 0;
	}

	get isExpired(): boolean {
		return this.effectId === 0 || this.mod._tfx_web_IsEffectExpired(this.stageId, this.effectId) !== 0;
	}

	setPosition(x: number, y: number, z: number): this {
		this.mod._tfx_web_SetEffectPosition(this.stageId, this.effectId, x, y, z);
		return this;
	}

	teleport(x: number, y: number, z: number): this {
		this.mod._tfx_web_TeleportEffect(this.stageId, this.effectId, x, y, z);
		return this;
	}

	//Standard Hamilton quaternions (e.g. THREE.Quaternion) are conjugated by negating x, y, z to match TimelineFX's q^-1 * v * q convention
	setRotationQuaternion(x: number, y: number, z: number, w: number, isHamilton = true): this {
		if (isHamilton) {
			this.mod._tfx_web_SetEffectRotation(this.stageId, this.effectId, -x, -y, -z, w);
		} else {
			this.mod._tfx_web_SetEffectRotation(this.stageId, this.effectId, x, y, z, w);
		}
		return this;
	}

	setDirection(dx: number, dy: number, dz: number, face: EffectFace = "up"): this {
		this.mod._tfx_web_SetEffectDirection(this.stageId, this.effectId, dx, dy, dz, effectFaceToInt(face));
		return this;
	}

	pointAt(x: number, y: number, z: number, face: EffectFace = "up"): this {
		this.mod._tfx_web_PointEffectAt(this.stageId, this.effectId, x, y, z, effectFaceToInt(face));
		return this;
	}

	setEndpoints(start: Vec3Tuple, end: Vec3Tuple): this {
		this.mod._tfx_web_SetEffectEndpoints(this.stageId, this.effectId, start[0], start[1], start[2], end[0], end[1], end[2]);
		return this;
	}

	teleportEndpoints(start: Vec3Tuple, end: Vec3Tuple): this {
		this.mod._tfx_web_TeleportEffectEndpoints(this.stageId, this.effectId, start[0], start[1], start[2], end[0], end[1], end[2]);
		return this;
	}

	clearEndpoints(): this {
		this.mod._tfx_web_ClearEffectEndpoints(this.stageId, this.effectId);
		return this;
	}

	setAmountMultiplier(amount: number): this {
		this.mod._tfx_web_SetEffectAmountMultiplier(this.stageId, this.effectId, amount);
		return this;
	}

	setGPUKey(key: number): this {
		this.mod._tfx_web_SetEffectGPUKey(this.stageId, this.effectId, key >>> 0);
		return this;
	}

	setScale(scale: number): this {
		this.mod._tfx_web_SetEffectOverallScale(this.stageId, this.effectId, scale);
		return this;
	}

	setHue(degrees: number): this {
		this.mod._tfx_web_SetEffectHue(this.stageId, this.effectId, degrees);
		return this;
	}

	setSortKey(sortKey: number): this {
		this.mod._tfx_web_SetEffectSortKey(this.stageId, this.effectId, sortKey);
		return this;
	}

	setGlobalForcesEnabled(enabled: boolean): this {
		this.mod._tfx_web_SetEffectEnableGlobalForces(this.stageId, this.effectId, enabled ? 1 : 0);
		return this;
	}

	isBookmarkCrossed(bookmarkIndex: number): boolean {
		return this.mod._tfx_web_IsBookmarkCrossed(this.stageId, this.effectId, bookmarkIndex) !== 0;
	}

	softExpire(): void {
		this.mod._tfx_web_SoftExpireEffect(this.stageId, this.effectId);
	}

	remove(): void {
		this.mod._tfx_web_HardExpireEffect(this.stageId, this.effectId);
	}
}
