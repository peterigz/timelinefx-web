import type { TimelineFXEffect, TimelineFXSpawnLocation } from "timelinefx-web/three";
import {
	DRONE_AGGRO_COOLDOWN_MS,
	DRONE_CLIMB_DELAY_MS,
	DRONE_CLIMB_FALL_SPEED,
	DRONE_CLIMB_HOLD_MS,
	DRONE_CLIMB_RISE_SPEED,
	DRONE_COLLISION_RADIUS,
	DRONE_CRUISE_SPEED,
	DRONE_DYING_DURATION_MS,
	DRONE_FIRST_SPAWN_DELAY_MS,
	DRONE_HIT_FLASH_MS,
	DRONE_LASER_DAMAGE_PER_SECOND,
	DRONE_MACHINE_GUN_DAMAGE,
	DRONE_MAX_HEALTH,
	DRONE_OVERKILL_INSTANT_HEALTH,
	DRONE_PLASMA_DAMAGE,
	DRONE_ROCKET_DIRECT_DAMAGE,
	DRONE_ROCKET_KNOCKBACK_SPEED,
	DRONE_ROCKET_SPLASH_DAMAGE,
	DRONE_ROCKET_SPLASH_RADIUS,
	DRONE_SPAWN_HOVER_MS,
	DRONE_SPAWN_MAX_INTERVAL_MS,
	DRONE_SPAWN_MAX_RADIUS,
	DRONE_SPAWN_MAX_Y_OFFSET,
	DRONE_SPAWN_MIN_INTERVAL_MS,
	DRONE_SPAWN_MIN_RADIUS,
	DRONE_SPAWN_MIN_Y_OFFSET,
	DRONE_STEER_ACCELERATION,
	DRONE_STORM_CRUISE_SPEED,
	DRONE_STORM_ORBIT_MAX_RADIUS,
	DRONE_STORM_ORBIT_MAX_SPEED,
	DRONE_STORM_ORBIT_MAX_Y_OFFSET,
	DRONE_STORM_ORBIT_MIN_RADIUS,
	DRONE_STORM_ORBIT_MIN_SPEED,
	DRONE_STORM_ORBIT_MIN_Y_OFFSET,
	DRONE_TARGET_COUNT,
	PROJECTILE_MAX_AGE_MS,
	getWeaponSpec
} from "./config.js";
import { hitScan, hitScanBlocks } from "./player.js";
import {
	AudioSoundType,
	BlockTileShape,
	DroneMode,
	MAP_DEPTH,
	MAP_HEIGHT,
	MAP_WIDTH,
	MAX_DRONES,
	MAX_POINT_LIGHTS,
	MAX_PROJECTILES,
	MapBlockType,
	PointLightFlags,
	WeaponProjectileType,
	WeaponType,
	addVec3,
	clamp,
	cloneVec3,
	dotVec3,
	getCameraBasis,
	lengthSqVec3,
	mapBlockAt,
	mapBlockHeight,
	mapBlockIsCurved,
	mapCellIsSolid,
	radians,
	randomRange,
	scaleVec3,
	subVec3,
	tileLocalToWorldXZ,
	vec3,
	worldToGrid,
	worldToTileLocalXZ,
	wrapAngleRadians,
	type DroneState,
	type GameState,
	type MapBlock,
	type PlayerState,
	type Vec3,
	type WeaponProjectile
} from "./types.js";

export interface FpsAudioBridge {
	playSound(sound: AudioSoundType): void;
	playSoundAtPosition(sound: AudioSoundType, position: Vec3): void;
	setLaserActive(active: boolean): void;
}

export interface FpsEffectsBridge {
	isInitialised(): boolean;
	clearMuzzleFlashes(): void;
	hasMuzzleFlashes(): boolean;
	addMuzzleFlash(weaponType: WeaponType.MachineGun | WeaponType.Plasma, barrelPos: Vec3, barrelForward: Vec3): void;
	updateMuzzleFlashes(barrelPos: Vec3, barrelForward: Vec3): void;
	spawnSparks(position: Vec3, normal: Vec3, isDrone: boolean): void;
	spawnPlasmaBullet(position: Vec3): TimelineFXSpawnLocation | null;
	spawnPlasmaImpact(position: Vec3, normal: Vec3): void;
	spawnRocketTrail(position: Vec3): TimelineFXSpawnLocation | null;
	spawnRocketMuzzle(position: Vec3, forward: Vec3): void;
	spawnRocketExplosion(position: Vec3, normal: Vec3): void;
	triggerRocketShockwave(position: Vec3): void;
	updateLaserBeam(start: Vec3, end: Vec3): void;
	silenceLaserBeam(): void;
	updateLaserImpact(position: Vec3, normal: Vec3): void;
	pauseLaserImpact(): void;
	attachDroneTendrils(position: Vec3): TimelineFXEffect | null;
	detachDroneEffect(effect: TimelineFXEffect | null): void;
	updateDroneTendrils(effect: TimelineFXEffect | null, position: Vec3): void;
	spawnDroneStrike(from: Vec3, to: Vec3): void;
	beginDroneSpawnIn(position: Vec3): { effect: TimelineFXEffect | null; hasBookmark: boolean };
	checkDroneSpawnPending(effect: TimelineFXEffect): { bookmarkHit: boolean; expired: boolean };
	spawnDroneExplosion(position: Vec3, skipFallbackExplosion: boolean): { hasBotExplosion: boolean };
}

interface ProjectileStepResult {
	impactPosition: Vec3;
	hitPosition: Vec3;
	hitNormal: Vec3;
	hitDroneIndex: number;
	keep: boolean;
	hit: boolean;
}

const TWO_PI = Math.PI * 2;

export function selectWeapon(game: GameState, tfx: FpsEffectsBridge | null, type: WeaponType): void {
	const nextType = type >= 0 && type < WeaponType.Count ? type : WeaponType.MachineGun;
	const prevType = game.player.currentWeaponType;
	if (prevType !== nextType) {
		game.weaponModels[prevType].weaponRecoil = 0;
		game.weaponModels[prevType].weaponRecoilTarget = 0;
		if (tfx && tfx.isInitialised()) {
			tfx.clearMuzzleFlashes();
		}
	}
	const spec = getWeaponSpec(nextType);
	game.player.currentWeaponType = nextType;
	game.player.fireIntervalUs = spec.fireIntervalUs;
	if (!game.player.shooting) {
		game.player.fireRateTrackerUs = spec.fireIntervalUs;
	}
}

export function cycleWeapon(game: GameState, tfx: FpsEffectsBridge | null, step: number): void {
	if (step === 0) return;
	const count = WeaponType.Count;
	let next = (game.player.currentWeaponType + step) % count;
	if (next < 0) next += count;
	selectWeapon(game, tfx, next as WeaponType);
}

export function getWeaponRecoilTransform(game: GameState): { kickback: number; lift: number; pitch: number } {
	const model = game.weaponModels[game.player.currentWeaponType];
	return {
		kickback: model.weaponRecoil * 0.055,
		lift: model.weaponRecoil * 0.010,
		pitch: model.weaponRecoil * radians(6)
	};
}

export function getWeaponViewmodelMuzzle(game: GameState): { position: Vec3; forward: Vec3 } {
	const model = game.weaponModels[game.player.currentWeaponType];
	const { right, up, forward } = getCameraBasis(game.camera);
	const { kickback, lift, pitch } = getWeaponRecoilTransform(game);

	const pitchCos = Math.cos(pitch);
	const pitchSin = Math.sin(pitch);
	const muzzleX = model.weaponMuzzleOffset.x;
	const muzzleY = model.weaponMuzzleOffset.y * pitchCos - model.weaponMuzzleOffset.z * pitchSin;
	const muzzleZ = model.weaponMuzzleOffset.y * pitchSin + model.weaponMuzzleOffset.z * pitchCos;

	const offsetRight = model.weaponOffset.x + muzzleX;
	const offsetUp = model.weaponOffset.y + lift + muzzleY;
	const offsetForward = model.weaponOffset.z - kickback - muzzleZ;
	const position = addVec3(
		addVec3(scaleVec3(right, offsetRight), scaleVec3(up, offsetUp)),
		scaleVec3(forward, offsetForward)
	);

	const yawCos = Math.cos(model.weaponYaw);
	const yawSin = Math.sin(model.weaponYaw);
	const barrelForward = addVec3(
		addVec3(scaleVec3(right, -yawSin), scaleVec3(up, yawCos * pitchSin)),
		scaleVec3(forward, yawCos * pitchCos)
	);

	return { position, forward: barrelForward };
}

