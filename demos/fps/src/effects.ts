import type * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import {
	TimelineFXThreeSystem,
	type TimelineFXEffect,
	type TimelineFXGlobalForce,
	type TimelineFXLibrary,
	type TimelineFXSpawnLocation,
	type TimelineFXSpawnPool,
	type TimelineFXTemplate,
	type TimelineFXThreeStagePass
} from "timelinefx-web/three";
import {
	SCENE_DEFAULTS,
	STORM_STRIKE_MAX_INTERVAL_MS,
	STORM_STRIKE_MIN_INTERVAL_MS,
	TFX_BOOKMARK_DRONE_SPAWN,
	TFX_BUNDLE_PATH,
	TFX_EFFECTS,
	TFX_FULL_SOFT_LAYER_NAMES,
	TFX_GPU_LOCATIONS,
	TFX_QUARTER_SOFT_LAYER_NAMES,
	TFX_SCALES,
	TFX_SOFT_LAYER_NAMES,
	createJumpPadVortexForceOptions,
	createRocketShockwaveForceOptions
} from "./config.js";
import { hitScan } from "./player.js";
import {
	AreaEffectType,
	AudioSoundType,
	GpuParticleSimKey,
	MAX_MUZZLE_FLASHES,
	MAX_SHOCKWAVES,
	WeaponType,
	addVec3,
	randomRange,
	scaleVec3,
	stormSpotLightIntensity,
	vec3,
	type GameState,
	type Vec3
} from "./types.js";
import type { FpsAudioBridge, FpsEffectsBridge } from "./weapons.js";

export interface FpsEffectsStats {
	cpuParticles: number;
	gpuParticles: number;
	gpuCapacity: number;
	ribbons: number;
	softLayerNames: string[];
}

interface EffectTemplates {
	jumpPad: TimelineFXTemplate | null;
	impactSparks: TimelineFXTemplate | null;
	muzzleFlash: TimelineFXTemplate | null;
	flameyArea: TimelineFXTemplate | null;
	snow: TimelineFXTemplate | null;
	ash: TimelineFXTemplate | null;
	plasmaBullet: TimelineFXTemplate | null;
	plasmaMuzzle: TimelineFXTemplate | null;
	plasmaImpact: TimelineFXTemplate | null;
	rocketTrail: TimelineFXTemplate | null;
	rocketMuzzle: TimelineFXTemplate | null;
	rocketExplosion: TimelineFXTemplate | null;
	laserBeam: TimelineFXTemplate | null;
	laserImpact: TimelineFXTemplate | null;
	stormEye: TimelineFXTemplate | null;
	lightningStrike: TimelineFXTemplate | null;
	lightningImpact: TimelineFXTemplate | null;
	droneSpawnIn: TimelineFXTemplate | null;
	droneStrike: TimelineFXTemplate | null;
	droneSparks: TimelineFXTemplate | null;
	droneTendrils: TimelineFXTemplate | null;
	droneExplosion: TimelineFXTemplate | null;
}

function templateGpuPoolSlots(template: TimelineFXTemplate | null, locationCount: number): number {
	if (!template) return 0;
	if (locationCount > 0 && template.spawnsAtUserLocations) {
		return template.setGPUCapacityForLocations(locationCount);
	}
	const slots = template.getGPUPoolSlots();
	return locationCount > 1 ? slots * locationCount : slots;
}

function sampleStormConeDirection(minCosAngle: number): Vec3 {
	const cosTheta = randomRange(minCosAngle, 1);
	const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
	const azimuth = randomRange(0, Math.PI * 2);
	return vec3(sinTheta * Math.cos(azimuth), -cosTheta, sinTheta * Math.sin(azimuth));
}

export class FpsEffectsController implements FpsEffectsBridge {
	readonly system: TimelineFXThreeSystem;
	readonly weaponPass: TimelineFXThreeStagePass;
	readonly library: TimelineFXLibrary;
	readonly softLayerNames: string[] = [];

	private readonly templates: EffectTemplates;
	private droneSpawnBookmarkIndex = -1;
	private softParticlesEnabled = true;
	private depthCollisionEnabled = true;
	private groundLevel = -0.5;
	private initialised = false;

