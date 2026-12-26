import {
	createEmptyBakedFrameSnapshot,
	readBakedFrameSnapshot,
	readBakedStaticInfo,
	withCString,
	type BakedFrameSnapshot,
	type BakedStaticInfo,
	type TimelineFXWasmModule
} from "../wasm/abi.js";

export class TimelineFXBakedAnimation {
	readonly bakedId: number;
	readonly animationId: number;
	private readonly mod: TimelineFXWasmModule;

	constructor(mod: TimelineFXWasmModule, bakedId: number, animationId: number) {
		this.mod = mod;
		this.bakedId = bakedId;
		this.animationId = animationId;
	}

	get isActive(): boolean {
		return this.animationId !== 0 && this.mod._tfx_web_IsAnimationActive(this.bakedId, this.animationId) !== 0;
	}

	setPosition(x: number, y: number, z: number): this {
		this.mod._tfx_web_SetAnimationPosition(this.bakedId, this.animationId, x, y, z);
		return this;
	}

	setScale(scale: number): this {
		this.mod._tfx_web_SetAnimationScale(this.bakedId, this.animationId, scale);
		return this;
	}

	softExpire(): void {
		this.mod._tfx_web_SoftExpireAnimation(this.bakedId, this.animationId);
	}

	skipWarmup(): void {
		this.mod._tfx_web_SkipAnimationWarmup(this.bakedId, this.animationId);
	}

	remove(): void {
		this.mod._tfx_web_RemoveAnimationInstance(this.bakedId, this.animationId);
	}
}

export class TimelineFXBakedManager {
	readonly handleId: number;
	readonly firstAtlasLayer: number;
	readonly atlasLayerCount: number;
	staticUploaded = false;

	private readonly mod: TimelineFXWasmModule;
	private readonly onDispose: (manager: TimelineFXBakedManager) => void;
	private readonly snapshot: BakedFrameSnapshot = createEmptyBakedFrameSnapshot();
	private disposed = false;

	constructor(
		mod: TimelineFXWasmModule,
		handleId: number,
		firstAtlasLayer: number,
		atlasLayerCount: number,
		onDispose: (manager: TimelineFXBakedManager) => void
	) {
		this.mod = mod;
		this.handleId = handleId;
		this.firstAtlasLayer = firstAtlasLayer;
		this.atlasLayerCount = atlasLayerCount;
		this.onDispose = onDispose;
	}

	getAnimationNames(): string[] {
		const count = this.mod._tfx_web_GetAnimationCount(this.handleId);
		const names: string[] = [];
		for (let index = 0; index < count; index++) {
			const ptr = this.mod._tfx_web_GetAnimationNamePointer(this.handleId, index);
			names.push(ptr ? this.mod.UTF8ToString(ptr) : "");
		}
		return names;
	}

	play(name: string, position?: readonly [number, number, number], scale = 1, startFrame = 0): TimelineFXBakedAnimation {
		const id = withCString(this.mod, name, (pathPtr) =>
			this.mod._tfx_web_AddAnimationInstance(this.handleId, pathPtr, startFrame)
		);
		const anim = new TimelineFXBakedAnimation(this.mod, this.handleId, id);
		if (id !== 0) {
			if (position) {
				anim.setPosition(position[0], position[1], position[2]);
			}
			if (scale !== 1) {
				anim.setScale(scale);
			}
		}
		return anim;
	}

	update(elapsedMilliseconds: number): void {
		if (!this.disposed) {
			this.mod._tfx_web_UpdateAnimationManager(this.handleId, elapsedMilliseconds);
		}
	}

	getStaticInfo(): BakedStaticInfo {
		return readBakedStaticInfo(this.mod, this.handleId);
	}

	getColorRampDataPointer(index: number): number {
		return this.mod._tfx_web_GetBakedColorRampDataPointer(this.handleId, index);
	}

	gatherFrame(): BakedFrameSnapshot {
		const ptr = this.mod._tfx_web_GatherBakedFrame(this.handleId);
		return readBakedFrameSnapshot(this.mod, ptr, this.snapshot);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.mod._tfx_web_FreeBakedManager(this.handleId);
		this.onDispose(this);
	}
}