export function getWeaponMuzzlePosition(game: GameState): Vec3 {
	const { right, up, forward } = getCameraBasis(game.camera);
	const { kickback, lift, pitch } = getWeaponRecoilTransform(game);
	const model = game.weaponModels[game.player.currentWeaponType];

	const pitchCos = Math.cos(pitch);
	const pitchSin = Math.sin(pitch);
	const muzzleX = model.weaponMuzzleOffset.x;
	const muzzleY = model.weaponMuzzleOffset.y * pitchCos - model.weaponMuzzleOffset.z * pitchSin;
	const muzzleZ = model.weaponMuzzleOffset.y * pitchSin + model.weaponMuzzleOffset.z * pitchCos;

	const fovRatio = model.weaponFov > 0 ? Math.tan(game.camera.fov * 0.5) / Math.tan(model.weaponFov * 0.5) : 1;
	const offsetRight = (model.weaponOffset.x + muzzleX) * fovRatio;
	const offsetUp = (model.weaponOffset.y + lift + muzzleY) * fovRatio;
	const offsetForward = model.weaponOffset.z - kickback - muzzleZ;

	return addVec3(
		game.camera.position,
		addVec3(
			addVec3(scaleVec3(right, offsetRight), scaleVec3(up, offsetUp)),
			scaleVec3(forward, offsetForward)
		)
	);
}

export function getMuzzleFlashLightPosition(game: GameState): Vec3 {
	const { right, up, forward } = getCameraBasis(game.camera);
	let target = getWeaponMuzzlePosition(game);
	target = addVec3(target, scaleVec3(forward, 0.12));
	target = addVec3(target, scaleVec3(up, 0.04));
	target = addVec3(target, scaleVec3(right, -0.02));

	const offset = subVec3(target, game.camera.position);
	const targetDistSq = lengthSqVec3(offset);
	if (targetDistSq > 1e-6) {
		const hit = hitScan(game, game.camera.position, offset);
		if (hit) {
			const hitDistSq = lengthSqVec3(subVec3(hit.position, game.camera.position));
			const margin = 0.15;
			const limit = Math.sqrt(targetDistSq) + margin;
			if (hitDistSq < limit * limit) {
				target = addVec3(hit.position, scaleVec3(hit.normal, margin));
			}
		}
	}
	return target;
}

export function addPointLight(
	game: GameState,
	position: Vec3,
	color: Vec3,
	intensity: number,
	radius: number,
	lifetimeMs: number,
	flags: number
): void {
	const isSteady = (flags & PointLightFlags.Steady) !== 0;
	if (intensity <= 0 || radius <= 0 || (!isSteady && lifetimeMs <= 0)) return;

	let slot = -1;
	if ((flags & PointLightFlags.FollowMuzzle) !== 0) {
		for (let i = 0; i < game.pointLights.length; i++) {
			if ((game.pointLights[i].flags & PointLightFlags.FollowMuzzle) !== 0) {
				slot = i;
				break;
			}
		}
	}
	if (slot < 0) {
		if (game.pointLights.length < MAX_POINT_LIGHTS) {
			slot = game.pointLights.length;
			game.pointLights.push({
				position: cloneVec3(position),
				color: cloneVec3(color),
				intensity,
				radius,
				ageMs: 0,
				lifetimeMs,
				flags
			});
			return;
		}
		let bestProgress = -1;
		for (let i = 0; i < game.pointLights.length; i++) {
			if ((game.pointLights[i].flags & (PointLightFlags.FollowMuzzle | PointLightFlags.Steady)) !== 0) continue;
			const progress = game.pointLights[i].ageMs / game.pointLights[i].lifetimeMs;
			if (progress > bestProgress) {
				bestProgress = progress;
				slot = i;
			}
		}
		if (slot < 0) slot = 0;
	}

	const light = game.pointLights[slot];
	light.position = cloneVec3(position);
	light.color = cloneVec3(color);
	light.intensity = intensity;
	light.radius = radius;
	light.ageMs = 0;
	light.lifetimeMs = lifetimeMs;
	light.flags = flags;
}

export function updatePointLights(game: GameState, deltaMs: number): void {
	let writeIndex = 0;
	for (let i = 0; i < game.pointLights.length; i++) {
		const light = game.pointLights[i];
		if ((light.flags & PointLightFlags.Steady) !== 0) continue;
		light.ageMs += deltaMs;
		if (light.ageMs >= light.lifetimeMs) continue;
		game.pointLights[writeIndex++] = light;
	}
	game.pointLights.length = writeIndex;
}

//Target Drones
export function initialiseDrones(game: GameState): void {
	game.drones.length = 0;
	game.pendingDroneSpawns.length = 0;
	game.droneMode = DroneMode.StormOrbit;
	game.droneAggroTimerMs = 0;
	game.dronesEnabled = true;
	game.dronesDestroyed = 0;
	game.droneSpawnTimerMs = DRONE_FIRST_SPAWN_DELAY_MS;
}

export function setDronesEnabled(game: GameState, tfx: FpsEffectsBridge | null, enabled: boolean): void {
	game.dronesEnabled = enabled;
	if (!enabled) {
		for (const drone of game.drones) {
			tfx?.detachDroneEffect(drone.tendrilsEffect);
			drone.tendrilsEffect = null;
		}
		game.drones.length = 0;
		game.droneMode = DroneMode.StormOrbit;
		game.droneAggroTimerMs = 0;
		for (const pending of game.pendingDroneSpawns) {
			tfx?.detachDroneEffect(pending.effect);
		}
		game.pendingDroneSpawns.length = 0;
	} else if (game.droneSpawnTimerMs > 400) {
		game.droneSpawnTimerMs = 400;
	}
}

function closestPointOnMapBlock(game: GameState, gridX: number, gridY: number, gridZ: number, block: MapBlock, point: Vec3): Vec3 {
	const cellCenterX = game.mapOrigin.x + gridX + 0.5;
	const cellCenterZ = game.mapOrigin.z + gridZ + 0.5;
	const cellMinY = game.mapOrigin.y + gridY;
	const cellMaxY = cellMinY + mapBlockHeight(block.type);
	const closestY = clamp(point.y, cellMinY, cellMaxY);

	const rotSteps = block.type === MapBlockType.Full ? block.rotationSteps : 0;
	let [localX, localZ] = worldToTileLocalXZ(point.x - cellCenterX, point.z - cellCenterZ, rotSteps);
	localX = clamp(localX, -0.5, 0.5);
	localZ = clamp(localZ, -0.5, 0.5);

	if (mapBlockIsCurved(block)) {
		switch (block.shape) {
			case BlockTileShape.Isolated: {
				const rSq = localX * localX + localZ * localZ;
				if (rSq > 0.25) {
					const scale = 0.5 / Math.sqrt(rSq);
					localX *= scale;
					localZ *= scale;
				}
				break;
			}
			case BlockTileShape.EndCap: {
				if (localZ < 0) {
					const rSq = localX * localX + localZ * localZ;
					if (rSq > 0.25) {
						const scale = 0.5 / Math.sqrt(rSq);
						localX *= scale;
						localZ *= scale;
					}
				}
				break;
			}
			case BlockTileShape.Corner: {
				const dx = localX - 0.5;
				const dz = localZ - 0.5;
				const rSq = dx * dx + dz * dz;
				if (rSq > 1) {
					const scale = 1 / Math.sqrt(rSq);
					localX = 0.5 + dx * scale;
					localZ = 0.5 + dz * scale;
				}
				break;
			}
			default:
				break;
		}
	}

	const [worldOffX, worldOffZ] = tileLocalToWorldXZ(localX, localZ, rotSteps);
	return vec3(cellCenterX + worldOffX, closestY, cellCenterZ + worldOffZ);
}

function resolveDroneArenaCollision(game: GameState, drone: DroneState): boolean {
	let impacted = false;
	const minY = game.player.groundLevel + drone.radius + (drone.dying ? 0 : 0.06);
	if (drone.position.y < minY) {
		drone.position.y = minY;
		if (drone.velocity.y < 0) {
			drone.velocity.y = -drone.velocity.y * 0.35;
		}
		impacted = true;
	}

	const minGX = Math.max(0, worldToGrid(drone.position.x - drone.radius, game.mapOrigin.x));
	const maxGX = Math.min(MAP_WIDTH - 1, worldToGrid(drone.position.x + drone.radius, game.mapOrigin.x));
	const minGY = Math.max(0, worldToGrid(drone.position.y - drone.radius, game.mapOrigin.y));
	const maxGY = Math.min(MAP_HEIGHT - 1, worldToGrid(drone.position.y + drone.radius, game.mapOrigin.y));
	const minGZ = Math.max(0, worldToGrid(drone.position.z - drone.radius, game.mapOrigin.z));
	const maxGZ = Math.min(MAP_DEPTH - 1, worldToGrid(drone.position.z + drone.radius, game.mapOrigin.z));
	const radiusSq = drone.radius * drone.radius;

	for (let gy = minGY; gy <= maxGY; gy++) {
		for (let gz = minGZ; gz <= maxGZ; gz++) {
			for (let gx = minGX; gx <= maxGX; gx++) {
				const block = mapBlockAt(game, gx, gy, gz);
				if (block.type !== MapBlockType.Full && block.type !== MapBlockType.Half) continue;
				const closest = closestPointOnMapBlock(game, gx, gy, gz, block, drone.position);
				const delta = subVec3(drone.position, closest);
				const distSq = lengthSqVec3(delta);
				if (distSq >= radiusSq) continue;

				let normal = vec3(0, 1, 0);
				let penetration = drone.radius;
				if (distSq > 1e-8) {
					const dist = Math.sqrt(distSq);
					normal = scaleVec3(delta, 1 / dist);
					penetration = drone.radius - dist;
				}
				drone.position = addVec3(drone.position, scaleVec3(normal, penetration));
				const inwardSpeed = dotVec3(drone.velocity, normal);
				if (inwardSpeed < 0) {
					drone.velocity = subVec3(drone.velocity, scaleVec3(normal, inwardSpeed * 1.35));
				}
				impacted = true;
			}
		}
	}
	return impacted;
}