	//World stage pools / persistent handles
	private sparksPool: TimelineFXSpawnPool | null = null;
	private plasmaBulletPool: TimelineFXSpawnPool | null = null;
	private plasmaImpactPool: TimelineFXSpawnPool | null = null;
	private rocketTrailPool: TimelineFXSpawnPool | null = null;
	private rocketMuzzlePool: TimelineFXSpawnPool | null = null;
	private rocketExplosionPool: TimelineFXSpawnPool | null = null;
	private laserBeamEffect: TimelineFXEffect | null = null;
	private laserImpactSpawn: TimelineFXSpawnLocation | null = null;
	private lightningStrikePool: TimelineFXSpawnPool | null = null;
	private lightningImpactPool: TimelineFXSpawnPool | null = null;
	private droneStrikePool: TimelineFXSpawnPool | null = null;
	private droneSparksPool: TimelineFXSpawnPool | null = null;
	private droneExplosionPool: TimelineFXSpawnPool | null = null;

	private snowSpawn: TimelineFXSpawnLocation | null = null;
	private flameyAreaSpawn: TimelineFXSpawnLocation | null = null;
	private ashSpawn: TimelineFXSpawnLocation | null = null;

	private readonly shockwaves: TimelineFXGlobalForce[] = [];
	private nextShockwave = 0;

	//Foreground viewmodel stage pools & tracked muzzle flashes
	private muzzleFlashPool: TimelineFXSpawnPool | null = null;
	private plasmaMuzzlePool: TimelineFXSpawnPool | null = null;
	private readonly activeMuzzleFlashes: TimelineFXSpawnLocation[] = [];

	private constructor(
		system: TimelineFXThreeSystem,
		library: TimelineFXLibrary,
		templates: EffectTemplates,
		weaponPass: TimelineFXThreeStagePass
	) {
		this.system = system;
		this.library = library;
		this.templates = templates;
		this.weaponPass = weaponPass;

		//Register native full-res and quarter-res soft particle layers on the world stage
		const layerCount = library.getLayerCount();
		const wantedSoft = new Set<string>(TFX_SOFT_LAYER_NAMES);
		for (let i = 0; i < layerCount; i++) {
			const name = library.getLayerName(i);
			if (wantedSoft.has(name)) {
				this.softLayerNames.push(name);
			}
		}
		this.applySoftParticleLayers();

		if (templates.droneSpawnIn) {
			this.droneSpawnBookmarkIndex = templates.droneSpawnIn.getBookmarkIndex(TFX_BOOKMARK_DRONE_SPAWN);
		}
	}

	private applySoftParticleLayers(): void {
		this.system.clearSoftLayerNames();
		this.system.clearQuarterSoftLayerNames();
		if (this.softParticlesEnabled) {
			for (const name of TFX_FULL_SOFT_LAYER_NAMES) {
				this.system.addSoftLayerName(name);
			}
			for (const name of TFX_QUARTER_SOFT_LAYER_NAMES) {
				this.system.addQuarterSoftLayerName(name);
			}
			this.system.setSoftQuarterScale(SCENE_DEFAULTS.softQuarterScale);
			this.system.setSoftParticleDistance(SCENE_DEFAULTS.softParticleDistance);
		} else {
			this.system.setSoftParticleDistance(0);
		}
	}

	isSoftParticlesEnabled(): boolean {
		return this.softParticlesEnabled;
	}

	setSoftParticlesEnabled(enabled: boolean): void {
		if (this.softParticlesEnabled === enabled) return;
		this.softParticlesEnabled = enabled;
		this.applySoftParticleLayers();
	}

	private applyDepthCollision(): void {
		this.system.setDepthCollision({
			enabled: this.depthCollisionEnabled,
			groundHeight: this.groundLevel,
			defaultBounce: 0.5,
			defaultFriction: 0.85,
			keyModes: {
				[GpuParticleSimKey.Sticky]: { bounce: 0.0, friction: 0.0 },
				[GpuParticleSimKey.Slide]: { bounce: 0.0, friction: 0.92 }
			}
		});
	}

	isDepthCollisionEnabled(): boolean {
		return this.depthCollisionEnabled;
	}

	setDepthCollisionEnabled(enabled: boolean): void {
		if (this.depthCollisionEnabled === enabled) return;
		this.depthCollisionEnabled = enabled;
		this.applyDepthCollision();
	}

