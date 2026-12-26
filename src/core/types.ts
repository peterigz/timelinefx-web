export type Vec3Tuple = readonly [number, number, number];
export type Vec4Tuple = readonly [number, number, number, number];
export type BinarySource = string | URL | ArrayBuffer | Uint8Array;

export type EffectFace = "up" | "down" | "right" | "left" | "forward" | "back";
export type GlobalForceType = "wind" | "attract" | "vortex" | "shockwave";
export type TrailAngleType = "faceCamera" | "halfPipe" | "blade";
export type TrailUVType = "stretch" | "tileByTime";

export interface TimelineFXRuntimeOptions {
	memoryPoolMB?: number;
	atlasLayerSize?: number;
	onLog?: (message: string) => void;
	wasmUrl?: string | URL;
}

export interface StageOptions {
	maxParticles?: number;
	gpuParticleCapacity?: number;
	maxEffects?: number;
	maxRibbonSegments?: number;
	autoOrderEffects?: boolean;
	updateFrequency?: number;
	maxTicksPerFrame?: number;
}

export interface SpawnLocationOptions {
	noAutoRemove?: boolean;
	expireEffect?: boolean;
	transient?: boolean;
}

export interface SpawnLocationMultipliers {
	life?: number;
	width?: number;
	height?: number;
	velocity?: number;
	spin?: number;
	intensity?: number;
}

export interface GlobalForceOptions {
	type: GlobalForceType;
	enabled?: boolean;
	position?: Vec3Tuple;
	direction?: Vec3Tuple;
	axis?: Vec3Tuple;
	strength?: number;
	radius?: number;
	radialRatio?: number;
	axialRatio?: number;
	fluctuation?: number;
	fluctuationSpeed?: number;
	fluctuationLobes?: number;
	fluctuationSeed?: number;
	speed?: number;
	thickness?: number;
	profile?: Vec4Tuple;
	profileIsBezier?: boolean;
}

export interface TrailColorStop {
	position: number;
	color: Vec4Tuple;
}

export interface TrailStyleOptions {
	library?: { readonly handleId: number } | null;
	sourceRibbonPath?: string;
	shapeIndex?: number;
	trailTime?: number;
	maxPoints?: number;
	segmentCount?: number;
	tessellation?: number;
	angleType?: TrailAngleType;
	uvType?: TrailUVType;
	overlengthFollowsLive?: boolean;
	width?: number;
	intensity?: number;
	uvOffset?: number;
	uvScale?: number;
	uvScroll?: number;
	minSpeed?: number;
	fullWidthSpeed?: number;
	minWidthScale?: number;
	minIntensitySpeed?: number;
	maxIntensitySpeed?: number;
	minIntensityScale?: number;
	stopGraceTime?: number;
	alphaThreshold?: number;
	roundness?: number;
	layer?: number;
	sortKey?: number;
	widthProfile?: Vec4Tuple;
	widthProfileIsBezier?: boolean;
	alphaProfile?: Vec4Tuple;
	alphaProfileIsBezier?: boolean;
	intensityProfile?: Vec4Tuple;
	intensityProfileIsBezier?: boolean;
	colorStops?: readonly TrailColorStop[];
}

export interface StageDiagnostics {
	effectCount: number;
	emitterCount: number;
	cpuParticles: number;
	globalForceCount: number;
	gpu: {
		capacity: number;
		allocated: number;
		slotsInUse: number;
		estimatedLive: number;
		ringCount: number;
		blockedEmitters: number;
		droppedSpawns: bigint;
	};
}

export interface ApproximateBounds {
	min: [number, number, number];
	max: [number, number, number];
}

export interface ViewLight {
	direction: [number, number, number];
	color: [number, number, number];
	skyColor: [number, number, number];
	groundColor: [number, number, number];
}

export interface PendingAtlasUpload {
	kind: "library" | "baked" | "trail";
	handleId: number;
	pixelsPtr: number;
	layerSize: number;
	firstLayer: number;
	layerCount: number;
}