function dronePlayerFocus(game: GameState): Vec3 {
	return vec3(
		game.player.newPosition.x,
		game.player.newPosition.y + game.player.eyeHeight + 0.30,
		game.player.newPosition.z
	);
}

function randomiseDroneStormOrbit(drone: DroneState): void {
	drone.stormOrbitRadius = randomRange(DRONE_STORM_ORBIT_MIN_RADIUS, DRONE_STORM_ORBIT_MAX_RADIUS);
	drone.stormHeightOffset = randomRange(DRONE_STORM_ORBIT_MIN_Y_OFFSET, DRONE_STORM_ORBIT_MAX_Y_OFFSET);
	drone.stormOrbitSpeed = randomRange(DRONE_STORM_ORBIT_MIN_SPEED, DRONE_STORM_ORBIT_MAX_SPEED);
}

function randomiseDronePlayerOrbit(drone: DroneState): void {
	drone.preferredDistance = randomRange(3.6, 6.8);
	drone.preferredHeight = randomRange(1.25, 3.35);
}

function chooseDroneOrbitDirection(position: Vec3, velocity: Vec3, target: Vec3): number {
	const dx = target.x - position.x;
	const dz = target.z - position.z;
	const horiz = Math.hypot(dx, dz);
	if (horiz > 1e-4) {
		const tx = -dz / horiz;
		const tz = dx / horiz;
		const tangential = velocity.x * tx + velocity.z * tz;
		if (Math.abs(tangential) > 0.35) {
			return tangential >= 0 ? 1 : -1;
		}
	}
	return Math.random() < 0.5 ? -1 : 1;
}

function setDronesMode(game: GameState, mode: DroneMode): void {
	if (game.droneMode === mode) return;
	game.droneMode = mode;
	const focus = dronePlayerFocus(game);
	for (const drone of game.drones) {
		if (drone.dying) continue;
		drone.sightBlockedMs = 0;
		drone.climbHoldMs = 0;
		drone.climbHeightOffset = 0;
		if (mode === DroneMode.StormOrbit) {
			randomiseDroneStormOrbit(drone);
			drone.orbitDirection = chooseDroneOrbitDirection(drone.position, drone.velocity, game.storm.eyePosition);
		} else {
			randomiseDronePlayerOrbit(drone);
			drone.orbitDirection = chooseDroneOrbitDirection(drone.position, drone.velocity, focus);
		}
	}
}

function triggerDroneAggro(game: GameState): void {
	game.droneAggroTimerMs = DRONE_AGGRO_COOLDOWN_MS;
	setDronesMode(game, DroneMode.Aggro);
}

function droneHasLineOfSightToPoint(game: GameState, origin: Vec3, target: Vec3): boolean {
	const delta = subVec3(target, origin);
	const distSq = lengthSqVec3(delta);
	if (distSq < 1e-6) return true;
	const dist = Math.sqrt(distSq);
	const dir = scaleVec3(delta, 1 / dist);
	return hitScanBlocks(game, origin, dir, dist) === null;
}

function hasOverheadBlockAt(game: GameState, worldX: number, worldY: number, worldZ: number, droneRadius: number): boolean {
	const directRadius = droneRadius * 0.85;
	const directRadiusSq = directRadius * directRadius;
	const overhangRadius = droneRadius + 0.35;
	const overhangRadiusSq = overhangRadius * overhangRadius;

	let minGX = worldToGrid(worldX - overhangRadius, game.mapOrigin.x);
	let maxGX = worldToGrid(worldX + overhangRadius, game.mapOrigin.x);
	let minGY = worldToGrid(worldY, game.mapOrigin.y) + 1;
	let minGZ = worldToGrid(worldZ - overhangRadius, game.mapOrigin.z);
	let maxGZ = worldToGrid(worldZ + overhangRadius, game.mapOrigin.z);
	if (minGY >= MAP_HEIGHT || maxGX < 0 || minGX >= MAP_WIDTH || maxGZ < 0 || minGZ >= MAP_DEPTH) return false;
	minGY = Math.max(0, minGY);
	minGX = Math.max(0, minGX);
	maxGX = Math.min(MAP_WIDTH - 1, maxGX);
	minGZ = Math.max(0, minGZ);
	maxGZ = Math.min(MAP_DEPTH - 1, maxGZ);

	for (let gy = minGY; gy < MAP_HEIGHT; gy++) {
		const cellMinY = game.mapOrigin.y + gy;
		for (let gz = minGZ; gz <= maxGZ; gz++) {
			for (let gx = minGX; gx <= maxGX; gx++) {
				const block = mapBlockAt(game, gx, gy, gz);
				if (block.type !== MapBlockType.Full && block.type !== MapBlockType.Half) continue;
				const isOverhang = !mapCellIsSolid(game, gx, gy - 1, gz);
				const limitSq = isOverhang ? overhangRadiusSq : directRadiusSq;
				const closest = closestPointOnMapBlock(game, gx, gy, gz, block, vec3(worldX, cellMinY, worldZ));
				const dx = worldX - closest.x;
				const dz = worldZ - closest.z;
				if (dx * dx + dz * dz < limitSq) return true;
			}
		}
	}
	return false;
}

const ESCAPE_OFFSETS: readonly [number, number][] = [
	[1, 0], [-1, 0], [0, 1], [0, -1],
	[1, 1], [1, -1], [-1, 1], [-1, -1]
];

function findOverheadEscapeDirection(game: GameState, drone: DroneState, preferredDirection: Vec3): Vec3 {
	const baseX = worldToGrid(drone.position.x, game.mapOrigin.x);
	const baseY = Math.max(0, worldToGrid(drone.position.y, game.mapOrigin.y));
	const baseZ = worldToGrid(drone.position.z, game.mapOrigin.z);

	let bestDirection = preferredDirection;
	let bestScore = -1e30;
	for (let radius = 1; radius <= 3; radius++) {
		let foundAtRadius = false;
		for (const [stepX, stepZ] of ESCAPE_OFFSETS) {
			const tx = baseX + stepX * radius;
			const tz = baseZ + stepZ * radius;
			if (tx < 1 || tx >= MAP_WIDTH - 1 || tz < 1 || tz >= MAP_DEPTH - 1) continue;
			if (mapCellIsSolid(game, tx, baseY, tz)) continue;

			const targetWX = game.mapOrigin.x + tx + 0.5;
			const targetWZ = game.mapOrigin.z + tz + 0.5;
			if (hasOverheadBlockAt(game, targetWX, drone.position.y, targetWZ, drone.radius)) continue;

			let pathBlocked = false;
			for (let s = 1; s < radius; s++) {
				if (mapCellIsSolid(game, baseX + stepX * s, baseY, baseZ + stepZ * s)) {
					pathBlocked = true;
					break;
				}
			}
			if (pathBlocked) continue;

			const dx = targetWX - drone.position.x;
			const dz = targetWZ - drone.position.z;
			const distSq = dx * dx + dz * dz;
			if (distSq < 1e-6) continue;
			const dist = Math.sqrt(distSq);
			const ux = dx / dist;
			const uz = dz / dist;

			const score = -dist + (ux * preferredDirection.x + uz * preferredDirection.z) * 0.75;
			if (!foundAtRadius || score > bestScore) {
				foundAtRadius = true;
				bestScore = score;
				bestDirection = vec3(ux, 0, uz);
			}
		}
		if (foundAtRadius) return bestDirection;
	}
	return bestDirection;
}