	static async create(renderer: WebGPURenderer, game: GameState): Promise<FpsEffectsController> {
		const response = await fetch(TFX_BUNDLE_PATH);
		if (!response.ok) {
			throw new Error(`Failed to fetch TimelineFX bundle ${TFX_BUNDLE_PATH} (HTTP ${response.status})`);
		}
		const bundleBytes = new Uint8Array(await response.arrayBuffer());

		const system = await TimelineFXThreeSystem.create(renderer, {
			memoryPoolMB: 64,
			atlasLayerSize: 2048,
			stage: {
				maxParticles: 16000,
				gpuParticleCapacity: 65536,
				maxEffects: 256,
				maxRibbonSegments: 131072,
				autoOrderEffects: true
			}
		});

		const library = await system.loadLibrary(bundleBytes);
		const effectNameSet = new Set(library.getEffectPaths());
		const getTemplate = (name: string): TimelineFXTemplate | null =>
			effectNameSet.has(name) ? library.getOrCreateTemplate(name) : null;

		const templates: EffectTemplates = {
			jumpPad: getTemplate(TFX_EFFECTS.jumpPad),
			impactSparks: getTemplate(TFX_EFFECTS.impactSparks),
			muzzleFlash: getTemplate(TFX_EFFECTS.muzzleFlash),
			flameyArea: getTemplate(TFX_EFFECTS.flameyArea),
			snow: getTemplate(TFX_EFFECTS.snow),
			ash: getTemplate(TFX_EFFECTS.ash),
			plasmaBullet: getTemplate(TFX_EFFECTS.plasmaBullet),
			plasmaMuzzle: getTemplate(TFX_EFFECTS.plasmaMuzzle),
			plasmaImpact: getTemplate(TFX_EFFECTS.plasmaImpact),
			rocketTrail: getTemplate(TFX_EFFECTS.rocketTrail),
			rocketMuzzle: getTemplate(TFX_EFFECTS.rocketMuzzle),
			rocketExplosion: getTemplate(TFX_EFFECTS.rocketExplosion),
			laserBeam: getTemplate(TFX_EFFECTS.laserBeam),
			laserImpact: getTemplate(TFX_EFFECTS.laserImpact),
			stormEye: getTemplate(TFX_EFFECTS.stormEye),
			lightningStrike: getTemplate(TFX_EFFECTS.lightningStrike),
			lightningImpact: getTemplate(TFX_EFFECTS.lightningImpact),
			droneSpawnIn: getTemplate(TFX_EFFECTS.droneSpawnIn),
			droneStrike: getTemplate(TFX_EFFECTS.droneStrike),
			droneSparks: getTemplate(TFX_EFFECTS.droneSparks),
			droneTendrils: getTemplate(TFX_EFFECTS.droneTendrils),
			droneExplosion: getTemplate(TFX_EFFECTS.droneExplosion)
		};

		//Size the world GPU particle pool up front across all 20 world templates & spawn counts
		let gpuCapacity = 0;
		gpuCapacity += templateGpuPoolSlots(templates.jumpPad, TFX_GPU_LOCATIONS.jumpPad);
		gpuCapacity += templateGpuPoolSlots(templates.impactSparks, TFX_GPU_LOCATIONS.impactSparks);
		gpuCapacity += templateGpuPoolSlots(templates.flameyArea, TFX_GPU_LOCATIONS.area);
		gpuCapacity += templateGpuPoolSlots(templates.snow, TFX_GPU_LOCATIONS.area);
		gpuCapacity += templateGpuPoolSlots(templates.ash, TFX_GPU_LOCATIONS.area);
		gpuCapacity += templateGpuPoolSlots(templates.plasmaBullet, TFX_GPU_LOCATIONS.plasmaBullet);
		gpuCapacity += templateGpuPoolSlots(templates.plasmaImpact, TFX_GPU_LOCATIONS.plasmaImpact);
		gpuCapacity += templateGpuPoolSlots(templates.rocketTrail, TFX_GPU_LOCATIONS.rocketTrail);
		gpuCapacity += templateGpuPoolSlots(templates.rocketMuzzle, TFX_GPU_LOCATIONS.rocketMuzzle);
		gpuCapacity += templateGpuPoolSlots(templates.rocketExplosion, TFX_GPU_LOCATIONS.rocketExplosion);
		gpuCapacity += templateGpuPoolSlots(templates.laserBeam, TFX_GPU_LOCATIONS.laserBeam);
		gpuCapacity += templateGpuPoolSlots(templates.laserImpact, TFX_GPU_LOCATIONS.laserImpact);
		gpuCapacity += templateGpuPoolSlots(templates.stormEye, TFX_GPU_LOCATIONS.stormEye);
		gpuCapacity += templateGpuPoolSlots(templates.lightningStrike, TFX_GPU_LOCATIONS.lightningStrike);
		gpuCapacity += templateGpuPoolSlots(templates.lightningImpact, TFX_GPU_LOCATIONS.lightningImpact);
		gpuCapacity += templateGpuPoolSlots(templates.droneSpawnIn, TFX_GPU_LOCATIONS.droneSpawnIn);
		gpuCapacity += templateGpuPoolSlots(templates.droneStrike, TFX_GPU_LOCATIONS.droneStrike);
		gpuCapacity += templateGpuPoolSlots(templates.droneSparks, TFX_GPU_LOCATIONS.droneSparks);
		gpuCapacity += templateGpuPoolSlots(templates.droneTendrils, TFX_GPU_LOCATIONS.droneTendrils);
		gpuCapacity += templateGpuPoolSlots(templates.droneExplosion, TFX_GPU_LOCATIONS.droneExplosion);

		system.rebuildStage({
			maxParticles: 16000,
			gpuParticleCapacity: Math.max(1024, gpuCapacity),
			maxEffects: 256,
			maxRibbonSegments: 131072,
			autoOrderEffects: true
		});

		//Dedicated foreground stage for viewmodel muzzle flashes (camera at origin, shares GPUDevice + atlas)
		const weaponPass = system.createStagePass({
			maxParticles: 1024,
			gpuParticleCapacity: 0,
			maxEffects: 32,
			maxRibbonSegments: 4096,
			autoOrderEffects: true
		});

		const controller = new FpsEffectsController(system, library, templates, weaponPass);
		controller.setupWorldStage(game);
		controller.setupWeaponStage();
		controller.syncLighting(game);
		controller.initialised = true;
		return controller;
	}

