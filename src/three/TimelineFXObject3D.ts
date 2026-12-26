import * as THREE from "three";
import type { TimelineFXEffect } from "../core/TimelineFXEffect.js";
import type { TimelineFXSpawnLocation, TimelineFXSpawnPool } from "../core/TimelineFXSpawnPool.js";
import type { TimelineFXStage, TimelineFXTemplateHandle } from "../core/TimelineFXStage.js";
import type { TimelineFXBladeTrail, TimelineFXTrail, TimelineFXTrailStyle } from "../core/TimelineFXTrail.js";
import type { SpawnLocationMultipliers, SpawnLocationOptions } from "../core/types.js";

export interface SyncableTimelineFXNode {
	syncToTimelineFX(): void;
}

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _hiltPos = new THREE.Vector3();
const _tipPos = new THREE.Vector3();

export class TimelineFXEffectNode extends THREE.Object3D implements SyncableTimelineFXNode {
	private readonly stage: TimelineFXStage;
	private readonly template: TimelineFXTemplateHandle;
	private effect: TimelineFXEffect | null = null;
	private hueDegrees = 0;
	private sortKey = 0;
	private globalForcesEnabled = true;
	private syncRotation = true;
	private syncScale = true;
	private lastSyncedScale = 1;
	private needsTeleport = true;
	private readonly bookmarkCallbacks = new Map<number, () => void>();

	constructor(stage: TimelineFXStage, template: TimelineFXTemplateHandle, autoPlay = true) {
		super();
		this.stage = stage;
		this.template = template;
		if (autoPlay) {
			this.play();
		}
	}

	get handle(): TimelineFXEffect | null {
		return this.effect;
	}

	get isActive(): boolean {
		return this.effect !== null && this.effect.isActive;
	}

	play(): this {
		if (this.effect && this.effect.isActive) {
			this.effect.remove();
		}
		this.effect = this.stage.addEffect(this.template);
		this.needsTeleport = true;
		this.lastSyncedScale = 1;
		if (this.hueDegrees !== 0) this.effect.setHue(this.hueDegrees);
		if (this.sortKey !== 0) this.effect.setSortKey(this.sortKey);
		if (!this.globalForcesEnabled) this.effect.setGlobalForcesEnabled(false);
		return this;
	}

	stop(): this {
		if (this.effect) {
			this.effect.softExpire();
		}
		return this;
	}

	kill(): this {
		if (this.effect) {
			this.effect.remove();
			this.effect = null;
		}
		return this;
	}

	setHue(degrees: number): this {
		this.hueDegrees = degrees;
		if (this.effect) this.effect.setHue(degrees);
		return this;
	}

	setSortKey(sortKey: number): this {
		this.sortKey = sortKey;
		if (this.effect) this.effect.setSortKey(sortKey);
		return this;
	}

	setGlobalForcesEnabled(enabled: boolean): this {
		this.globalForcesEnabled = enabled;
		if (this.effect) this.effect.setGlobalForcesEnabled(enabled);
		return this;
	}

	setSyncOptions(options: { rotation?: boolean; scale?: boolean }): this {
		if (options.rotation !== undefined) this.syncRotation = options.rotation;
		if (options.scale !== undefined) this.syncScale = options.scale;
		return this;
	}

	onBookmark(bookmarkIndex: number, callback: () => void): this {
		if (bookmarkIndex >= 0) {
			this.bookmarkCallbacks.set(bookmarkIndex, callback);
		}
		return this;
	}

	teleportNextSync(): this {
		this.needsTeleport = true;
		return this;
	}

	syncToTimelineFX(): void {
		if (!this.effect || !this.effect.isActive) {
			return;
		}
		this.updateWorldMatrix(true, false);
		this.matrixWorld.decompose(_pos, _quat, _scale);
		if (this.needsTeleport) {
			this.effect.teleport(_pos.x, _pos.y, _pos.z);
			this.needsTeleport = false;
		} else {
			this.effect.setPosition(_pos.x, _pos.y, _pos.z);
		}
		if (this.syncRotation) {
			this.effect.setRotationQuaternion(_quat.x, _quat.y, _quat.z, _quat.w, true);
		}
		if (this.syncScale) {
			const uniformScale = (_scale.x + _scale.y + _scale.z) / 3;
			if (Math.abs(uniformScale - this.lastSyncedScale) > 1e-4) {
				this.effect.setScale(uniformScale);
				this.lastSyncedScale = uniformScale;
			}
		}
		if (this.bookmarkCallbacks.size > 0) {
			for (const [bookmarkIndex, callback] of this.bookmarkCallbacks) {
				if (this.effect.isBookmarkCrossed(bookmarkIndex)) {
					callback();
				}
			}
		}
	}
}

export class TimelineFXSpawnNode extends THREE.Object3D implements SyncableTimelineFXNode {
	private readonly pool: TimelineFXSpawnPool;
	private location: TimelineFXSpawnLocation | null = null;
	private syncRotation = true;
	private needsTeleport = true;

	constructor(pool: TimelineFXSpawnPool, options: SpawnLocationOptions = { noAutoRemove: true }) {
		super();
		this.pool = pool;
		this.spawn(options);
	}

	get handle(): TimelineFXSpawnLocation | null {
		return this.location;
	}

