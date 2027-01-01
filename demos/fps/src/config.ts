import type { GlobalForceOptions } from "timelinefx-web/three";
import {
	AreaEffectType,
	AudioSoundType,
	MAX_DRONES,
	MAX_JUMP_PADS,
	MAX_PROJECTILES,
	WeaponType,
	normalizeVec3,
	vec3,
	type JumpPadState,
	type PlayerState,
	type Vec3
} from "./types.js";

//Map & simulation constants
export const SIM_TICK_RATE = 60;
export const SIM_DELTA_SECONDS = 1 / SIM_TICK_RATE;
export const MAP_GROUND_LEVEL = -0.5;
export const MAP_ORIGIN_X = -10;
export const MAP_ORIGIN_Z = -10;
export const GROUND_PLANE_SIZE = 100;
export const PROJECTILE_MAX_AGE_MS = 4000;

//Weapon specs
export interface WeaponSpec {
	name: string;
	fireIntervalUs: number;
	projectileSpeed: number;
	laserMaxRange: number;
	viewmodelOffset: Vec3;
	viewmodelFovDegrees: number;
	viewmodelYawDegrees: number;
	muzzleLightColor: Vec3;
	impactLightColor: Vec3;
	muzzleLightLifetimeMs: number;
	impactLightLifetimeMs: number;
}

export const WEAPON_SPECS: readonly WeaponSpec[] = [
	{
		name: "Machine Gun",
		fireIntervalUs: 100000,
		projectileSpeed: 0,
		laserMaxRange: 0,
		viewmodelOffset: vec3(0.17, -0.15, 0.25),
		viewmodelFovDegrees: 55,
		viewmodelYawDegrees: 2.5,
		muzzleLightColor: vec3(1.0, 0.62, 0.24),
		impactLightColor: vec3(1.0, 0.50, 0.18),
		muzzleLightLifetimeMs: 85,
		impactLightLifetimeMs: 140
	},
	{
		name: "Plasma Gun",
		fireIntervalUs: 150000,
		projectileSpeed: 40,
		laserMaxRange: 0,
		viewmodelOffset: vec3(0.17, -0.15, 0.25),
		viewmodelFovDegrees: 55,
		viewmodelYawDegrees: 2.5,
		muzzleLightColor: vec3(0.45, 0.24, 1.0),
		impactLightColor: vec3(0.45, 0.24, 1.0),
		muzzleLightLifetimeMs: 85,
		impactLightLifetimeMs: 140
	},
	{
		name: "Rocket Launcher",
		fireIntervalUs: 500000,
		projectileSpeed: 20,
		laserMaxRange: 0,
		viewmodelOffset: vec3(0.17, -0.15, 0.25),
		viewmodelFovDegrees: 55,
		viewmodelYawDegrees: 2.5,
		muzzleLightColor: vec3(1.0, 0.62, 0.24),
		impactLightColor: vec3(1.0, 0.50, 0.18),
		muzzleLightLifetimeMs: 85,
		impactLightLifetimeMs: 140
	},
	{
		name: "Laser",
		fireIntervalUs: 0,
		projectileSpeed: 0,
		laserMaxRange: 20,
		viewmodelOffset: vec3(0.17, -0.15, 0.25),
		viewmodelFovDegrees: 55,
		viewmodelYawDegrees: 2.5,
		muzzleLightColor: vec3(0.65, 1.0, 0.18),
		impactLightColor: vec3(0.65, 1.0, 0.18),
		muzzleLightLifetimeMs: 0,
		impactLightLifetimeMs: 0
	}
];

export function getWeaponSpec(type: WeaponType): WeaponSpec {
	return WEAPON_SPECS[type] ?? WEAPON_SPECS[0];
}

export const AREA_EFFECT_NAMES: readonly string[] = ["None", "Snow", "Embers", "Ash"];

export function getAreaEffectName(areaEffect: AreaEffectType): string {
	return AREA_EFFECT_NAMES[areaEffect] ?? AREA_EFFECT_NAMES[0];
}

//Gameplay defaults
export const PLAYER_SPAWN_X = 0;
export const PLAYER_SPAWN_Z = 0;
export const CAMERA_FOV_DEGREES = 60;
export const CAMERA_MOUSE_SENSITIVITY = 0.08;
export const STORM_EYE_POSITION = vec3(0.5, 6.0, 0.5);
export const STORM_STRIKE_MIN_INTERVAL_MS = 5000;
export const STORM_STRIKE_MAX_INTERVAL_MS = 10000;