	private setupWorldStage(game: GameState): void {
		const stage = this.system.stage;
		const t = this.templates;

		//Jump pad persistent emitters
		if (t.jumpPad && game.jumpPads.length > 0) {
			const jumpPadPool = stage.createSpawnPool(t.jumpPad).setScale(TFX_SCALES.jumpPad);
			for (const pad of game.jumpPads) {
				jumpPadPool.add(pad.position.x, pad.position.y, pad.position.z);
			}
		}

		//Weapon impacts & trails
		this.sparksPool = t.impactSparks ? stage.createSpawnPool(t.impactSparks) : null;
		this.plasmaBulletPool = t.plasmaBullet ? stage.createSpawnPool(t.plasmaBullet).setScale(TFX_SCALES.plasmaBullet) : null;
		this.plasmaImpactPool = t.plasmaImpact ? stage.createSpawnPool(t.plasmaImpact).setScale(TFX_SCALES.plasmaImpact) : null;
		this.rocketTrailPool = t.rocketTrail ? stage.createSpawnPool(t.rocketTrail) : null;
		this.rocketMuzzlePool = t.rocketMuzzle ? stage.createSpawnPool(t.rocketMuzzle).setScale(TFX_SCALES.rocketMuzzle) : null;
		this.rocketExplosionPool = t.rocketExplosion ? stage.createSpawnPool(t.rocketExplosion) : null;

		//Player-following weather area effects tagged with GPU simulation collision keys
		const areaX = game.camera.position.x;
		const areaY = game.player.groundLevel;
		const areaZ = game.camera.position.z;

		if (t.flameyArea) {
			const pool = stage.createSpawnPool(t.flameyArea).setGPUKey(GpuParticleSimKey.Slide);
			this.flameyAreaSpawn = pool.add(areaX, areaY, areaZ);
		}
		if (t.ash) {
			const pool = stage.createSpawnPool(t.ash).setGPUKey(GpuParticleSimKey.Slide);
			this.ashSpawn = pool.add(areaX, areaY, areaZ);
		}
		if (t.snow) {
			const pool = stage.createSpawnPool(t.snow).setGPUKey(GpuParticleSimKey.Sticky);
			this.snowSpawn = pool.add(areaX, areaY, areaZ);
		}
		this.applyAreaEffect(game);

		//Laser beam (starts silent with amount multiplier 0) and persistent laser impact spawn (starts paused)
		if (t.laserBeam) {
			this.laserBeamEffect = stage.addEffect(t.laserBeam);
			this.laserBeamEffect.setAmountMultiplier(0);
		}
		if (t.laserImpact) {
			const pool = stage.createSpawnPool(t.laserImpact);
			this.laserImpactSpawn = pool.add(game.player.oldPosition.x, game.player.oldPosition.y, game.player.oldPosition.z);
			this.laserImpactSpawn.pause();
		}

		//Overhead storm eye + periodic lightning
		if (t.stormEye) {
			const pool = stage.createSpawnPool(t.stormEye).setScale(TFX_SCALES.stormEye);
			pool.add(game.storm.eyePosition.x, game.storm.eyePosition.y, game.storm.eyePosition.z);
		}
		this.lightningStrikePool = t.lightningStrike ? stage.createSpawnPool(t.lightningStrike) : null;
		this.lightningImpactPool = t.lightningImpact ? stage.createSpawnPool(t.lightningImpact) : null;

		//Optional custom drone pools
		this.droneStrikePool = t.droneStrike ? stage.createSpawnPool(t.droneStrike) : null;
		this.droneSparksPool = t.droneSparks ? stage.createSpawnPool(t.droneSparks).setScale(TFX_SCALES.droneSparks) : null;
		this.droneExplosionPool = t.droneExplosion ? stage.createSpawnPool(t.droneExplosion).setScale(TFX_SCALES.droneExplosion) : null;

		//Global forces: 4 persistent jump pad vortexes + 4 pooled round-robin rocket shockwaves
		for (const pad of game.jumpPads) {
			stage.addGlobalForce(createJumpPadVortexForceOptions(pad.position));
		}
		this.shockwaves.length = 0;
		for (let i = 0; i < MAX_SHOCKWAVES; i++) {
			this.shockwaves.push(stage.addGlobalForce(createRocketShockwaveForceOptions()));
		}
		this.nextShockwave = 0;
		stage.setGlobalForcesEnabled(true);

		this.groundLevel = game.player.groundLevel;
		this.applyDepthCollision();
	}