function computeDroneDesiredVelocity(
	game: GameState,
	drone: DroneState,
	playerFocus: Vec3,
	seekLineOfSight: boolean,
	hasOverhead: boolean,
	overheadEscape: Vec3
): { velocity: Vec3; maxSpeed: number } {
	if (game.droneMode === DroneMode.StormOrbit) {
		const toStormX = game.storm.eyePosition.x - drone.position.x;
		const toStormZ = game.storm.eyePosition.z - drone.position.z;
		const horiz = Math.hypot(toStormX, toStormZ);
		const dirX = horiz > 1e-4 ? toStormX / horiz : Math.cos(drone.stormWeavePhase);
		const dirZ = horiz > 1e-4 ? toStormZ / horiz : Math.sin(drone.stormWeavePhase);
		const tanX = -dirZ;
		const tanZ = dirX;

		const targetRadius = Math.max(2.4, drone.stormOrbitRadius + Math.cos(drone.stormWeavePhase) * 0.85);
		const radialSpeed = clamp((horiz - targetRadius) * 0.9, -DRONE_STORM_CRUISE_SPEED, DRONE_STORM_CRUISE_SPEED);
		const orbitSpeed = drone.stormOrbitSpeed * drone.orbitDirection;

		const minStormHeight = game.player.groundLevel + 3.5;
		const targetHeight = Math.max(minStormHeight, game.storm.eyePosition.y + drone.stormHeightOffset + Math.sin(drone.stormWeavePhase) * 0.65);
		const verticalSpeed = clamp((targetHeight - drone.position.y) * 1.8, -2.8, 3.0);

		return {
			velocity: vec3(dirX * radialSpeed + tanX * orbitSpeed, verticalSpeed, dirZ * radialSpeed + tanZ * orbitSpeed),
			maxSpeed: DRONE_STORM_CRUISE_SPEED * 1.25
		};
	}

	const toPlayer = subVec3(playerFocus, drone.position);
	const horiz = Math.hypot(toPlayer.x, toPlayer.z);
	const dirX = horiz > 1e-4 ? toPlayer.x / horiz : 1;
	const dirZ = horiz > 1e-4 ? toPlayer.z / horiz : 0;

	const radialSpeed = clamp((horiz - drone.preferredDistance) * 0.85, -2.0, DRONE_CRUISE_SPEED);
	const orbitSpeed = (seekLineOfSight ? 2.1 : 1.65) * drone.orbitDirection;
	const tanX = -dirZ;
	const tanZ = dirX;
	let horizX = dirX * radialSpeed + tanX * orbitSpeed;
	let horizZ = dirZ * radialSpeed + tanZ * orbitSpeed;

	let targetHeight = Math.max(
		game.player.groundLevel + drone.preferredHeight + Math.sin(drone.bobPhase) * 0.28,
		game.player.newPosition.y + 0.95
	);
	targetHeight += drone.climbHeightOffset;
	const maxHeight = drone.climbHeightOffset > 0
		? game.mapOrigin.y + MAP_HEIGHT + 0.5
		: game.mapOrigin.y + MAP_HEIGHT - 0.35;
	targetHeight = Math.min(targetHeight, maxHeight);

	const maxUpSpeed = seekLineOfSight ? 2.6 : 2.2;
	let verticalSpeed = clamp((targetHeight - drone.position.y) * 2.0, -2.6, maxUpSpeed);

	if (seekLineOfSight && hasOverhead) {
		horizX = overheadEscape.x * DRONE_CRUISE_SPEED;
		horizZ = overheadEscape.z * DRONE_CRUISE_SPEED;
		if (verticalSpeed > 0) verticalSpeed = 0;
	}

	return {
		velocity: vec3(horizX, verticalSpeed, horizZ),
		maxSpeed: DRONE_CRUISE_SPEED * 1.25
	};
}

function spawnDroneAtPosition(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	position: Vec3,
	azimuth: number,
	spawnedFromEffect: boolean
): void {
	if (game.drones.length >= MAX_DRONES) return;

	const orbitDirection = Math.random() < 0.5 ? -1 : 1;
	let rotation: Vec3;
	if (game.droneMode === DroneMode.StormOrbit) {
		const tx = Math.sin(azimuth) * orbitDirection;
		const tz = -Math.cos(azimuth) * orbitDirection;
		rotation = vec3(0, Math.atan2(-tx, -tz), 0);
	} else {
		const toPlayer = subVec3(dronePlayerFocus(game), position);
		const horiz = Math.hypot(toPlayer.x, toPlayer.z);
		rotation = vec3(0, Math.atan2(-toPlayer.x, -toPlayer.z), clamp(Math.atan2(-toPlayer.y, Math.max(horiz, 0.1)), -0.6, 0.6));
	}

	const drone: DroneState = {
		oldPosition: cloneVec3(position),
		position: cloneVec3(position),
		velocity: vec3(0, 0, 0),
		oldRotation: cloneVec3(rotation),
		rotation,
		bobPhase: randomRange(0, TWO_PI),
		stormWeavePhase: randomRange(0, TWO_PI),
		orbitDirection,
		preferredDistance: 5.0,
		preferredHeight: 2.0,
		stormOrbitRadius: 5.0,
		stormHeightOffset: 0.5,
		stormOrbitSpeed: 3.0,
		health: DRONE_MAX_HEALTH,
		maxHealth: DRONE_MAX_HEALTH,
		radius: DRONE_COLLISION_RADIUS,
		hitFlashMs: 0,
		ageMs: 0,
		dyingMs: 0,
		sightBlockedMs: 0,
		climbHoldMs: 0,
		climbHeightOffset: 0,
		tumbleRates: vec3(0, 0, 0),
		tendrilsEffect: null,
		dying: false
	};
	randomiseDronePlayerOrbit(drone);
	randomiseDroneStormOrbit(drone);
	drone.tendrilsEffect = tfx?.attachDroneTendrils(drone.position) ?? null;
	game.drones.push(drone);

	tfx?.spawnDroneStrike(drone.position, game.storm.eyePosition);
	audio?.playSoundAtPosition(AudioSoundType.BotSpawn, drone.position);
	if (game.storm.lightFlashMs < 300) {
		game.storm.lightFlashMs = 300;
	}
	if (spawnedFromEffect) {
		addPointLight(game, drone.position, vec3(0.35, 0.55, 1.0), 12, 5, 260, PointLightFlags.None);
	} else {
		tfx?.spawnSparks(drone.position, vec3(0, -1, 0), false);
		addPointLight(game, drone.position, game.storm.lightColor, 10, 4, 220, PointLightFlags.None);
	}
}

function beginDroneSpawnFromStormEye(game: GameState, tfx: FpsEffectsBridge | null, audio: FpsAudioBridge | null): void {
	if (game.drones.length + game.pendingDroneSpawns.length >= MAX_DRONES) return;

	const minRSq = DRONE_SPAWN_MIN_RADIUS * DRONE_SPAWN_MIN_RADIUS;
	const maxRSq = DRONE_SPAWN_MAX_RADIUS * DRONE_SPAWN_MAX_RADIUS;
	const minSepSq = 1.8 * 1.8;
	let azimuth = 0;
	let position = cloneVec3(game.storm.eyePosition);

	for (let attempt = 0; attempt < 4; attempt++) {
		azimuth = randomRange(0, TWO_PI);
		const radius = Math.sqrt(randomRange(minRSq, maxRSq));
		const yOff = randomRange(DRONE_SPAWN_MIN_Y_OFFSET, DRONE_SPAWN_MAX_Y_OFFSET);
		position = vec3(
			game.storm.eyePosition.x + Math.cos(azimuth) * radius,
			game.storm.eyePosition.y + yOff,
			game.storm.eyePosition.z + Math.sin(azimuth) * radius
		);
		let clear = true;
		for (const pending of game.pendingDroneSpawns) {
			if (lengthSqVec3(subVec3(position, pending.position)) < minSepSq) {
				clear = false;
				break;
			}
		}
		if (clear) break;
	}

	if (tfx && tfx.isInitialised()) {
		const { effect, hasBookmark } = tfx.beginDroneSpawnIn(position);
		if (effect) {
			if (hasBookmark) {
				audio?.playSoundAtPosition(AudioSoundType.BotSpawnBuildup, position);
				game.pendingDroneSpawns.push({ position, azimuth, effect });
				return;
			}
			spawnDroneAtPosition(game, tfx, audio, position, azimuth, true);
			return;
		}
	}

	spawnDroneAtPosition(game, tfx, audio, position, azimuth, false);
}

function destroyDrone(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	droneIndex: number,
	skipFallbackExplosion: boolean
): void {
	if (droneIndex < 0 || droneIndex >= game.drones.length) return;
	const destroyed = game.drones[droneIndex];
	tfx?.detachDroneEffect(destroyed.tendrilsEffect);
	destroyed.tendrilsEffect = null;
	audio?.playSoundAtPosition(AudioSoundType.BotExplode, destroyed.position);

	let hasBotExplosion = false;
	if (tfx && tfx.isInitialised()) {
		hasBotExplosion = tfx.spawnDroneExplosion(destroyed.position, skipFallbackExplosion).hasBotExplosion;
		if (!skipFallbackExplosion) {
			tfx.triggerRocketShockwave(destroyed.position);
		}
	}

	if (!skipFallbackExplosion) {
		const explosionLightColor = hasBotExplosion ? vec3(0.45, 0.85, 1.0) : getWeaponSpec(WeaponType.Rocket).impactLightColor;
		addPointLight(
			game,
			destroyed.position,
			explosionLightColor,
			game.impactLightIntensity * 1.15,
			game.impactLightRadius * 1.15,
			260,
			PointLightFlags.None
		);
	}

	game.dronesDestroyed++;
	const lastIndex = game.drones.length - 1;
	if (droneIndex !== lastIndex) {
		game.drones[droneIndex] = game.drones[lastIndex];
	}
	game.drones.pop();
}

function damageDrone(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	droneIndex: number,
	damage: number,
	knockback: Vec3,
	skipFallbackExplosion: boolean
): void {
	if (droneIndex < 0 || droneIndex >= game.drones.length || damage <= 0) return;
	triggerDroneAggro(game);
	const drone = game.drones[droneIndex];
	drone.health -= damage;
	drone.hitFlashMs = DRONE_HIT_FLASH_MS;
	drone.velocity = addVec3(drone.velocity, knockback);

	if (drone.health <= 0) {
		if (drone.dying || drone.health <= DRONE_OVERKILL_INSTANT_HEALTH) {
			destroyDrone(game, tfx, audio, droneIndex, skipFallbackExplosion);
			return;
		}
		drone.dying = true;
		drone.dyingMs = DRONE_DYING_DURATION_MS;
		drone.tumbleRates = vec3(
			randomRange(5, 10) * (Math.random() < 0.5 ? -1 : 1),
			randomRange(6, 12) * drone.orbitDirection,
			randomRange(4, 8)
		);
	}
}