	spawn(options: SpawnLocationOptions = { noAutoRemove: true }): this {
		this.location?.remove();
		this.updateWorldMatrix(true, false);
		this.matrixWorld.decompose(_pos, _quat, _scale);
		this.location = this.pool.add(_pos.x, _pos.y, _pos.z, options);
		if (this.syncRotation) {
			this.location.setRotationQuaternion(_quat.x, _quat.y, _quat.z, _quat.w, true);
		}
		this.needsTeleport = true;
		return this;
	}

	setMultipliers(multipliers: SpawnLocationMultipliers): this {
		this.location?.setMultipliers(multipliers);
		return this;
	}

	pause(): this {
		this.location?.pause();
		return this;
	}

	resume(): this {
		this.location?.resume();
		return this;
	}

	softExpire(milliseconds = 0): void {
		this.location?.softExpire(milliseconds);
	}

	dispose(): void {
		this.location?.remove();
		this.location = null;
	}

	teleportNextSync(): this {
		this.needsTeleport = true;
		return this;
	}

	syncToTimelineFX(): void {
		if (!this.location || !this.location.isValid) {
			return;
		}
		this.updateWorldMatrix(true, false);
		this.matrixWorld.decompose(_pos, _quat, _scale);
		if (this.needsTeleport) {
			this.location.teleport(_pos.x, _pos.y, _pos.z);
			this.needsTeleport = false;
		} else {
			this.location.setPosition(_pos.x, _pos.y, _pos.z);
		}
		if (this.syncRotation) {
			this.location.setRotationQuaternion(_quat.x, _quat.y, _quat.z, _quat.w, true);
		}
	}
}

export class TimelineFXTrailNode extends THREE.Object3D implements SyncableTimelineFXNode {
	private readonly trail: TimelineFXTrail;
	private breakNext: boolean;
	private active = true;

	constructor(stage: TimelineFXStage, style: TimelineFXTrailStyle, initialPosition?: THREE.Vector3) {
		super();
		if (initialPosition) {
			this.position.copy(initialPosition);
		}
		this.breakNext = !initialPosition;
		this.updateWorldMatrix(true, false);
		this.getWorldPosition(_pos);
		this.trail = stage.createTrail(style, [_pos.x, _pos.y, _pos.z]);
	}

	get handle(): TimelineFXTrail {
		return this.trail;
	}

	breakNextSync(): this {
		this.breakNext = true;
		return this;
	}

	setHue(degrees: number): this {
		this.trail.setHue(degrees);
		return this;
	}

	setWidth(width: number): this {
		this.trail.setWidth(width);
		return this;
	}

	setIntensity(intensity: number): this {
		this.trail.setIntensity(intensity);
		return this;
	}

	detach(): void {
		if (this.active) {
			this.active = false;
			this.trail.detach();
		}
	}

	dispose(): void {
		if (this.active) {
			this.active = false;
			this.trail.dispose();
		}
	}

	syncToTimelineFX(): void {
		if (!this.active) {
			return;
		}
		this.updateWorldMatrix(true, false);
		this.getWorldPosition(_pos);
		if (this.breakNext) {
			this.trail.breakTo(_pos.x, _pos.y, _pos.z);
			this.breakNext = false;
		} else {
			this.trail.update(_pos.x, _pos.y, _pos.z);
		}
	}
}

export class TimelineFXBladeTrailNode extends THREE.Object3D implements SyncableTimelineFXNode {
	readonly hiltSocket: THREE.Object3D;
	readonly tipSocket: THREE.Object3D;
	private readonly trail: TimelineFXBladeTrail;
	private breakNext = false;
	private active = true;

	constructor(stage: TimelineFXStage, style: TimelineFXTrailStyle, hiltSocket: THREE.Object3D, tipSocket: THREE.Object3D) {
		super();
		this.hiltSocket = hiltSocket;
		this.tipSocket = tipSocket;
		this.hiltSocket.updateWorldMatrix(true, false);
		this.tipSocket.updateWorldMatrix(true, false);
		this.hiltSocket.getWorldPosition(_hiltPos);
		this.tipSocket.getWorldPosition(_tipPos);
		this.trail = stage.createBladeTrail(
			style,
			[_hiltPos.x, _hiltPos.y, _hiltPos.z],
			[_tipPos.x, _tipPos.y, _tipPos.z]
		);
	}

	get handle(): TimelineFXBladeTrail {
		return this.trail;
	}

	breakNextSync(): this {
		this.breakNext = true;
		return this;
	}

	setHue(degrees: number): this {
		this.trail.setHue(degrees);
		return this;
	}

	setIntensity(intensity: number): this {
		this.trail.setIntensity(intensity);
		return this;
	}

	detach(): void {
		if (this.active) {
			this.active = false;
			this.trail.detach();
		}
	}

	dispose(): void {
		if (this.active) {
			this.active = false;
			this.trail.dispose();
		}
	}

	syncToTimelineFX(): void {
		if (!this.active) {
			return;
		}
		this.hiltSocket.updateWorldMatrix(true, false);
		this.tipSocket.updateWorldMatrix(true, false);
		this.hiltSocket.getWorldPosition(_hiltPos);
		this.tipSocket.getWorldPosition(_tipPos);
		if (this.breakNext) {
			this.trail.breakTo(_hiltPos.x, _hiltPos.y, _hiltPos.z, _tipPos.x, _tipPos.y, _tipPos.z);
			this.breakNext = false;
		} else {
			this.trail.update(_hiltPos.x, _hiltPos.y, _hiltPos.z, _tipPos.x, _tipPos.y, _tipPos.z);
		}
	}
}