	private setupWeaponStage(): void {
		const wStage = this.weaponPass.stage;
		if (this.templates.muzzleFlash) {
			this.muzzleFlashPool = wStage.createSpawnPool(this.templates.muzzleFlash).setScale(TFX_SCALES.muzzleFlash);
		}
		if (this.templates.plasmaMuzzle) {
			this.plasmaMuzzlePool = wStage.createSpawnPool(this.templates.plasmaMuzzle).setScale(TFX_SCALES.plasmaMuzzle);
		}
		this.activeMuzzleFlashes.length = 0;
	}

	isInitialised(): boolean {
		return this.initialised;
	}

	syncLighting(game: GameState): void {
		const light = this.system.uniforms.light;
		const storm = game.storm;
		const stormSkyScale = stormSpotLightIntensity(storm) * 0.015;
		light.direction[0] = SCENE_DEFAULTS.sunDirection.x;
		light.direction[1] = SCENE_DEFAULTS.sunDirection.y;
		light.direction[2] = SCENE_DEFAULTS.sunDirection.z;
		light.color[0] = SCENE_DEFAULTS.sunColorTint.x * SCENE_DEFAULTS.sunIntensity;
		light.color[1] = SCENE_DEFAULTS.sunColorTint.y * SCENE_DEFAULTS.sunIntensity;
		light.color[2] = SCENE_DEFAULTS.sunColorTint.z * SCENE_DEFAULTS.sunIntensity;
		light.skyColor[0] = SCENE_DEFAULTS.skyLightTint.x * SCENE_DEFAULTS.ambientScale + storm.lightColor.x * stormSkyScale;
		light.skyColor[1] = SCENE_DEFAULTS.skyLightTint.y * SCENE_DEFAULTS.ambientScale + storm.lightColor.y * stormSkyScale;
		light.skyColor[2] = SCENE_DEFAULTS.skyLightTint.z * SCENE_DEFAULTS.ambientScale + storm.lightColor.z * stormSkyScale;
		light.groundColor[0] = SCENE_DEFAULTS.groundLightTint.x * SCENE_DEFAULTS.ambientScale;
		light.groundColor[1] = SCENE_DEFAULTS.groundLightTint.y * SCENE_DEFAULTS.ambientScale;
		light.groundColor[2] = SCENE_DEFAULTS.groundLightTint.z * SCENE_DEFAULTS.ambientScale;
	}