function hitScanDrones(
	game: GameState,
	rayOrigin: Vec3,
	unitDirection: Vec3,
	maxDistance: number,
	radiusPadding: number
): { droneIndex: number; position: Vec3; normal: Vec3 } | null {
	let bestIndex = -1;
	let bestDistance = maxDistance;
	let bestPosition = vec3();
	let bestNormal = vec3(0, 1, 0);

	for (let i = 0; i < game.drones.length; i++) {
		const drone = game.drones[i];
		const radius = drone.radius + radiusPadding;
		const radiusSq = radius * radius;
		const offset = subVec3(drone.position, rayOrigin);
		const offsetLenSq = lengthSqVec3(offset);
		if (offsetLenSq <= radiusSq) {
			bestIndex = i;
			bestDistance = 0;
			bestPosition = cloneVec3(rayOrigin);
			bestNormal = scaleVec3(unitDirection, -1);
			break;
		}
		const projection = dotVec3(offset, unitDirection);
		if (projection < 0) continue;
		const perpSq = offsetLenSq - projection * projection;
		if (perpSq > radiusSq) continue;
		const hitDist = projection - Math.sqrt(radiusSq - perpSq);
		if (hitDist < 0 || hitDist >= bestDistance) continue;

		bestIndex = i;
		bestDistance = hitDist;
		bestPosition = addVec3(rayOrigin, scaleVec3(unitDirection, hitDist));
		const delta = subVec3(bestPosition, drone.position);
		const deltaLenSq = lengthSqVec3(delta);
		bestNormal = deltaLenSq > 1e-8 ? scaleVec3(delta, 1 / Math.sqrt(deltaLenSq)) : scaleVec3(unitDirection, -1);
	}

	if (bestIndex < 0) return null;
	return { droneIndex: bestIndex, position: bestPosition, normal: bestNormal };
}

function hitScanWorldAndDrones(
	game: GameState,
	rayOrigin: Vec3,
	rayDirection: Vec3,
	radiusPadding: number
): { position: Vec3; normal: Vec3; droneIndex: number } | null {
	const dirLenSq = lengthSqVec3(rayDirection);
	if (dirLenSq < 1e-12) return null;
	const unitDir = scaleVec3(rayDirection, 1 / Math.sqrt(dirLenSq));

	const worldHit = hitScan(game, rayOrigin, unitDir);
	const maxDroneDistance = worldHit ? Math.sqrt(lengthSqVec3(subVec3(worldHit.position, rayOrigin))) : 1000;

	const droneHit = hitScanDrones(game, rayOrigin, unitDir, maxDroneDistance, radiusPadding);
	if (droneHit) {
		return droneHit;
	}
	if (!worldHit) return null;
	return { position: worldHit.position, normal: worldHit.normal, droneIndex: -1 };
}

function applyRocketDamageToDrones(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	explosionPos: Vec3,
	rocketHeading: Vec3,
	directDroneIndex: number
): void {
	for (let i = game.drones.length - 1; i >= 0; i--) {
		const drone = game.drones[i];
		if (i === directDroneIndex) {
			damageDrone(game, tfx, audio, i, DRONE_ROCKET_DIRECT_DAMAGE, scaleVec3(rocketHeading, DRONE_ROCKET_KNOCKBACK_SPEED), true);
			continue;
		}
		const delta = subVec3(drone.position, explosionPos);
		const centerDist = Math.sqrt(lengthSqVec3(delta));
		const surfaceDist = Math.max(0, centerDist - drone.radius);
		if (surfaceDist >= DRONE_ROCKET_SPLASH_RADIUS) continue;

		const direction = centerDist > 1e-5 ? scaleVec3(delta, 1 / centerDist) : vec3(0, 1, 0);
		if (surfaceDist > 0.05 && hitScanBlocks(game, explosionPos, direction, surfaceDist) !== null) {
			continue;
		}

		const falloff = 1 - surfaceDist / DRONE_ROCKET_SPLASH_RADIUS;
		const splashDamage = DRONE_ROCKET_SPLASH_DAMAGE * falloff;
		const splashKnockback = scaleVec3(direction, DRONE_ROCKET_KNOCKBACK_SPEED * falloff);
		splashKnockback.y += 1.6 * falloff;
		damageDrone(game, tfx, audio, i, splashDamage, splashKnockback, false);
	}
}

