import type { TimelineFXEffect, TimelineFXSpawnLocation } from "timelinefx-web/three";

export const MAP_WIDTH = 20;
export const MAP_DEPTH = 20;
export const MAP_HEIGHT = 5;
export const MAP_CELL_COUNT = MAP_WIDTH * MAP_DEPTH * MAP_HEIGHT;
export const MAX_PROJECTILES = 64;
export const MAX_MUZZLE_FLASHES = 8;
export const MAX_SHOCKWAVES = 4;
export const MAX_POINT_LIGHTS = 16;
export const MAX_JUMP_PADS = 8;
export const MAX_DRONES = 8;

export interface Vec3 {
	x: number;
	y: number;
	z: number;
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
	return { x, y, z };
}

export function cloneVec3(v: Vec3): Vec3 {
	return { x: v.x, y: v.y, z: v.z };
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
	return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
	return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec3(v: Vec3, s: number): Vec3 {
	return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dotVec3(a: Vec3, b: Vec3): number {
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
	return {
		x: a.y * b.z - a.z * b.y,
		y: a.z * b.x - a.x * b.z,
		z: a.x * b.y - a.y * b.x
	};
}

export function lengthSqVec3(v: Vec3): number {
	return v.x * v.x + v.y * v.y + v.z * v.z;
}

export function normalizeVec3(v: Vec3): Vec3 {
	const lenSq = lengthSqVec3(v);
	if (lenSq <= 1e-12) return { x: 0, y: 0, z: 0 };
	const inv = 1 / Math.sqrt(lenSq);
	return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
	return {
		x: a.x + (b.x - a.x) * t,
		y: a.y + (b.y - a.y) * t,
		z: a.z + (b.z - a.z) * t
	};
}

export function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

export function radians(degrees: number): number {
	return (degrees * Math.PI) / 180;
}

export function wrapAngleRadians(angle: number): number {
	let a = angle;
	while (a > Math.PI) a -= Math.PI * 2;
	while (a < -Math.PI) a += Math.PI * 2;
	return a;
}

export function lerpAngleRadians(from: number, to: number, alpha: number): number {
	return from + wrapAngleRadians(to - from) * alpha;
}

export function randomRange(min: number, max: number): number {
	return min + Math.random() * (max - min);
}

export const enum MapBlockType {
	Empty = 0,
	Full = 1,
	Half = 2,
	JumpPad = 3
}

export const enum BlockNeighborFlags {
	None = 0,
	North = 1 << 0,
	East = 1 << 1,
	South = 1 << 2,
	West = 1 << 3
}

export const enum BlockTileShape {
	Isolated = 0,
	EndCap = 1,
	Corner = 2,
	Box = 3,
	Count = 4
}

export interface BlockAutotileRule {
	shape: BlockTileShape;
	rotationSteps: number;
}

export const enum WeaponType {
	MachineGun = 0,
	Plasma = 1,
	Rocket = 2,
	Laser = 3,
	Count = 4
}

export const enum WeaponProjectileType {
	Plasma = 0,
	Rocket = 1
}

export const enum AreaEffectType {
	None = 0,
	Snow = 1,
	Embers = 2,
	Ash = 3,
	Count = 4
}

export const enum DroneMode {
	StormOrbit = 0,
	Aggro = 1
}

export const enum AudioSoundType {
	MachineGun = 0,
	MachineGunImpact = 1,
	PlasmaGun = 2,
	PlasmaImpact = 3,
	RocketLauncher = 4,
	LaserInitial = 5,
	RocketExplode = 6,
	BotExplode = 7,
	BotSpawnBuildup = 8,
	BotSpawn = 9,
	StormStrike = 10,
	Count = 11
}

export const enum GpuParticleSimKey {
	Bounce = 0,
	Sticky = 1,
	Slide = 2
}

export const enum PointLightFlags {
	None = 0,
	FollowMuzzle = 1 << 0,
	Steady = 1 << 1
}

export interface CameraState {
	position: Vec3;
	front: Vec3;
	up: Vec3;
	fov: number;
	yaw: number;
	pitch: number;
}

export function updateCameraFront(camera: CameraState): void {
	const cosPitch = Math.cos(camera.pitch);
	camera.front.x = Math.cos(camera.yaw) * cosPitch;
	camera.front.y = Math.sin(camera.pitch);
	camera.front.z = Math.sin(camera.yaw) * cosPitch;
	camera.up.x = 0;
	camera.up.y = 1;
	camera.up.z = 0;
}

export function getCameraBasis(camera: CameraState): { right: Vec3; up: Vec3; forward: Vec3 } {
	const forward = cloneVec3(camera.front);
	const right = normalizeVec3(crossVec3(forward, camera.up));
	const up = crossVec3(right, forward);
	return { right, up, forward };
}

export interface MapBlock {
	type: MapBlockType;
	shape: BlockTileShape;
	rotationSteps: number;
}

export interface MapBlockInstance {
	position: Vec3;
	rotationY: number;
	type: MapBlockType;
	shape: BlockTileShape;
	rotationSteps: number;
}

export interface PointLightState {
	position: Vec3;
	color: Vec3;
	intensity: number;
	radius: number;
	ageMs: number;
	lifetimeMs: number;
	flags: number;
}

export interface PlayerInput {
	forwardMove: number;
	rightMove: number;
	jumpPressed: boolean;
}

export interface WeaponProjectile {
	type: WeaponProjectileType;
	oldPosition: Vec3;
	position: Vec3;
	heading: Vec3;
	velocity: number;
	ageMs: number;
	spawnLocation: TimelineFXSpawnLocation | null;
}

export interface WeaponModelState {
	weaponOffset: Vec3;
	weaponMuzzleOffset: Vec3;
	weaponFov: number;
	weaponYaw: number;
	weaponRecoil: number;
	weaponRecoilTarget: number;
}

export interface PlayerState {
	oldPosition: Vec3;
	newPosition: Vec3;
	velocity: Vec3;
	groundNormal: Vec3;
	eyeHeight: number;
	radius: number;
	height: number;
	moveSpeed: number;
	gravity: number;
	jumpSpeed: number;
	groundAccelerate: number;
	airAccelerate: number;
	airStopAccelerate: number;
	airStrafeAccelerate: number;
	airStrafeSpeed: number;
	airControl: number;
	friction: number;
	stopSpeed: number;
	rocketSplashRadius: number;
	rocketKnockbackSpeed: number;
	knockbackTimeMs: number;
	groundLevel: number;
	stepHeight: number;
	onGround: boolean;
	jumpQueued: boolean;
	jumpHeld: boolean;
	shooting: boolean;

	currentWeaponType: WeaponType;
	fireIntervalUs: number;
	fireRateTrackerUs: number;
	projectiles: WeaponProjectile[];
}

export interface JumpPadState {
	position: Vec3;
	radius: number;
	height: number;
	falloffStart: number;
	liftAcceleration: number;
	verticalDamping: number;
}

export interface StormState {
	eyePosition: Vec3;
	lightDirection: Vec3;
	lightColor: Vec3;
	lightRadius: number;
	lightInnerCosAngle: number;
	lightOuterCosAngle: number;
	lightBaseIntensity: number;
	lightStrikeIntensity: number;
	lightFlashMs: number;
	lightFlashDurationMs: number;
	coneMinCosAngle: number;
	strikeTimerMs: number;
}

export function stormSpotLightIntensity(storm: StormState): number {
	let flashFactor = 0;
	if (storm.lightFlashMs > 0 && storm.lightFlashDurationMs > 0) {
		const remaining = clamp(storm.lightFlashMs / storm.lightFlashDurationMs, 0, 1);
		flashFactor = remaining * remaining;
	}
	return storm.lightBaseIntensity + storm.lightStrikeIntensity * flashFactor;
}

export interface DroneState {
	oldPosition: Vec3;
	position: Vec3;
	velocity: Vec3;
	oldRotation: Vec3; // (roll_z, yaw_y, pitch_x) matching canonical Zest convention
	rotation: Vec3;
	bobPhase: number;
	stormWeavePhase: number;
	orbitDirection: number;
	preferredDistance: number;
	preferredHeight: number;
	stormOrbitRadius: number;
	stormHeightOffset: number;
	stormOrbitSpeed: number;
	health: number;
	maxHealth: number;
	radius: number;
	hitFlashMs: number;
	ageMs: number;
	dyingMs: number;
	sightBlockedMs: number;
	climbHoldMs: number;
	climbHeightOffset: number;
	tumbleRates: Vec3;
	tendrilsEffect: TimelineFXEffect | null;
	dying: boolean;
}

export interface PendingDroneSpawn {
	position: Vec3;
	azimuth: number;
	effect: TimelineFXEffect;
}

export interface GameState {
	camera: CameraState;
	player: PlayerState;
	jumpPads: JumpPadState[];
	drones: DroneState[];
	pendingDroneSpawns: PendingDroneSpawn[];
	droneSpawnTimerMs: number;
	droneMode: DroneMode;
	droneAggroTimerMs: number;
	dronesEnabled: boolean;
	dronesDestroyed: number;
	weaponModels: WeaponModelState[];
	areaEffect: AreaEffectType;
	storm: StormState;
	mouseCaptured: boolean;
	paused: boolean;

	impactLightIntensity: number;
	impactLightRadius: number;
	muzzleLightIntensity: number;
	muzzleLightRadius: number;
	pointLights: PointLightState[];

	mapOrigin: Vec3;
	map: MapBlock[];
	blocks: MapBlockInstance[];
	blockShapeOffsets: [number, number, number, number];
	blockShapeCounts: [number, number, number, number];
	fullBlockCount: number;
	halfBlockCount: number;
}

export function worldToGrid(value: number, origin: number): number {
	return Math.floor(value - origin);
}

export function mapCellInBounds(gridX: number, gridY: number, gridZ: number): boolean {
	return gridX >= 0 && gridX < MAP_WIDTH && gridY >= 0 && gridY < MAP_HEIGHT && gridZ >= 0 && gridZ < MAP_DEPTH;
}

export function mapCellIndex(gridX: number, gridY: number, gridZ: number): number {
	return gridX + gridZ * MAP_WIDTH + gridY * MAP_WIDTH * MAP_DEPTH;
}

const EMPTY_BLOCK: MapBlock = {
	type: MapBlockType.Empty,
	shape: BlockTileShape.Box,
	rotationSteps: 0
};

export function mapBlockAt(game: GameState, gridX: number, gridY: number, gridZ: number): MapBlock {
	if (!mapCellInBounds(gridX, gridY, gridZ)) return EMPTY_BLOCK;
	return game.map[mapCellIndex(gridX, gridY, gridZ)];
}

export function mapBlockTypeAt(game: GameState, gridX: number, gridY: number, gridZ: number): MapBlockType {
	return mapBlockAt(game, gridX, gridY, gridZ).type;
}

export function mapCellIsSolid(game: GameState, gridX: number, gridY: number, gridZ: number): boolean {
	const type = mapBlockTypeAt(game, gridX, gridY, gridZ);
	return type === MapBlockType.Full || type === MapBlockType.Half;
}

export function mapBlockHeight(type: MapBlockType): number {
	if (type === MapBlockType.Full) return 1;
	if (type === MapBlockType.Half) return 0.5;
	return 0;
}

export function mapBlockIsCurved(block: MapBlock): boolean {
	return (
		block.type === MapBlockType.Full &&
		(block.shape === BlockTileShape.Isolated ||
			block.shape === BlockTileShape.EndCap ||
			block.shape === BlockTileShape.Corner)
	);
}

const AUTOTILE_RULES: readonly BlockAutotileRule[] = [
	{ shape: BlockTileShape.Isolated, rotationSteps: 0 }, // 0000: isolated
	{ shape: BlockTileShape.EndCap, rotationSteps: 2 },   // 0001: N
	{ shape: BlockTileShape.EndCap, rotationSteps: 3 },   // 0010: E
	{ shape: BlockTileShape.Corner, rotationSteps: 3 },   // 0011: N + E
	{ shape: BlockTileShape.EndCap, rotationSteps: 0 },   // 0100: S
	{ shape: BlockTileShape.Box, rotationSteps: 0 },      // 0101: N + S
	{ shape: BlockTileShape.Corner, rotationSteps: 0 },   // 0110: E + S
	{ shape: BlockTileShape.Box, rotationSteps: 0 },      // 0111: N + E + S
	{ shape: BlockTileShape.EndCap, rotationSteps: 1 },   // 1000: W
	{ shape: BlockTileShape.Corner, rotationSteps: 2 },   // 1001: N + W
	{ shape: BlockTileShape.Box, rotationSteps: 0 },      // 1010: E + W
	{ shape: BlockTileShape.Box, rotationSteps: 0 },      // 1011: N + E + W
	{ shape: BlockTileShape.Corner, rotationSteps: 1 },   // 1100: S + W
	{ shape: BlockTileShape.Box, rotationSteps: 0 },      // 1101: N + S + W
	{ shape: BlockTileShape.Box, rotationSteps: 0 },      // 1110: E + S + W
	{ shape: BlockTileShape.Box, rotationSteps: 0 }       // 1111: N + E + S + W
];

export function resolveBlockAutotile(neighborMask: number): BlockAutotileRule {
	return AUTOTILE_RULES[neighborMask & 15];
}

const TILE_YAWS = [0, -Math.PI * 0.5, Math.PI, Math.PI * 0.5];

export function tileRotationYaw(rotationSteps: number): number {
	return TILE_YAWS[rotationSteps & 3];
}

export function worldToTileLocalXZ(worldX: number, worldZ: number, rotationSteps: number): [number, number] {
	switch (rotationSteps & 3) {
		case 1: return [worldZ, -worldX];
		case 2: return [-worldX, -worldZ];
		case 3: return [-worldZ, worldX];
		default: return [worldX, worldZ];
	}
}

export function tileLocalToWorldXZ(localX: number, localZ: number, rotationSteps: number): [number, number] {
	switch (rotationSteps & 3) {
		case 1: return [-localZ, localX];
		case 2: return [-localX, -localZ];
		case 3: return [localZ, -localX];
		default: return [localX, localZ];
	}
}