	private applyAreaEffect(game: GameState): void {
		const x = game.camera.position.x;
		const y = game.player.groundLevel;
		const z = game.camera.position.z;

		if (this.snowSpawn && this.snowSpawn.isValid) {
			if (game.areaEffect === AreaEffectType.Snow) {
				this.snowSpawn.teleport(x, y, z).resume();
			} else {
				this.snowSpawn.pause();
			}
		}
		if (this.flameyAreaSpawn && this.flameyAreaSpawn.isValid) {
			if (game.areaEffect === AreaEffectType.Embers) {
				this.flameyAreaSpawn.teleport(x, y, z).resume();
			} else {
				this.flameyAreaSpawn.pause();
			}
		}
		if (this.ashSpawn && this.ashSpawn.isValid) {
			if (game.areaEffect === AreaEffectType.Ash) {
				this.ashSpawn.teleport(x, y, z).resume();
			} else {
				this.ashSpawn.pause();
			}
		}
	}

	setAreaEffect(game: GameState, areaEffect: AreaEffectType): void {
		game.areaEffect = areaEffect;
		this.applyAreaEffect(game);
	}

	updateAreaEffectPosition(game: GameState): void {
		if (!this.initialised) return;
		const x = game.camera.position.x;
		const y = game.player.groundLevel;
		const z = game.camera.position.z;
		switch (game.areaEffect) {
			case AreaEffectType.Snow:
				this.snowSpawn?.setPosition(x, y, z);
				break;
			case AreaEffectType.Embers:
				this.flameyAreaSpawn?.setPosition(x, y, z);
				break;
			case AreaEffectType.Ash:
				this.ashSpawn?.setPosition(x, y, z);
				break;
			default:
				break;
		}
	}

	updateStorm(game: GameState, audio: FpsAudioBridge | null, deltaMs: number): void {
		if (!this.initialised) return;
		const storm = game.storm;
		if (storm.lightFlashMs > 0) {
			storm.lightFlashMs = Math.max(0, storm.lightFlashMs - deltaMs);
		}
		storm.strikeTimerMs -= deltaMs;
		if (storm.strikeTimerMs > 0) return;

		const direction = sampleStormConeDirection(storm.coneMinCosAngle);
		const hit = hitScan(game, storm.eyePosition, direction);
		if (hit) {
			storm.lightFlashMs = storm.lightFlashDurationMs;
			audio?.playSoundAtPosition(AudioSoundType.StormStrike, hit.position);
			this.lightningStrikePool?.addEndpoints(
				[storm.eyePosition.x, storm.eyePosition.y, storm.eyePosition.z],
				[hit.position.x, hit.position.y, hit.position.z]
			);
			if (this.lightningImpactPool) {
				const impactPos = addVec3(hit.position, scaleVec3(hit.normal, 0.01));
				const loc = this.lightningImpactPool.add(impactPos.x, impactPos.y, impactPos.z);
				if (loc.isValid) {
					loc.setDirection(hit.normal.x, hit.normal.y, hit.normal.z, "up");
				}
			}
		}

		storm.strikeTimerMs = randomRange(STORM_STRIKE_MIN_INTERVAL_MS, STORM_STRIKE_MAX_INTERVAL_MS);
	}

	//FpsEffectsBridge methods
	clearMuzzleFlashes(): void {
		for (const loc of this.activeMuzzleFlashes) {
			loc.remove();
		}
		this.activeMuzzleFlashes.length = 0;
	}

	hasMuzzleFlashes(): boolean {
		return this.activeMuzzleFlashes.length > 0;
	}

