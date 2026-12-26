import type { TimelineFXWasmModule } from "../wasm/abi.js";

export class TimelineFXTrailStyle {
	readonly styleId: number;
	private readonly mod: TimelineFXWasmModule;
	private disposed = false;

	constructor(mod: TimelineFXWasmModule, styleId: number) {
		this.mod = mod;
		this.styleId = styleId;
	}

	setSortKey(sortKey: number): this {
		if (!this.disposed) {
			this.mod._tfx_web_SetTrailStyleSortKey(this.styleId, sortKey);
		}
		return this;
	}

	dispose(): void {
		if (!this.disposed && this.styleId !== 0) {
			this.disposed = true;
			this.mod._tfx_web_FreeTrailStyle(this.styleId);
		}
	}
}

export class TimelineFXTrail {
	readonly stageId: number;
	readonly trailId: number;
	private readonly mod: TimelineFXWasmModule;

	constructor(mod: TimelineFXWasmModule, stageId: number, trailId: number) {
		this.mod = mod;
		this.stageId = stageId;
		this.trailId = trailId;
	}

	update(x: number, y: number, z: number): this {
		this.mod._tfx_web_UpdateTrail(this.stageId, this.trailId, x, y, z);
		return this;
	}

	breakTo(x: number, y: number, z: number): this {
		this.mod._tfx_web_BreakTrail(this.stageId, this.trailId, x, y, z);
		return this;
	}

	setHue(degrees: number): this {
		this.mod._tfx_web_SetTrailHue(this.stageId, this.trailId, degrees);
		return this;
	}

	setWidth(width: number): this {
		this.mod._tfx_web_SetTrailWidth(this.stageId, this.trailId, width);
		return this;
	}

	setIntensity(intensity: number): this {
		this.mod._tfx_web_SetTrailIntensity(this.stageId, this.trailId, intensity);
		return this;
	}

	detach(): void {
		this.mod._tfx_web_DetachTrail(this.stageId, this.trailId);
	}

	dispose(): void {
		this.mod._tfx_web_FreeTrail(this.stageId, this.trailId);
	}
}

export class TimelineFXBladeTrail {
	readonly stageId: number;
	readonly trailId: number;
	private readonly mod: TimelineFXWasmModule;

	constructor(mod: TimelineFXWasmModule, stageId: number, trailId: number) {
		this.mod = mod;
		this.stageId = stageId;
		this.trailId = trailId;
	}

	update(hx: number, hy: number, hz: number, tx: number, ty: number, tz: number): this {
		this.mod._tfx_web_UpdateBladeTrail(this.stageId, this.trailId, hx, hy, hz, tx, ty, tz);
		return this;
	}

	breakTo(hx: number, hy: number, hz: number, tx: number, ty: number, tz: number): this {
		this.mod._tfx_web_BreakBladeTrail(this.stageId, this.trailId, hx, hy, hz, tx, ty, tz);
		return this;
	}

	setHue(degrees: number): this {
		this.mod._tfx_web_SetTrailHue(this.stageId, this.trailId, degrees);
		return this;
	}

	setIntensity(intensity: number): this {
		this.mod._tfx_web_SetTrailIntensity(this.stageId, this.trailId, intensity);
		return this;
	}

	detach(): void {
		this.mod._tfx_web_DetachTrail(this.stageId, this.trailId);
	}

	dispose(): void {
		this.mod._tfx_web_FreeTrail(this.stageId, this.trailId);
	}
}