export const DRONE_TARGET_COUNT = 6;
export const DRONE_FIRST_SPAWN_DELAY_MS = 400;
export const DRONE_SPAWN_MIN_INTERVAL_MS = 2200;
export const DRONE_SPAWN_MAX_INTERVAL_MS = 3800;
export const DRONE_SPAWN_HOVER_MS = 1000;
export const DRONE_SPAWN_MIN_RADIUS = 1.8;
export const DRONE_SPAWN_MAX_RADIUS = 14.0;
export const DRONE_SPAWN_MIN_Y_OFFSET = -1.0;
export const DRONE_SPAWN_MAX_Y_OFFSET = -0.15;
export const DRONE_MAX_HEALTH = 100;
export const DRONE_COLLISION_RADIUS = 0.38;
export const DRONE_CRUISE_SPEED = 2.8;
export const DRONE_STORM_CRUISE_SPEED = 3.8;
export const DRONE_STORM_ORBIT_MIN_RADIUS = 3.2;
export const DRONE_STORM_ORBIT_MAX_RADIUS = 8.8;
export const DRONE_STORM_ORBIT_MIN_Y_OFFSET = -0.7;
export const DRONE_STORM_ORBIT_MAX_Y_OFFSET = 1.8;
export const DRONE_STORM_ORBIT_MIN_SPEED = 2.6;
export const DRONE_STORM_ORBIT_MAX_SPEED = 3.8;
export const DRONE_AGGRO_COOLDOWN_MS = 15000;
export const DRONE_CLIMB_DELAY_MS = 300;
export const DRONE_CLIMB_HOLD_MS = 900;
export const DRONE_CLIMB_RISE_SPEED = 2.4;
export const DRONE_CLIMB_FALL_SPEED = 1.4;
export const DRONE_STEER_ACCELERATION = 7.5;
export const DRONE_HIT_FLASH_MS = 110;
export const DRONE_DYING_DURATION_MS = 520;
export const DRONE_OVERKILL_INSTANT_HEALTH = -40;
export const DRONE_MACHINE_GUN_DAMAGE = 22;
export const DRONE_PLASMA_DAMAGE = 35;
export const DRONE_ROCKET_DIRECT_DAMAGE = 145;
export const DRONE_ROCKET_SPLASH_DAMAGE = 95;
export const DRONE_ROCKET_SPLASH_RADIUS = 2.2;
export const DRONE_ROCKET_KNOCKBACK_SPEED = 6.5;
export const DRONE_LASER_DAMAGE_PER_SECOND = 220;

export function createDefaultPlayerState(): PlayerState {
	const spawn = vec3(PLAYER_SPAWN_X, MAP_GROUND_LEVEL, PLAYER_SPAWN_Z);
	return {
		oldPosition: { ...spawn },
		newPosition: { ...spawn },
		velocity: vec3(0, 0, 0),
		groundNormal: vec3(0, 1, 0),
		eyeHeight: 0.5,
		radius: 0.25,
		height: 0.65,
		moveSpeed: 3.2,
		gravity: 8.0,
		jumpSpeed: 2.7,
		groundAccelerate: 10.0,
		airAccelerate: 1.0,
		airStopAccelerate: 2.5,
		airStrafeAccelerate: 70.0,
		airStrafeSpeed: 0.30,
		airControl: 150.0,
		friction: 6.0,
		stopSpeed: 1.0,
		rocketSplashRadius: 1.2,
		rocketKnockbackSpeed: 5.0,
		knockbackTimeMs: 0,
		groundLevel: MAP_GROUND_LEVEL,
		stepHeight: 0.18,
		onGround: true,
		jumpQueued: false,
		jumpHeld: false,
		shooting: false,
		currentWeaponType: WeaponType.MachineGun,
		fireIntervalUs: WEAPON_SPECS[WeaponType.MachineGun].fireIntervalUs,
		fireRateTrackerUs: WEAPON_SPECS[WeaponType.MachineGun].fireIntervalUs,
		projectiles: []
	};
}

export function createDefaultJumpPad(position: Vec3): JumpPadState {
	return {
		position: { ...position },
		radius: 1.0,
		height: 4.0,
		falloffStart: 0.4,
		liftAcceleration: 22.0,
		verticalDamping: 6.0
	};
}