export function updateDrones(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	deltaSeconds: number
): void {
	const deltaMs = deltaSeconds * 1000;

	if (game.droneMode === DroneMode.Aggro) {
		game.droneAggroTimerMs -= deltaMs;
		if (game.droneAggroTimerMs <= 0) {
			game.droneAggroTimerMs = 0;
			setDronesMode(game, DroneMode.StormOrbit);
		}
	}

	if (game.dronesEnabled && game.drones.length + game.pendingDroneSpawns.length < DRONE_TARGET_COUNT) {
		game.droneSpawnTimerMs -= deltaMs;
		if (game.droneSpawnTimerMs <= 0) {
			beginDroneSpawnFromStormEye(game, tfx, audio);
			game.droneSpawnTimerMs = randomRange(DRONE_SPAWN_MIN_INTERVAL_MS, DRONE_SPAWN_MAX_INTERVAL_MS);
		}
	}

	const focus = dronePlayerFocus(game);
	const playerEye = vec3(
		game.player.newPosition.x,
		game.player.newPosition.y + game.player.eyeHeight,
		game.player.newPosition.z
	);
	const maxClimbHeight = game.mapOrigin.y + MAP_HEIGHT + 0.5;
	const arenaMinX = game.mapOrigin.x + 1.1;
	const arenaMaxX = game.mapOrigin.x + MAP_WIDTH - 1.1;
	const arenaMinZ = game.mapOrigin.z + 1.1;
	const arenaMaxZ = game.mapOrigin.z + MAP_DEPTH - 1.1;

	for (let i = game.drones.length - 1; i >= 0; i--) {
		const drone = game.drones[i];
		drone.oldPosition = cloneVec3(drone.position);
		drone.oldRotation = cloneVec3(drone.rotation);
		drone.ageMs += deltaMs;
		if (drone.hitFlashMs > 0) {
			drone.hitFlashMs = Math.max(0, drone.hitFlashMs - deltaMs);
		}

		if (drone.dying) {
			drone.dyingMs -= deltaMs;
			drone.velocity.y -= game.player.gravity * 0.85 * deltaSeconds;
			drone.position = addVec3(drone.position, scaleVec3(drone.velocity, deltaSeconds));
			drone.rotation.x = wrapAngleRadians(drone.rotation.x + drone.tumbleRates.x * deltaSeconds);
			drone.rotation.y = wrapAngleRadians(drone.rotation.y + drone.tumbleRates.y * deltaSeconds);
			drone.rotation.z = wrapAngleRadians(drone.rotation.z + drone.tumbleRates.z * deltaSeconds);

			const crashed = resolveDroneArenaCollision(game, drone);
			tfx?.updateDroneTendrils(drone.tendrilsEffect, drone.position);
			if (crashed || drone.dyingMs <= 0) {
				destroyDrone(game, tfx, audio, i, false);
			}
			continue;
		}

		drone.bobPhase = (drone.bobPhase + 2.3 * deltaSeconds) % TWO_PI;
		drone.stormWeavePhase = (drone.stormWeavePhase + 0.75 * deltaSeconds) % TWO_PI;

		const hoveringAfterSpawn = drone.ageMs < DRONE_SPAWN_HOVER_MS;
		let desiredVelocity = vec3(0, 0, 0);

		if (!hoveringAfterSpawn) {
			let seekLineOfSight = false;
			let hasOverhead = false;
			let overheadEscape = vec3(0, 0, 0);

			if (game.droneMode === DroneMode.Aggro) {
				const baseAggroHeight = Math.max(game.player.groundLevel + drone.preferredHeight, game.player.newPosition.y + 0.95);
				const maxClimbOffset = Math.max(0, maxClimbHeight - baseAggroHeight);

				if (!droneHasLineOfSightToPoint(game, drone.position, playerEye)) {
					drone.sightBlockedMs += deltaMs;
					if (drone.sightBlockedMs >= DRONE_CLIMB_DELAY_MS) {
						seekLineOfSight = true;
						drone.climbHoldMs = DRONE_CLIMB_HOLD_MS;
						hasOverhead = hasOverheadBlockAt(game, drone.position.x, drone.position.y, drone.position.z, drone.radius);
						if (hasOverhead) {
							const toPlayerX = focus.x - drone.position.x;
							const toPlayerZ = focus.z - drone.position.z;
							const horiz = Math.hypot(toPlayerX, toPlayerZ);
							const dirX = horiz > 1e-4 ? toPlayerX / horiz : 1;
							const dirZ = horiz > 1e-4 ? toPlayerZ / horiz : 0;
							let prefEsc = vec3(dirX - dirZ * drone.orbitDirection, 0, dirZ + dirX * drone.orbitDirection);
							const prefLen = Math.hypot(prefEsc.x, prefEsc.z);
							if (prefLen > 1e-6) prefEsc = scaleVec3(prefEsc, 1 / prefLen);
							overheadEscape = findOverheadEscapeDirection(game, drone, prefEsc);
							const tangentAlignment = (-dirZ * overheadEscape.x + dirX * overheadEscape.z) * drone.orbitDirection;
							if (tangentAlignment < -0.25) {
								drone.orbitDirection = -drone.orbitDirection;
							}
						} else {
							const curHeightOffset = drone.position.y - baseAggroHeight;
							if (curHeightOffset > drone.climbHeightOffset) {
								drone.climbHeightOffset = curHeightOffset;
							}
							drone.climbHeightOffset += DRONE_CLIMB_RISE_SPEED * deltaSeconds;
							const maxLeadOffset = Math.max(0, drone.position.y + 1.25 - baseAggroHeight);
							drone.climbHeightOffset = Math.min(drone.climbHeightOffset, maxLeadOffset, maxClimbOffset);
						}
					}
				} else {
					if (drone.sightBlockedMs >= DRONE_CLIMB_DELAY_MS && drone.climbHeightOffset > 0) {
						const clearOffset = Math.max(0, drone.position.y + 0.3 - baseAggroHeight);
						drone.climbHeightOffset = Math.min(drone.climbHeightOffset, clearOffset);
					}
					drone.sightBlockedMs = 0;
					if (drone.climbHoldMs > 0) {
						drone.climbHoldMs = Math.max(0, drone.climbHoldMs - deltaMs);
					} else if (drone.climbHeightOffset > 0) {
						drone.climbHeightOffset = Math.max(0, drone.climbHeightOffset - DRONE_CLIMB_FALL_SPEED * deltaSeconds);
					}
				}
			}

			const computed = computeDroneDesiredVelocity(game, drone, focus, seekLineOfSight, hasOverhead, overheadEscape);
			desiredVelocity = computed.velocity;
			const maxDesiredSpeed = computed.maxSpeed;

			//Separation from neighbouring drones
			for (let otherIdx = 0; otherIdx < game.drones.length; otherIdx++) {
				if (otherIdx === i) continue;
				const away = subVec3(drone.position, game.drones[otherIdx].position);
				const distSq = lengthSqVec3(away);
				const sepRadius = 2.0;
				if (distSq > 1e-6 && distSq < sepRadius * sepRadius) {
					const dist = Math.sqrt(distSq);
					const push = (1 - dist / sepRadius) * 3.2;
					desiredVelocity = addVec3(desiredVelocity, scaleVec3(away, push / dist));
				}
			}

			//Soft curved-block avoidance
			const avoidMargin = drone.radius + 0.75;
			const avoidRadiusSq = avoidMargin * avoidMargin;
			const minGX = Math.max(0, worldToGrid(drone.position.x - avoidMargin, game.mapOrigin.x));
			const maxGX = Math.min(MAP_WIDTH - 1, worldToGrid(drone.position.x + avoidMargin, game.mapOrigin.x));
			const minGY = Math.max(0, worldToGrid(drone.position.y - avoidMargin, game.mapOrigin.y));
			const maxGY = Math.min(MAP_HEIGHT - 1, worldToGrid(drone.position.y + avoidMargin, game.mapOrigin.y));
			const minGZ = Math.max(0, worldToGrid(drone.position.z - avoidMargin, game.mapOrigin.z));
			const maxGZ = Math.min(MAP_DEPTH - 1, worldToGrid(drone.position.z + avoidMargin, game.mapOrigin.z));

			for (let gy = minGY; gy <= maxGY; gy++) {
				for (let gz = minGZ; gz <= maxGZ; gz++) {
					for (let gx = minGX; gx <= maxGX; gx++) {
						const block = mapBlockAt(game, gx, gy, gz);
						if (block.type !== MapBlockType.Full && block.type !== MapBlockType.Half) continue;
						const closest = closestPointOnMapBlock(game, gx, gy, gz, block, drone.position);
						const away = subVec3(drone.position, closest);
						const distSq = lengthSqVec3(away);
						if (distSq >= avoidRadiusSq) continue;
						const dist = Math.sqrt(Math.max(distSq, 1e-6));
						const strength = (1 - dist / avoidMargin) * 4.5;
						desiredVelocity = addVec3(desiredVelocity, scaleVec3(away, strength / dist));
					}
				}
			}

			if (game.droneMode === DroneMode.Aggro) {
				if (drone.position.x < arenaMinX) desiredVelocity.x += (arenaMinX - drone.position.x) * 3;
				if (drone.position.x > arenaMaxX) desiredVelocity.x -= (drone.position.x - arenaMaxX) * 3;
				if (drone.position.z < arenaMinZ) desiredVelocity.z += (arenaMinZ - drone.position.z) * 3;
				if (drone.position.z > arenaMaxZ) desiredVelocity.z -= (drone.position.z - arenaMaxZ) * 3;
			}

			const desiredSpeedSq = lengthSqVec3(desiredVelocity);
			if (desiredSpeedSq > maxDesiredSpeed * maxDesiredSpeed) {
				desiredVelocity = scaleVec3(desiredVelocity, maxDesiredSpeed / Math.sqrt(desiredSpeedSq));
			}
		}

		let velDelta = subVec3(desiredVelocity, drone.velocity);
		const deltaLen = Math.sqrt(lengthSqVec3(velDelta));
		const maxStep = DRONE_STEER_ACCELERATION * deltaSeconds;
		if (deltaLen > maxStep && deltaLen > 1e-6) {
			velDelta = scaleVec3(velDelta, maxStep / deltaLen);
		}
		drone.velocity = addVec3(drone.velocity, velDelta);
		drone.position = addVec3(drone.position, scaleVec3(drone.velocity, deltaSeconds));
		resolveDroneArenaCollision(game, drone);

		let aimDelta = subVec3(focus, drone.position);
		if (game.droneMode === DroneMode.StormOrbit) {
			aimDelta = lengthSqVec3(drone.velocity) > 0.04 ? drone.velocity : desiredVelocity;
		}
		if (lengthSqVec3(aimDelta) > 1e-4) {
			const aimHoriz = Math.hypot(aimDelta.x, aimDelta.z);
			const targetYaw = Math.atan2(-aimDelta.x, -aimDelta.z);
			const targetPitch = clamp(Math.atan2(-aimDelta.y, Math.max(aimHoriz, 0.2)), -0.58, 0.58);
			const turnBlend = 1 - Math.exp(-6.5 * deltaSeconds);
			drone.rotation.x = 0;
			drone.rotation.y = wrapAngleRadians(drone.rotation.y + wrapAngleRadians(targetYaw - drone.rotation.y) * turnBlend);
			drone.rotation.z += (targetPitch - drone.rotation.z) * turnBlend;
		}

		tfx?.updateDroneTendrils(drone.tendrilsEffect, drone.position);
	}

	//Materialise pending bots on the frame their "Spawn In" effect crosses the "Spawn" bookmark
	for (let i = game.pendingDroneSpawns.length - 1; i >= 0; i--) {
		const pending = game.pendingDroneSpawns[i];
		const status = tfx && tfx.isInitialised()
			? tfx.checkDroneSpawnPending(pending.effect)
			: { bookmarkHit: false, expired: true };
		if (!status.bookmarkHit && !status.expired) continue;

		const last = game.pendingDroneSpawns.length - 1;
		if (i !== last) {
			game.pendingDroneSpawns[i] = game.pendingDroneSpawns[last];
		}
		game.pendingDroneSpawns.pop();

		if (status.bookmarkHit && game.dronesEnabled) {
			spawnDroneAtPosition(game, tfx, audio, pending.position, pending.azimuth, true);
		}
	}
}

export function getDroneTintSrgb(drone: DroneState): [number, number, number] {
	let red = 156;
	let green = 164;
	let blue = 178;
	if (drone.dying) {
		const flicker = 0.5 + 0.5 * Math.sin(drone.ageMs * 0.045);
		red = 235 + 20 * flicker;
		green = 110 + 50 * flicker;
		blue = 75 + 25 * flicker;
	} else if (drone.health <= drone.maxHealth * 0.45) {
		const pulse = 0.5 + 0.5 * Math.sin(drone.ageMs * 0.020);
		red = 156 + 64 * pulse;
		green = 164 - 44 * pulse;
		blue = 178 - 62 * pulse;
	}
	if (drone.hitFlashMs > 0) {
		const flash = clamp(drone.hitFlashMs / DRONE_HIT_FLASH_MS, 0, 1);
		red += (255 - red) * flash;
		green += (232 - green) * flash;
		blue += (196 - blue) * flash;
	}
	return [clamp(red / 255, 0, 1), clamp(green / 255, 0, 1), clamp(blue / 255, 0, 1)];
}