	addMuzzleFlash(weaponType: WeaponType.MachineGun | WeaponType.Plasma, barrelPos: Vec3, barrelForward: Vec3): void {
		const pool = weaponType === WeaponType.Plasma ? this.plasmaMuzzlePool : this.muzzleFlashPool;
		if (!pool) return;
		const loc = pool.add(barrelPos.x, barrelPos.y, barrelPos.z);
		if (!loc.isValid) return;
		loc.setDirection(barrelForward.x, barrelForward.y, barrelForward.z, "up");

		if (this.activeMuzzleFlashes.length >= MAX_MUZZLE_FLASHES) {
			const oldest = this.activeMuzzleFlashes.shift();
			oldest?.remove();
		}
		this.activeMuzzleFlashes.push(loc);
	}

	updateMuzzleFlashes(barrelPos: Vec3, barrelForward: Vec3): void {
		let writeIdx = 0;
		for (let i = 0; i < this.activeMuzzleFlashes.length; i++) {
			const loc = this.activeMuzzleFlashes[i];
			if (!loc.isValid) continue;
			loc.setPosition(barrelPos.x, barrelPos.y, barrelPos.z);
			loc.setDirection(barrelForward.x, barrelForward.y, barrelForward.z, "up");
			this.activeMuzzleFlashes[writeIdx++] = loc;
		}
		this.activeMuzzleFlashes.length = writeIdx;
	}

	spawnSparks(position: Vec3, normal: Vec3, isDrone: boolean): void {
		const pool = isDrone && this.droneSparksPool ? this.droneSparksPool : this.sparksPool;
		if (!pool) return;
		const loc = pool.add(position.x, position.y, position.z);
		if (loc.isValid) {
			loc.setDirection(normal.x, normal.y, normal.z, "up");
		}
	}

	spawnPlasmaBullet(position: Vec3): TimelineFXSpawnLocation | null {
		if (!this.plasmaBulletPool) return null;
		const loc = this.plasmaBulletPool.add(position.x, position.y, position.z);
		return loc.isValid ? loc : null;
	}

	spawnPlasmaImpact(position: Vec3, normal: Vec3): void {
		if (!this.plasmaImpactPool) return;
		const loc = this.plasmaImpactPool.add(position.x, position.y, position.z);
		if (loc.isValid) {
			loc.setDirection(normal.x, normal.y, normal.z, "up");
		}
	}

	spawnRocketTrail(position: Vec3): TimelineFXSpawnLocation | null {
		if (!this.rocketTrailPool) return null;
		const loc = this.rocketTrailPool.add(position.x, position.y, position.z);
		return loc.isValid ? loc : null;
	}

	spawnRocketMuzzle(position: Vec3, forward: Vec3): void {
		if (!this.rocketMuzzlePool) return;
		const loc = this.rocketMuzzlePool.add(position.x, position.y, position.z);
		if (loc.isValid) {
			loc.setDirection(forward.x, forward.y, forward.z, "up");
		}
	}

	spawnRocketExplosion(position: Vec3, normal: Vec3): void {
		if (!this.rocketExplosionPool) return;
		const loc = this.rocketExplosionPool.add(position.x, position.y, position.z);
		if (loc.isValid) {
			loc.setDirection(normal.x, normal.y, normal.z, "up");
		}
	}

	triggerRocketShockwave(position: Vec3): void {
		if (this.shockwaves.length === 0) return;
		const force = this.shockwaves[this.nextShockwave];
		this.nextShockwave = (this.nextShockwave + 1) % this.shockwaves.length;
		force.update({ enabled: true, position: [position.x, position.y, position.z] }).trigger();
	}

	updateLaserBeam(start: Vec3, end: Vec3): void {
		if (!this.laserBeamEffect || !this.laserBeamEffect.isValid) return;
		this.laserBeamEffect.setEndpoints([start.x, start.y, start.z], [end.x, end.y, end.z]);
		this.laserBeamEffect.setAmountMultiplier(1);
	}

	silenceLaserBeam(): void {
		if (!this.laserBeamEffect || !this.laserBeamEffect.isValid) return;
		this.laserBeamEffect.setAmountMultiplier(0);
	}