//Scene & lighting defaults
export const SCENE_DEFAULTS = {
	sunDirection: normalizeVec3(vec3(0.40, 0.72, -0.56)),
	sunIntensity: 2.6,
	ambientScale: 1.25,
	sunColorTint: vec3(0.88, 0.93, 1.0),
	skyLightTint: vec3(0.25, 0.27, 0.30),
	groundLightTint: vec3(0.04, 0.05, 0.07),
	aoStrength: 0.90,
	shadowStrength: 0.85,
	fogDensity: 0.065,
	fogHeightFalloff: 0.35,
	fogSunScatter: 0.30,
	fogStart: 3.0,
	bloomStrength: 1.0,
	bloomThreshold: 1.0,
	bloomSoftKnee: 0.25,
	bloomRadius: 1.0,
	softParticleDistance: 0.5,
	softQuarterScale: 2,
	impactLightIntensity: 15.0,
	impactLightRadius: 5.0,
	muzzleLightIntensity: 0.5,
	muzzleLightRadius: 0.75,
	stormLightColor: vec3(1.0, 0.12, 0.22),
	stormLightBaseIntensity: 2.0,
	stormLightStrikeIntensity: 100.0,
	stormLightRadius: 50.0,
	stormLightInnerAngleDegrees: 48.0,
	stormLightOuterAngleDegrees: 78.0,
	stormLightFlashDurationMs: 900.0,
	defaultAreaEffect: AreaEffectType.Ash
} as const;

//Audio config
export const AUDIO_DEFAULT_MASTER_VOLUME = 0.05;
export const AUDIO_VOLUME_STEP = 0.05;
export const AUDIO_AMBIENCE_VOLUME = 0.18;
export const AUDIO_AMBIENCE_FADE_SECONDS = 0.60;
export const AUDIO_LASER_LOOP_VOLUME = 0.42;
export const AUDIO_LASER_FADE_IN_SECONDS = 0.08;
export const AUDIO_LASER_FADE_OUT_SECONDS = 0.09;

export const AUDIO_LOOP_DRONE_PATH = "./assets/audio/background_drone_loop.wav";
export const AUDIO_LOOP_WIND_PATH = "./assets/audio/wind_loop.wav";
export const AUDIO_LOOP_LASER_PATH = "./assets/audio/Laser_Loop.wav";

export interface AudioSoundSpec {
	path: string;
	gain: number;
	pitchVariation: number;
	minDistance: number;
	maxDistance: number;
	rolloff: number;
	voiceCount: number;
	spatialised: boolean;
}

export const AUDIO_SOUND_SPECS: readonly AudioSoundSpec[] = [
	{ path: "./assets/audio/Machine_Gun.mp3",        gain: 0.25, pitchVariation: 0.05, minDistance: 0.0,  maxDistance: 0.0,  rolloff: 0.00, voiceCount: 8, spatialised: false },
	{ path: "./assets/audio/Machine_Gun_Impact.mp3", gain: 0.85, pitchVariation: 0.20, minDistance: 12.0, maxDistance: 32.0, rolloff: 1.00, voiceCount: 8, spatialised: true  },
	{ path: "./assets/audio/Plasma_gun.mp3",         gain: 0.30, pitchVariation: 0.05, minDistance: 0.0,  maxDistance: 0.0,  rolloff: 0.00, voiceCount: 6, spatialised: false },
	{ path: "./assets/audio/Plasma_Impact.mp3",      gain: 0.40, pitchVariation: 0.08, minDistance: 6.0,  maxDistance: 38.0, rolloff: 1.00, voiceCount: 8, spatialised: true  },
	{ path: "./assets/audio/Rocket_Launcher.mp3",    gain: 0.35, pitchVariation: 0.04, minDistance: 0.0,  maxDistance: 0.0,  rolloff: 0.00, voiceCount: 4, spatialised: false },
	{ path: "./assets/audio/Laser_Initial.mp3",      gain: 0.50, pitchVariation: 0.03, minDistance: 0.0,  maxDistance: 0.0,  rolloff: 0.00, voiceCount: 3, spatialised: false },
	{ path: "./assets/audio/Rocket_Explode.mp3",     gain: 0.75, pitchVariation: 0.06, minDistance: 8.5,  maxDistance: 35.0, rolloff: 1.00, voiceCount: 8, spatialised: true  },
	{ path: "./assets/audio/Bot_Explode.mp3",        gain: 0.65, pitchVariation: 0.08, minDistance: 6.0,  maxDistance: 50.0, rolloff: 1.00, voiceCount: 8, spatialised: true  },
	{ path: "./assets/audio/Bot_Spawn_Buildup.mp3",  gain: 0.35, pitchVariation: 0.00, minDistance: 5.0,  maxDistance: 45.0, rolloff: 0.90, voiceCount: 6, spatialised: true  },
	{ path: "./assets/audio/bot_spawn.mp3",          gain: 0.65, pitchVariation: 0.08, minDistance: 5.5,  maxDistance: 45.0, rolloff: 0.90, voiceCount: 6, spatialised: true  },
	{ path: "./assets/audio/Storm_Strike.mp3",       gain: 0.95, pitchVariation: 0.10, minDistance: 15.0, maxDistance: 50.0, rolloff: 0.85, voiceCount: 6, spatialised: true  }
];