//Projectiles
function moveProjectile(
	game: GameState,
	projectile: WeaponProjectile,
	deltaSeconds: number,
	deltaMs: number
): ProjectileStepResult {
	const result: ProjectileStepResult = {
		impactPosition: vec3(),
		hitPosition: vec3(),
		hitNormal: vec3(0, 1, 0),
		hitDroneIndex: -1,
		keep: false,
		hit: false
	};

	projectile.oldPosition = cloneVec3(projectile.position);
	projectile.ageMs += deltaMs;
	if (projectile.ageMs > PROJECTILE_MAX_AGE_MS) {
		return result;
	}

	const stepDistance = projectile.velocity * deltaSeconds;
	const nextPosition = addVec3(projectile.position, scaleVec3(projectile.heading, stepDistance));
	let maxBlockDistance = stepDistance;
	const hitsFloor = nextPosition.y <= game.player.groundLevel;
	let floorDistance = 0;
	if (hitsFloor) {
		if (projectile.position.y > game.player.groundLevel && projectile.heading.y < -1e-7) {
			floorDistance = clamp((game.player.groundLevel - projectile.position.y) / projectile.heading.y, 0, stepDistance);
		}
		maxBlockDistance = floorDistance;
	}

	let worldHit = false;
	let worldHitDistance = stepDistance;
	let worldHitPos = vec3();
	let worldHitNormal = vec3(0, 1, 0);

	if (maxBlockDistance > 0) {
		const blockHit = hitScanBlocks(game, projectile.position, projectile.heading, maxBlockDistance);
		if (blockHit) {
			worldHit = true;
			worldHitPos = blockHit.position;
			worldHitNormal = blockHit.normal;
			worldHitDistance = Math.sqrt(lengthSqVec3(subVec3(worldHitPos, projectile.position)));
		} else if (hitsFloor) {
			worldHit = true;
			worldHitDistance = floorDistance;
			worldHitNormal = vec3(0, 1, 0);
			worldHitPos = addVec3(projectile.position, scaleVec3(projectile.heading, floorDistance));
			worldHitPos.y = game.player.groundLevel;
		}
	} else if (hitsFloor) {
		worldHit = true;
		worldHitDistance = 0;
		worldHitNormal = vec3(0, 1, 0);
		worldHitPos = vec3(projectile.position.x, game.player.groundLevel, projectile.position.z);
	}

	const padding = projectile.type === WeaponProjectileType.Rocket ? 0.10 : 0.08;
	const droneHit = hitScanDrones(game, projectile.position, projectile.heading, worldHitDistance, padding);
	if (droneHit) {
		result.hit = true;
		result.hitDroneIndex = droneHit.droneIndex;
		result.hitPosition = droneHit.position;
		result.hitNormal = droneHit.normal;
		result.impactPosition = addVec3(droneHit.position, scaleVec3(droneHit.normal, 0.01));
		return result;
	}

	if (worldHit) {
		result.hit = true;
		result.hitPosition = worldHitPos;
		result.hitNormal = worldHitNormal;
		result.impactPosition = addVec3(worldHitPos, scaleVec3(worldHitNormal, 0.01));
		return result;
	}

	projectile.position = nextPosition;
	projectile.spawnLocation?.setPosition(projectile.position.x, projectile.position.y, projectile.position.z);
	result.keep = true;
	return result;
}

function canExplosionReachPlayer(game: GameState, player: PlayerState, explosionPos: Vec3): boolean {
	const midY = player.newPosition.y + player.height * 0.5;
	const r = player.radius * 0.6;
	const samples: Vec3[] = [
		vec3(player.newPosition.x, midY, player.newPosition.z),
		vec3(player.newPosition.x + r, midY, player.newPosition.z + r),
		vec3(player.newPosition.x + r, midY, player.newPosition.z - r),
		vec3(player.newPosition.x - r, midY, player.newPosition.z + r),
		vec3(player.newPosition.x - r, midY, player.newPosition.z - r)
	];
	for (const sample of samples) {
		const delta = subVec3(sample, explosionPos);
		const distSq = lengthSqVec3(delta);
		if (distSq < 1e-8) return true;
		const dist = Math.sqrt(distSq);
		if (hitScanBlocks(game, explosionPos, scaleVec3(delta, 1 / dist), dist) === null) {
			return true;
		}
	}
	return false;
}

function applyExplosionKnockback(
	game: GameState,
	player: PlayerState,
	explosionPos: Vec3,
	splashRadius: number,
	maxKnockbackSpeed: number
): void {
	if (splashRadius <= 0 || maxKnockbackSpeed <= 0) return;

	const boxMinX = player.newPosition.x - player.radius;
	const boxMaxX = player.newPosition.x + player.radius;
	const boxMinY = player.newPosition.y;
	const boxMaxY = player.newPosition.y + player.height;
	const boxMinZ = player.newPosition.z - player.radius;
	const boxMaxZ = player.newPosition.z + player.radius;

	const ox = explosionPos.x < boxMinX ? boxMinX - explosionPos.x : explosionPos.x > boxMaxX ? explosionPos.x - boxMaxX : 0;
	const oy = explosionPos.y < boxMinY ? boxMinY - explosionPos.y : explosionPos.y > boxMaxY ? explosionPos.y - boxMaxY : 0;
	const oz = explosionPos.z < boxMinZ ? boxMinZ - explosionPos.z : explosionPos.z > boxMaxZ ? explosionPos.z - boxMaxZ : 0;

	const distance = Math.hypot(ox, oy, oz);
	if (distance >= splashRadius) return;
	if (!canExplosionReachPlayer(game, player, explosionPos)) return;

	const falloff = 1 - distance / splashRadius;
	const knockbackSpeed = maxKnockbackSpeed * falloff;
	if (knockbackSpeed <= 0) return;

	const target = vec3(player.newPosition.x, player.newPosition.y + 0.48, player.newPosition.z);
	let direction = subVec3(target, explosionPos);
	const dirLenSq = lengthSqVec3(direction);
	direction = dirLenSq > 1e-8 ? scaleVec3(direction, 1 / Math.sqrt(dirLenSq)) : vec3(0, 1, 0);

	player.velocity = addVec3(player.velocity, scaleVec3(direction, knockbackSpeed));
	if (player.velocity.y > 0.1) {
		player.onGround = false;
		player.groundNormal = vec3(0, 0, 0);
	}
	if (player.knockbackTimeMs <= 0) {
		player.knockbackTimeMs = clamp(falloff * 200, 50, 200);
	}
}

export function updateProjectiles(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	deltaSeconds: number
): void {
	const player = game.player;
	const deltaMs = deltaSeconds * 1000;
	const nextProjectiles: WeaponProjectile[] = [];

	for (const projectile of player.projectiles) {
		const result = moveProjectile(game, projectile, deltaSeconds, deltaMs);
		if (result.keep) {
			nextProjectiles.push(projectile);
			continue;
		}
		projectile.spawnLocation?.remove();
		projectile.spawnLocation = null;

		if (!result.hit) continue;

		if (projectile.type === WeaponProjectileType.Plasma) {
			const spec = getWeaponSpec(WeaponType.Plasma);
			tfx?.spawnPlasmaImpact(result.impactPosition, result.hitNormal);
			audio?.playSoundAtPosition(AudioSoundType.PlasmaImpact, result.impactPosition);
			const lightPos = addVec3(result.hitPosition, scaleVec3(result.hitNormal, 0.18));
			addPointLight(game, lightPos, spec.impactLightColor, game.impactLightIntensity, game.impactLightRadius, spec.impactLightLifetimeMs, PointLightFlags.None);
			if (result.hitDroneIndex >= 0) {
				damageDrone(game, tfx, audio, result.hitDroneIndex, DRONE_PLASMA_DAMAGE, scaleVec3(projectile.heading, 1.8), false);
			}
		} else if (projectile.type === WeaponProjectileType.Rocket) {
			const spec = getWeaponSpec(WeaponType.Rocket);
			tfx?.spawnRocketExplosion(result.impactPosition, result.hitNormal);
			tfx?.triggerRocketShockwave(result.impactPosition);
			audio?.playSoundAtPosition(AudioSoundType.RocketExplode, result.impactPosition);
			applyExplosionKnockback(game, player, result.impactPosition, player.rocketSplashRadius, player.rocketKnockbackSpeed);
			const lightPos = addVec3(result.hitPosition, scaleVec3(result.hitNormal, 0.18));
			addPointLight(game, lightPos, spec.impactLightColor, game.impactLightIntensity, game.impactLightRadius, spec.impactLightLifetimeMs, PointLightFlags.None);
			applyRocketDamageToDrones(game, tfx, audio, result.impactPosition, projectile.heading, result.hitDroneIndex);
		}
	}

	player.projectiles = nextProjectiles;
}