	updateLaserImpact(position: Vec3, normal: Vec3): void {
		if (!this.laserImpactSpawn || !this.laserImpactSpawn.isValid) return;
		this.laserImpactSpawn.setDirection(normal.x, normal.y, normal.z, "up");
		if (!this.laserImpactSpawn.isSpawning) {
			this.laserImpactSpawn.teleport(position.x, position.y, position.z);
		} else {
			this.laserImpactSpawn.setPosition(position.x, position.y, position.z);
		}
		this.laserImpactSpawn.resume();
	}

	pauseLaserImpact(): void {
		if (!this.laserImpactSpawn || !this.laserImpactSpawn.isValid) return;
		this.laserImpactSpawn.pause();
	}

	attachDroneTendrils(position: Vec3): TimelineFXEffect | null {
		if (!this.templates.droneTendrils) return null;
		const effect = this.system.stage.addEffect(this.templates.droneTendrils, [position.x, position.y, position.z]);
		if (!effect.isValid) return null;
		effect.setScale(TFX_SCALES.droneTendrils);
		return effect;
	}

	detachDroneEffect(effect: TimelineFXEffect | null): void {
		if (effect && effect.isValid) {
			effect.softExpire();
		}
	}

	updateDroneTendrils(effect: TimelineFXEffect | null, position: Vec3): void {
		if (effect && effect.isValid) {
			effect.setPosition(position.x, position.y, position.z);
		}
	}

	spawnDroneStrike(from: Vec3, to: Vec3): void {
		const pool = this.droneStrikePool ?? this.lightningStrikePool;
		pool?.addEndpoints([from.x, from.y, from.z], [to.x, to.y, to.z]);
	}

	beginDroneSpawnIn(position: Vec3): { effect: TimelineFXEffect | null; hasBookmark: boolean } {
		if (!this.templates.droneSpawnIn) {
			return { effect: null, hasBookmark: false };
		}
		const effect = this.system.stage.addEffect(this.templates.droneSpawnIn, [position.x, position.y, position.z]);
		if (!effect.isValid) {
			return { effect: null, hasBookmark: false };
		}
		effect.setScale(TFX_SCALES.droneSpawnIn);
		return { effect, hasBookmark: this.droneSpawnBookmarkIndex >= 0 };
	}

	checkDroneSpawnPending(effect: TimelineFXEffect): { bookmarkHit: boolean; expired: boolean } {
		if (!effect.isValid) {
			return { bookmarkHit: false, expired: true };
		}
		const bookmarkHit = this.droneSpawnBookmarkIndex >= 0 && effect.isBookmarkCrossed(this.droneSpawnBookmarkIndex);
		const expired = effect.isExpired;
		return { bookmarkHit, expired };
	}

	spawnDroneExplosion(position: Vec3, skipFallbackExplosion: boolean): { hasBotExplosion: boolean } {
		const hasBotExplosion = this.droneExplosionPool !== null;
		const pool = hasBotExplosion
			? this.droneExplosionPool
			: !skipFallbackExplosion
				? this.rocketExplosionPool
				: null;
		if (pool) {
			const loc = pool.add(position.x, position.y, position.z);
			if (loc.isValid) {
				loc.setDirection(0, 1, 0, "up");
			}
		}
		if (!hasBotExplosion && this.sparksPool) {
			const loc = this.sparksPool.add(position.x, position.y, position.z);
			if (loc.isValid) {
				loc.setDirection(0, 1, 0, "up");
			}
		}
		return { hasBotExplosion };
	}

	update(deltaSeconds: number, game: GameState, worldCamera: THREE.Camera, weaponCamera: THREE.Camera): void {
		this.syncLighting(game);
		const stepDt = game.paused ? 0 : deltaSeconds;
		this.system.update(stepDt, worldCamera);
		this.weaponPass.update(stepDt, weaponCamera);
	}

	getStats(): FpsEffectsStats {
		const worldDiag = this.system.stage.getDiagnostics();
		const weaponDiag = this.weaponPass.stage.getDiagnostics();
		return {
			cpuParticles: worldDiag.cpuParticles + weaponDiag.cpuParticles,
			gpuParticles: worldDiag.gpu.estimatedLive,
			gpuCapacity: worldDiag.gpu.capacity,
			ribbons: this.system.stage.getRibbonCount() + this.weaponPass.stage.getRibbonCount(),
			softLayerNames: this.softLayerNames
		};
	}

	dispose(): void {
		this.initialised = false;
		this.weaponPass.dispose();
		this.system.dispose();
	}
}