export function getAudioSoundSpec(type: AudioSoundType): AudioSoundSpec {
	return AUDIO_SOUND_SPECS[type] ?? AUDIO_SOUND_SPECS[0];
}

//TimelineFX Inventory
export const TFX_BUNDLE_PATH = "./assets/effects.tfx";
export const TFX_FULL_SOFT_LAYER_NAMES = ["Soft", "Substract"] as const;
export const TFX_QUARTER_SOFT_LAYER_NAMES = ["Soft Quarter"] as const;
export const TFX_SOFT_LAYER_NAMES = [...TFX_FULL_SOFT_LAYER_NAMES, ...TFX_QUARTER_SOFT_LAYER_NAMES] as const;

export const TFX_EFFECTS = {
	jumpPad: "Jump Pad",
	impactSparks: "Burst Sparks",
	muzzleFlash: "Muzzle Flash",
	flameyArea: "Flamey Area",
	snow: "Snow",
	ash: "Ash",
	plasmaBullet: "Plasma Bullet",
	plasmaMuzzle: "Plasma Muzzle",
	plasmaImpact: "Plasma Impact",
	rocketTrail: "Rocket Trail",
	rocketMuzzle: "Rocket Muzzle",
	rocketExplosion: "Complex Explosion",
	laserBeam: "Laser Beam",
	laserImpact: "Laser Impact",
	stormEye: "Storm Eye",
	lightningStrike: "Lightning Strike",
	lightningImpact: "Lightning Impact",
	droneSpawnIn: "Spawn In",
	droneStrike: "Bot Strike",
	droneSparks: "Bot Sparks",
	droneTendrils: "Tendrils",
	droneExplosion: "Bot Explosion"
} as const;

export const TFX_BOOKMARK_DRONE_SPAWN = "Spawn";

export const TFX_SCALES = {
	jumpPad: 0.5,
	plasmaBullet: 0.4,
	plasmaImpact: 0.5,
	muzzleFlash: 0.3,
	plasmaMuzzle: 0.25,
	rocketMuzzle: 1.0,
	stormEye: 1.0,
	droneSpawnIn: 1.0,
	droneSparks: 1.0,
	droneTendrils: 1.0,
	droneExplosion: 1.0
} as const;

export const TFX_GPU_LOCATIONS = {
	jumpPad: MAX_JUMP_PADS,
	impactSparks: 25,
	area: 1,
	plasmaBullet: MAX_PROJECTILES,
	plasmaImpact: 25,
	rocketTrail: 25,
	rocketMuzzle: 10,
	rocketExplosion: 10,
	laserBeam: 1,
	laserImpact: 5,
	stormEye: 1,
	lightningStrike: 6,
	lightningImpact: 2,
	droneSpawnIn: MAX_DRONES,
	droneStrike: MAX_DRONES,
	droneSparks: 25,
	droneTendrils: MAX_DRONES,
	droneExplosion: MAX_DRONES
} as const;

export function createJumpPadVortexForceOptions(position: Vec3): GlobalForceOptions {
	return {
		type: "vortex",
		enabled: true,
		position: [position.x, position.y, position.z],
		axis: [0, 1, 0],
		strength: 15.0,
		radius: 1.5,
		axialRatio: 1.0,
		radialRatio: -0.75,
		profile: [1, 1, 1, 0]
	};
}

export function createRocketShockwaveForceOptions(): GlobalForceOptions {
	return {
		type: "shockwave",
		enabled: false,
		position: [0, 0, 0],
		strength: 60.0,
		radius: 3.0,
		speed: 12.0,
		thickness: 1.5,
		profile: [1, 1, 1, 0]
	};
}