function getWeaponTrajectory(game: GameState, barrelPosition: Vec3): { spawnPosition: Vec3; heading: Vec3 } {
	let spawnPosition = cloneVec3(barrelPosition);
	const muzzleOffset = subVec3(barrelPosition, game.camera.position);
	const muzzleDistSq = lengthSqVec3(muzzleOffset);
	if (muzzleDistSq > 1e-6) {
		const hit = hitScan(game, game.camera.position, muzzleOffset);
		if (hit) {
			const hitDistSq = lengthSqVec3(subVec3(hit.position, game.camera.position));
			const margin = 0.05;
			const muzzleDist = Math.sqrt(muzzleDistSq);
			const limit = muzzleDist + margin;
			if (hitDistSq < limit * limit) {
				const safeDist = Math.max(0, Math.sqrt(hitDistSq) - margin);
				spawnPosition = addVec3(game.camera.position, scaleVec3(muzzleOffset, safeDist / muzzleDist));
			}
		}
	}

	let aimPoint = addVec3(game.camera.position, scaleVec3(game.camera.front, 100));
	const aimHit = hitScanWorldAndDrones(game, game.camera.position, game.camera.front, 0);
	if (aimHit) {
		aimPoint = aimHit.position;
	}

	let heading = cloneVec3(game.camera.front);
	const toTarget = subVec3(aimPoint, spawnPosition);
	const targetDistSq = lengthSqVec3(toTarget);
	if (targetDistSq > 1e-6 && dotVec3(toTarget, game.camera.front) > 0) {
		heading = scaleVec3(toTarget, 1 / Math.sqrt(targetDistSq));
	}

	return { spawnPosition, heading };
}

export function updateWeapon(
	game: GameState,
	tfx: FpsEffectsBridge | null,
	audio: FpsAudioBridge | null,
	deltaSeconds: number
): void {
	const frameTimeUs = deltaSeconds * 1_000_000;
	let firedShot = false;
	let laserHit = false;
	let laserHitPosition = vec3();

	const player = game.player;
	const weaponType = player.currentWeaponType;
	const weaponModel = game.weaponModels[weaponType];
	const spec = getWeaponSpec(weaponType);

	if (player.fireRateTrackerUs < player.fireIntervalUs) {
		player.fireRateTrackerUs = Math.min(player.fireIntervalUs, player.fireRateTrackerUs + frameTimeUs);
	}

	if (player.shooting && player.fireRateTrackerUs >= player.fireIntervalUs) {
		firedShot = true;
		switch (weaponType) {
			case WeaponType.MachineGun: {
				audio?.playSound(AudioSoundType.MachineGun);
				const hit = hitScanWorldAndDrones(game, game.camera.position, game.camera.front, 0.04);
				if (hit) {
					const impactPos = addVec3(hit.position, scaleVec3(hit.normal, 0.01));
					tfx?.spawnSparks(impactPos, hit.normal, hit.droneIndex >= 0);
					audio?.playSoundAtPosition(AudioSoundType.MachineGunImpact, hit.position);
					const lightPos = addVec3(hit.position, scaleVec3(hit.normal, 0.18));
					addPointLight(game, lightPos, spec.impactLightColor, game.impactLightIntensity, game.impactLightRadius, spec.impactLightLifetimeMs, PointLightFlags.None);
					if (hit.droneIndex >= 0) {
						damageDrone(game, tfx, audio, hit.droneIndex, DRONE_MACHINE_GUN_DAMAGE, scaleVec3(game.camera.front, 0.85), false);
					}
				}
				break;
			}
			case WeaponType.Plasma: {
				if (player.projectiles.length < MAX_PROJECTILES) {
					audio?.playSound(AudioSoundType.PlasmaGun);
					const barrelPos = getWeaponMuzzlePosition(game);
					const { spawnPosition, heading } = getWeaponTrajectory(game, barrelPos);
					const spawnLocation = tfx?.spawnPlasmaBullet(spawnPosition) ?? null;
					player.projectiles.push({
						type: WeaponProjectileType.Plasma,
						oldPosition: cloneVec3(spawnPosition),
						position: spawnPosition,
						heading,
						velocity: spec.projectileSpeed,
						ageMs: 0,
						spawnLocation
					});
				}
				break;
			}
			case WeaponType.Rocket: {
				if (player.projectiles.length < MAX_PROJECTILES) {
					audio?.playSound(AudioSoundType.RocketLauncher);
					const barrelPos = getWeaponMuzzlePosition(game);
					const { spawnPosition, heading } = getWeaponTrajectory(game, barrelPos);
					const spawnLocation = tfx?.spawnRocketTrail(spawnPosition) ?? null;
					player.projectiles.push({
						type: WeaponProjectileType.Rocket,
						oldPosition: cloneVec3(spawnPosition),
						position: spawnPosition,
						heading,
						velocity: spec.projectileSpeed,
						ageMs: 0,
						spawnLocation
					});
				}
				break;
			}
			case WeaponType.Laser: {
				const hit = hitScanWorldAndDrones(game, game.camera.position, game.camera.front, 0.04);
				if (hit) {
					laserHit = true;
					laserHitPosition = hit.position;
					const impactPos = addVec3(hit.position, scaleVec3(hit.normal, 0.01));
					tfx?.updateLaserImpact(impactPos, hit.normal);
					const lightPos = addVec3(hit.position, scaleVec3(hit.normal, 0.18));
					addPointLight(game, lightPos, spec.impactLightColor, game.impactLightIntensity, game.impactLightRadius, 0, PointLightFlags.Steady);
					if (hit.droneIndex >= 0) {
						damageDrone(game, tfx, audio, hit.droneIndex, DRONE_LASER_DAMAGE_PER_SECOND * deltaSeconds, scaleVec3(game.camera.front, 1.5 * deltaSeconds), false);
					}
				} else {
					tfx?.pauseLaserImpact();
				}
				break;
			}
			default:
				break;
		}
		player.fireRateTrackerUs = 0;
		if (player.fireIntervalUs > 0) {
			weaponModel.weaponRecoilTarget = 1;
		}
	}

	const fireIntervalSeconds = player.fireIntervalUs * 1e-6;
	if (fireIntervalSeconds > 0 && (weaponModel.weaponRecoil > 0 || weaponModel.weaponRecoilTarget > 0)) {
		const decayRate = 2.6 / fireIntervalSeconds;
		const followRate = (weaponModel.weaponRecoilTarget > weaponModel.weaponRecoil ? 6.5 : 2.0) / fireIntervalSeconds;
		weaponModel.weaponRecoil += (weaponModel.weaponRecoilTarget - weaponModel.weaponRecoil) * (1 - Math.exp(-followRate * deltaSeconds));
		weaponModel.weaponRecoilTarget *= Math.exp(-decayRate * deltaSeconds);
		if (weaponModel.weaponRecoil < 0.0005 && weaponModel.weaponRecoilTarget < 0.0005) {
			weaponModel.weaponRecoil = 0;
			weaponModel.weaponRecoilTarget = 0;
		}
	}

	const laserActive = firedShot && weaponType === WeaponType.Laser;
	audio?.setLaserActive(laserActive);

	if (tfx && tfx.isInitialised()) {
		const needVmMuzzle = tfx.hasMuzzleFlashes() || (firedShot && (weaponType === WeaponType.MachineGun || weaponType === WeaponType.Plasma));
		let vmMuzzle: { position: Vec3; forward: Vec3 } | null = null;
		if (needVmMuzzle) {
			vmMuzzle = getWeaponViewmodelMuzzle(game);
		}
		if (tfx.hasMuzzleFlashes() && vmMuzzle) {
			tfx.updateMuzzleFlashes(vmMuzzle.position, vmMuzzle.forward);
		}
		if (firedShot) {
			switch (weaponType) {
				case WeaponType.MachineGun:
					if (vmMuzzle) tfx.addMuzzleFlash(WeaponType.MachineGun, vmMuzzle.position, vmMuzzle.forward);
					break;
				case WeaponType.Plasma:
					if (vmMuzzle) tfx.addMuzzleFlash(WeaponType.Plasma, vmMuzzle.position, vmMuzzle.forward);
					break;
				case WeaponType.Rocket: {
					const barrelPos = getWeaponMuzzlePosition(game);
					const { forward: barrelForward } = getWeaponViewmodelMuzzle(game);
					tfx.spawnRocketMuzzle(barrelPos, barrelForward);
					break;
				}
				case WeaponType.Laser: {
					const barrelPos = getWeaponMuzzlePosition(game);
					const beamEnd = laserHit
						? laserHitPosition
						: addVec3(game.camera.position, scaleVec3(game.camera.front, spec.laserMaxRange));
					tfx.updateLaserBeam(barrelPos, beamEnd);
					break;
				}
				default:
					break;
			}
		}
		if (!laserActive) {
			tfx.silenceLaserBeam();
			tfx.pauseLaserImpact();
		}
	}

	if (firedShot) {
		if (weaponType === WeaponType.Laser) {
			addPointLight(
				game,
				getMuzzleFlashLightPosition(game),
				spec.muzzleLightColor,
				game.muzzleLightIntensity,
				game.muzzleLightRadius,
				0,
				PointLightFlags.FollowMuzzle | PointLightFlags.Steady
			);
		} else {
			addPointLight(
				game,
				getMuzzleFlashLightPosition(game),
				spec.muzzleLightColor,
				game.muzzleLightIntensity,
				game.muzzleLightRadius,
				spec.muzzleLightLifetimeMs,
				PointLightFlags.FollowMuzzle
			);
		}
	}
}
