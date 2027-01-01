import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import {
	TimelineFXThreeComposer,
	TimelineFXWebGPURequiredError,
	type TimelineFXToneMappingMode
} from "timelinefx-web/three";
import { FpsAudioController } from "./audio.js";
import {
	AUDIO_VOLUME_STEP,
	CAMERA_FOV_DEGREES,
	CAMERA_MOUSE_SENSITIVITY,
	GROUND_PLANE_SIZE,
	MAP_GROUND_LEVEL,
	SCENE_DEFAULTS,
	SIM_DELTA_SECONDS,
	WEAPON_SPECS,
	createDefaultPlayerState
} from "./config.js";
import { FpsEffectsController } from "./effects.js";
import { mountFpsHud } from "./hud.js";
import { initialiseStorm, loadStaticMap } from "./map.js";
import {
	buildGroundPlane,
	buildProceduralAutotileBlock,
	buildProceduralDroneBody,
	buildProceduralHalfSlab,
	buildProceduralJumpPad,
	buildProceduralLaserGun,
	buildProceduralMachineGun,
	buildProceduralPlasmaGun,
	buildProceduralRocket,
	buildProceduralRocketLauncher,
	createVertexPbrMaterial
} from "./meshes.js";
import { updatePlayer } from "./player.js";
import { createFpsSkyAndLighting } from "./sky.js";
import {
	AreaEffectType,
	BlockTileShape,
	DroneMode,
	MAX_DRONES,
	MAX_PROJECTILES,
	WeaponProjectileType,
	WeaponType,
	addVec3,
	clamp,
	getCameraBasis,
	lerpAngleRadians,
	lerpVec3,
	radians,
	scaleVec3,
	updateCameraFront,
	vec3,
	type GameState,
	type PlayerInput,
	type WeaponModelState
} from "./types.js";
import {
	cycleWeapon,
	getDroneTintSrgb,
	getWeaponRecoilTransform,
	initialiseDrones,
	selectWeapon,
	setDronesEnabled,
	updateDrones,
	updatePointLights,
	updateProjectiles,
	updateWeapon
} from "./weapons.js";

function loadPbrTexture(
	loader: THREE.TextureLoader,
	path: string,
	colorSpace: THREE.ColorSpace,
	anisotropy: number
): THREE.Texture {
	const tex = loader.load(path);
	tex.wrapS = THREE.RepeatWrapping;
	tex.wrapT = THREE.RepeatWrapping;
	tex.colorSpace = colorSpace;
	tex.anisotropy = anisotropy;
	return tex;
}

function createInitialGameState(): GameState {
	const player = createDefaultPlayerState();
	const camera = {
		position: vec3(player.newPosition.x, player.newPosition.y + player.eyeHeight, player.newPosition.z),
		front: vec3(1, 0, 0),
		up: vec3(0, 1, 0),
		fov: radians(CAMERA_FOV_DEGREES),
		yaw: 0,
		pitch: 0
	};
	updateCameraFront(camera);

	const weaponModels: WeaponModelState[] = WEAPON_SPECS.map((spec) => ({
		weaponOffset: { ...spec.viewmodelOffset },
		weaponMuzzleOffset: vec3(0, 0, -0.45),
		weaponFov: radians(spec.viewmodelFovDegrees),
		weaponYaw: radians(spec.viewmodelYawDegrees),
		weaponRecoil: 0,
		weaponRecoilTarget: 0
	}));

	const game: GameState = {
		camera,
		player,
		jumpPads: [],
		drones: [],
		pendingDroneSpawns: [],
		droneSpawnTimerMs: 0,
		droneMode: DroneMode.StormOrbit,
		droneAggroTimerMs: 0,
		dronesEnabled: true,
		dronesDestroyed: 0,
		weaponModels,
		areaEffect: SCENE_DEFAULTS.defaultAreaEffect,
		storm: {
			eyePosition: vec3(0.5, 6, 0.5),
			lightDirection: vec3(0, -1, 0),
			lightColor: vec3(1, 0.12, 0.22),
			lightRadius: 50,
			lightInnerCosAngle: 0,
			lightOuterCosAngle: 0,
			lightBaseIntensity: 2,
			lightStrikeIntensity: 100,
			lightFlashMs: 0,
			lightFlashDurationMs: 900,
			coneMinCosAngle: 0,
			strikeTimerMs: 5000
		},
		mouseCaptured: false,
		paused: false,
		impactLightIntensity: SCENE_DEFAULTS.impactLightIntensity,
		impactLightRadius: SCENE_DEFAULTS.impactLightRadius,
		muzzleLightIntensity: SCENE_DEFAULTS.muzzleLightIntensity,
		muzzleLightRadius: SCENE_DEFAULTS.muzzleLightRadius,
		pointLights: [],
		mapOrigin: vec3(-10, MAP_GROUND_LEVEL, -10),
		map: [],
		blocks: [],
		blockShapeOffsets: [0, 0, 0, 0],
		blockShapeCounts: [0, 0, 0, 0],
		fullBlockCount: 0,
		halfBlockCount: 0
	};

	loadStaticMap(game);
	initialiseStorm(game);
	initialiseDrones(game);
	return game;
}

async function main(): Promise<void> {
	const game = createInitialGameState();

	let audio: FpsAudioController | null = null;
	let effects: FpsEffectsController | null = null;
	let composer: TimelineFXThreeComposer | null = null;
	let renderer: WebGPURenderer | null = null;

	const setAreaEffect = (area: AreaEffectType) => {
		if (effects) {
			effects.setAreaEffect(game, area);
		} else {
			game.areaEffect = area;
		}
		audio?.setAmbience(area);
	};

	const setPaused = (paused: boolean) => {
		if (game.paused === paused) return;
		game.paused = paused;
		if (paused) {
			game.player.shooting = false;
			audio?.setLaserActive(false);
		}
		audio?.setPaused(paused);
	};

	const requestPointerLock = () => {
		audio?.unlock();
		if (game.paused) setPaused(false);
		if (renderer && document.pointerLockElement !== renderer.domElement) {
			void renderer.domElement.requestPointerLock?.();
		}
	};

	const TONE_MODES: readonly TimelineFXToneMappingMode[] = ["aces", "uncharted2", "uncharted2-filmic"];
	const cycleToneMapping = () => {
		if (!composer) return;
		const nextIndex = (TONE_MODES.indexOf(composer.toneMappingMode) + 1) % TONE_MODES.length;
		composer.setToneMappingMode(TONE_MODES[nextIndex]);
	};

	const hud = mountFpsHud({
		onRequestPlay: requestPointerLock,
		onResume: () => {
			setPaused(false);
			requestPointerLock();
		},
		onSelectWeapon: (weapon) => {
			audio?.unlock();
			selectWeapon(game, effects, weapon);
		},
		onSelectAreaEffect: (area) => {
			audio?.unlock();
			setAreaEffect(area);
		},
		onToggleDrones: () => {
			audio?.unlock();
			setDronesEnabled(game, effects, !game.dronesEnabled);
		},
		onToggleMute: () => {
			audio?.unlock();
			audio?.toggleMute();
		},
		onToggleBloom: () => {
			if (composer) composer.setBloom({ enabled: !composer.isBloomEnabled });
		},
		onToggleSoftParticles: () => {
			if (effects) effects.setSoftParticlesEnabled(!effects.isSoftParticlesEnabled());
		},
		onToggleDepthCollision: () => {
			if (effects) effects.setDepthCollisionEnabled(!effects.isDepthCollisionEnabled());
		},
		onCycleToneMapping: cycleToneMapping
	});

	if (!("gpu" in navigator)) {
		hud.showFallback("WebGPU is not available in this browser. Try a recent version of Chrome, Edge, Firefox, or Safari.");
		return;
	}

	hud.setLoadingMessage("Initialising Three.js WebGPU renderer...");

	const container = document.getElementById("app")!;
	renderer = new WebGPURenderer({ antialias: false });
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	renderer.setPixelRatio(dpr);
	renderer.setSize(window.innerWidth, window.innerHeight);
	renderer.shadowMap.enabled = true;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.0;
	container.appendChild(renderer.domElement);

	try {
		await renderer.init();
	} catch (err) {
		hud.showFallback(`Could not initialise Three.js WebGPURenderer: ${err instanceof Error ? err.message : String(err)}`);
		return;
	}

	const worldScene = new THREE.Scene();
	const weaponScene = new THREE.Scene();
	weaponScene.background = null;

	const aspect = window.innerWidth / Math.max(1, window.innerHeight);
	const worldCamera = new THREE.PerspectiveCamera(CAMERA_FOV_DEGREES, aspect, 0.05, 1000);
	worldCamera.coordinateSystem = THREE.WebGPUCoordinateSystem;
	worldCamera.updateProjectionMatrix();

	const weaponCamera = new THREE.PerspectiveCamera(WEAPON_SPECS[0].viewmodelFovDegrees, aspect, 0.01, 10);
	weaponCamera.coordinateSystem = THREE.WebGPUCoordinateSystem;
	weaponCamera.updateProjectionMatrix();

	hud.setLoadingMessage("Building midnight skybox, IBL, and procedural arena...");
	const lighting = createFpsSkyAndLighting(renderer, worldScene, weaponScene);

	//PBR textures (Metal046B for arena blocks, Rock058 for ground plane)
	const texLoader = new THREE.TextureLoader();
	const maxAniso = 8;

	const metalMaterial = new THREE.MeshStandardMaterial({
		map: loadPbrTexture(texLoader, "./assets/images/Metal046B_Color.jpg", THREE.SRGBColorSpace, maxAniso),
		normalMap: loadPbrTexture(texLoader, "./assets/images/Metal046B_NormalGL.jpg", THREE.NoColorSpace, maxAniso),
		metalnessMap: loadPbrTexture(texLoader, "./assets/images/Metal046B_Metalness.jpg", THREE.NoColorSpace, maxAniso),
		roughnessMap: loadPbrTexture(texLoader, "./assets/images/Metal046B_Roughness.jpg", THREE.NoColorSpace, maxAniso),
		metalness: 1.0,
		roughness: 1.0,
		envMapIntensity: 1.85
	});

	const rockMaterial = new THREE.MeshStandardMaterial({
		map: loadPbrTexture(texLoader, "./assets/images/Rock058_Color.jpg", THREE.SRGBColorSpace, maxAniso),
		normalMap: loadPbrTexture(texLoader, "./assets/images/Rock058_NormalGL.jpg", THREE.NoColorSpace, maxAniso),
		roughnessMap: loadPbrTexture(texLoader, "./assets/images/Rock058_Roughness.jpg", THREE.NoColorSpace, maxAniso),
		aoMap: loadPbrTexture(texLoader, "./assets/images/Rock058_AmbientOcclusion.jpg", THREE.NoColorSpace, maxAniso),
		aoMapIntensity: SCENE_DEFAULTS.aoStrength,
		metalness: 0.04,
		roughness: 1.0,
		envMapIntensity: 0.9
	});

	//Instanced autotiled full blocks (4 shapes) + half slabs
	const dummy = new THREE.Object3D();
	for (let shape = 0; shape < BlockTileShape.Count; shape++) {
		const count = game.blockShapeCounts[shape];
		if (count === 0) continue;
		const geo = buildProceduralAutotileBlock(shape as BlockTileShape);
		const instanced = new THREE.InstancedMesh(geo, metalMaterial, count);
		instanced.castShadow = true;
		instanced.receiveShadow = true;
		const offset = game.blockShapeOffsets[shape];
		for (let i = 0; i < count; i++) {
			const blk = game.blocks[offset + i];
			dummy.position.set(blk.position.x, blk.position.y, blk.position.z);
			dummy.rotation.set(0, blk.rotationY, 0);
			dummy.scale.set(1, 1, 1);
			dummy.updateMatrix();
			instanced.setMatrixAt(i, dummy.matrix);
		}
		instanced.instanceMatrix.needsUpdate = true;
		worldScene.add(instanced);
	}

	if (game.halfBlockCount > 0) {
		const halfGeo = buildProceduralHalfSlab();
		const halfMesh = new THREE.InstancedMesh(halfGeo, metalMaterial, game.halfBlockCount);
		halfMesh.castShadow = true;
		halfMesh.receiveShadow = true;
		for (let i = 0; i < game.halfBlockCount; i++) {
			const blk = game.blocks[game.fullBlockCount + i];
			dummy.position.set(blk.position.x, blk.position.y, blk.position.z);
			dummy.rotation.set(0, 0, 0);
			dummy.scale.set(1, 1, 1);
			dummy.updateMatrix();
			halfMesh.setMatrixAt(i, dummy.matrix);
		}
		halfMesh.instanceMatrix.needsUpdate = true;
		worldScene.add(halfMesh);
	}

	//Jump pad beveled vents
	const vertexPbrWorld = createVertexPbrMaterial({ fog: true, envMapIntensity: 1.4 });
	const jumpPadGeo = buildProceduralJumpPad();
	for (const pad of game.jumpPads) {
		const padMesh = new THREE.Mesh(jumpPadGeo, vertexPbrWorld);
		padMesh.position.set(pad.position.x, pad.position.y, pad.position.z);
		padMesh.receiveShadow = true;
		padMesh.castShadow = true;
		worldScene.add(padMesh);
	}

	//Ground plane (100x100 tiled 25x25 with Rock058)
	const groundGeo = buildGroundPlane(GROUND_PLANE_SIZE, GROUND_PLANE_SIZE, 25, 25);
	const groundMesh = new THREE.Mesh(groundGeo, rockMaterial);
	groundMesh.position.set(0, MAP_GROUND_LEVEL, 0);
	groundMesh.receiveShadow = true;
	worldScene.add(groundMesh);

	//Dynamic rocket projectile mesh pool
	const rocketGeo = buildProceduralRocket();
	const rocketMeshes: THREE.Mesh[] = [];
	for (let i = 0; i < MAX_PROJECTILES; i++) {
		const mesh = new THREE.Mesh(rocketGeo, vertexPbrWorld);
		mesh.visible = false;
		mesh.castShadow = true;
		mesh.rotation.order = "ZYX";
		worldScene.add(mesh);
		rocketMeshes.push(mesh);
	}

	//Dynamic biomechanical target drones rendered via 1 shared InstancedMesh + instanceColor (single WGSL pipeline compiled on frame 0)
	const droneGeo = buildProceduralDroneBody();
	const droneMaterial = createVertexPbrMaterial({
		fog: true,
		envMapIntensity: 1.35,
		emissiveScale: 1.0,
		useInstanceColor: true
	});
	const droneInstancedMesh = new THREE.InstancedMesh(droneGeo, droneMaterial, MAX_DRONES);
	droneInstancedMesh.castShadow = true;
	droneInstancedMesh.receiveShadow = true;
	droneInstancedMesh.frustumCulled = false;
	const droneDummy = new THREE.Object3D();
	droneDummy.rotation.order = "ZYX";
	const hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
	hiddenMatrix.setPosition(0, -100, 0);
	const tempDroneColor = new THREE.Color(1, 1, 1);
	for (let i = 0; i < MAX_DRONES; i++) {
		droneInstancedMesh.setMatrixAt(i, hiddenMatrix);
		droneInstancedMesh.setColorAt(i, tempDroneColor);
	}
	droneInstancedMesh.instanceMatrix.needsUpdate = true;
	if (droneInstancedMesh.instanceColor) droneInstancedMesh.instanceColor.needsUpdate = true;
	worldScene.add(droneInstancedMesh);

	//Procedural foreground viewmodel weapon meshes (baked +2.5 deg yaw matching reference)
	const weaponMaterial = createVertexPbrMaterial({ fog: false, envMapIntensity: 0.9, emissiveScale: 1.0 });
	const weaponBuilds = [
		buildProceduralMachineGun(game.weaponModels[WeaponType.MachineGun].weaponYaw),
		buildProceduralPlasmaGun(game.weaponModels[WeaponType.Plasma].weaponYaw),
		buildProceduralRocketLauncher(game.weaponModels[WeaponType.Rocket].weaponYaw),
		buildProceduralLaserGun(game.weaponModels[WeaponType.Laser].weaponYaw)
	];
	const weaponMeshes: THREE.Mesh[] = [];
	for (let i = 0; i < WeaponType.Count; i++) {
		game.weaponModels[i].weaponMuzzleOffset = weaponBuilds[i].muzzleOffset;
		const mesh = new THREE.Mesh(weaponBuilds[i].geometry, weaponMaterial);
		mesh.visible = i === game.player.currentWeaponType;
		mesh.rotation.order = "ZYX";
		weaponScene.add(mesh);
		weaponMeshes.push(mesh);
	}

	//Spatialised Web Audio
	audio = new FpsAudioController(worldScene, worldCamera, game.areaEffect);

	//TimelineFX world + foreground viewmodel stages
	hud.setLoadingMessage("Loading TimelineFX runtime bundle (22 effects)...");
	try {
		effects = await FpsEffectsController.create(renderer, game);
	} catch (err) {
		if (err instanceof TimelineFXWebGPURequiredError) {
			hud.showFallback(err.message);
		} else {
			hud.showFallback(`Failed to start TimelineFX FPS demo: ${err instanceof Error ? err.message : String(err)}`);
		}
		return;
	}

	composer = new TimelineFXThreeComposer(renderer, {
		width: window.innerWidth,
		height: window.innerHeight,
		pixelRatio: dpr,
		samples: 0,
		bloomEnabled: true,
		bloomStrength: SCENE_DEFAULTS.bloomStrength,
		bloomRadius: SCENE_DEFAULTS.bloomRadius,
		bloomThreshold: SCENE_DEFAULTS.bloomThreshold,
		bloomSoftKnee: SCENE_DEFAULTS.bloomSoftKnee
	});

	hud.setLoadingMessage(null);

	//Input state
	const keys = new Set<string>();
	let jumpPressedLatch = false;

	document.addEventListener("pointerlockchange", () => {
		const locked = document.pointerLockElement === renderer?.domElement;
		game.mouseCaptured = locked;
		if (!locked) {
			game.player.shooting = false;
			audio?.setLaserActive(false);
		}
	});

	renderer.domElement.addEventListener("mousedown", (e) => {
		audio?.unlock();
		if (e.button !== 0) return;
		if (!game.mouseCaptured) {
			requestPointerLock();
			return;
		}
		if (!game.paused) {
			game.player.shooting = true;
		}
	});

	window.addEventListener("mouseup", (e) => {
		if (e.button === 0) {
			game.player.shooting = false;
		}
	});

	window.addEventListener("blur", () => {
		keys.clear();
		game.player.shooting = false;
		audio?.setLaserActive(false);
	});

	window.addEventListener("mousemove", (e) => {
		if (!game.mouseCaptured || game.paused) return;
		game.camera.yaw += radians(e.movementX * CAMERA_MOUSE_SENSITIVITY);
		game.camera.pitch = clamp(
			game.camera.pitch - radians(e.movementY * CAMERA_MOUSE_SENSITIVITY),
			radians(-89),
			radians(89)
		);
		updateCameraFront(game.camera);
	});

	window.addEventListener(
		"wheel",
		(e) => {
			if (!game.mouseCaptured || game.paused) return;
			if (Math.abs(e.deltaY) < 1) return;
			cycleWeapon(game, effects, e.deltaY > 0 ? 1 : -1);
		},
		{ passive: true }
	);

	window.addEventListener("keydown", (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		keys.add(e.code);

		if (e.code === "Space") {
			e.preventDefault();
			if (!e.repeat) jumpPressedLatch = true;
		}
		if (e.repeat) return;

		switch (e.code) {
			case "Digit1": selectWeapon(game, effects, WeaponType.MachineGun); break;
			case "Digit2": selectWeapon(game, effects, WeaponType.Plasma); break;
			case "Digit3": selectWeapon(game, effects, WeaponType.Rocket); break;
			case "Digit4": selectWeapon(game, effects, WeaponType.Laser); break;
			case "Digit5": setAreaEffect(AreaEffectType.None); break;
			case "Digit6": setAreaEffect(AreaEffectType.Snow); break;
			case "Digit7": setAreaEffect(AreaEffectType.Embers); break;
			case "Digit8": setAreaEffect(AreaEffectType.Ash); break;
			case "KeyE":
				setAreaEffect(((game.areaEffect + 1) % AreaEffectType.Count) as AreaEffectType);
				break;
			case "KeyT":
				setDronesEnabled(game, effects, !game.dronesEnabled);
				break;
			case "KeyB":
				if (composer) composer.setBloom({ enabled: !composer.isBloomEnabled });
				break;
			case "KeyV":
				if (effects) effects.setSoftParticlesEnabled(!effects.isSoftParticlesEnabled());
				break;
			case "KeyC":
				if (effects) effects.setDepthCollisionEnabled(!effects.isDepthCollisionEnabled());
				break;
			case "KeyN":
				cycleToneMapping();
				break;
			case "KeyM":
				audio?.unlock();
				audio?.toggleMute();
				break;
			case "Minus":
				audio?.unlock();
				if (audio) audio.setMasterVolume(audio.getMasterVolume() - AUDIO_VOLUME_STEP);
				break;
			case "Equal":
				audio?.unlock();
				if (audio) audio.setMasterVolume(audio.getMasterVolume() + AUDIO_VOLUME_STEP);
				break;
			case "KeyP":
				setPaused(!game.paused);
				break;
			default:
				break;
		}
	});

	window.addEventListener("keyup", (e) => {
		keys.delete(e.code);
	});

	window.addEventListener("resize", () => {
		if (!renderer) return;
		const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
		const nextAspect = window.innerWidth / Math.max(1, window.innerHeight);
		worldCamera.aspect = nextAspect;
		worldCamera.updateProjectionMatrix();
		weaponCamera.aspect = nextAspect;
		weaponCamera.updateProjectionMatrix();
		renderer.setPixelRatio(nextDpr);
		renderer.setSize(window.innerWidth, window.innerHeight);
		composer?.setSize(window.innerWidth, window.innerHeight, nextDpr);
	});

	//Fixed-step 60 Hz simulation loop with render interpolation
	let lastTime = performance.now();
	let simAccumulator = 0;
	let fpsFrames = 0;
	let fpsAccum = 0;
	let displayedFps = 60;
	let hudRefreshTimer = 0;

	const syncSceneTransforms = (alpha: number) => {
		//1. Interpolated player eye camera & viewmodel camera at origin
		const eyePos = lerpVec3(game.player.oldPosition, game.player.newPosition, alpha);
		game.camera.position.x = eyePos.x;
		game.camera.position.y = eyePos.y + game.player.eyeHeight;
		game.camera.position.z = eyePos.z;
		updateCameraFront(game.camera);

		worldCamera.position.set(game.camera.position.x, game.camera.position.y, game.camera.position.z);
		worldCamera.lookAt(
			game.camera.position.x + game.camera.front.x,
			game.camera.position.y + game.camera.front.y,
			game.camera.position.z + game.camera.front.z
		);
		worldCamera.updateMatrixWorld();

		weaponCamera.position.set(0, 0, 0);
		weaponCamera.lookAt(game.camera.front.x, game.camera.front.y, game.camera.front.z);
		weaponCamera.updateMatrixWorld();

		//2. Foreground weapon viewmodel transform + recoil
		const activeWeapon = game.player.currentWeaponType;
		const model = game.weaponModels[activeWeapon];
		const { right, up, forward } = getCameraBasis(game.camera);
		const { kickback, lift, pitch } = getWeaponRecoilTransform(game);
		const weaponPos = addVec3(
			addVec3(scaleVec3(right, model.weaponOffset.x), scaleVec3(up, model.weaponOffset.y + lift)),
			scaleVec3(forward, model.weaponOffset.z - kickback)
		);
		for (let i = 0; i < WeaponType.Count; i++) {
			const mesh = weaponMeshes[i];
			const isActive = i === activeWeapon;
			mesh.visible = isActive;
			if (isActive) {
				mesh.position.set(weaponPos.x, weaponPos.y, weaponPos.z);
				mesh.rotation.set(game.camera.pitch + pitch, -game.camera.yaw - Math.PI * 0.5, 0, "ZYX");
			}
		}

		//3. Interpolated active rockets
		let rocketSlot = 0;
		for (const proj of game.player.projectiles) {
			if (proj.type !== WeaponProjectileType.Rocket || rocketSlot >= rocketMeshes.length) continue;
			const mesh = rocketMeshes[rocketSlot++];
			const pos = lerpVec3(proj.oldPosition, proj.position, alpha);
			const horiz = Math.hypot(proj.heading.x, proj.heading.z);
			const rotY = Math.atan2(-proj.heading.x, -proj.heading.z);
			const rotZ = Math.atan2(-proj.heading.y, horiz);
			mesh.position.set(pos.x, pos.y, pos.z);
			mesh.rotation.set(-rotZ, rotY, 0, "ZYX");
			mesh.visible = true;
		}
		for (let i = rocketSlot; i < rocketMeshes.length; i++) {
			rocketMeshes[i].visible = false;
		}

		//4. Interpolated biomechanical target drones + per-drone instanceColor tint
		for (let i = 0; i < MAX_DRONES; i++) {
			if (i >= game.drones.length) {
				droneInstancedMesh.setMatrixAt(i, hiddenMatrix);
				continue;
			}
			const drone = game.drones[i];
			const pos = lerpVec3(drone.oldPosition, drone.position, alpha);
			const rx = lerpAngleRadians(drone.oldRotation.x, drone.rotation.x, alpha);
			const ry = lerpAngleRadians(drone.oldRotation.y, drone.rotation.y, alpha);
			const rz = lerpAngleRadians(drone.oldRotation.z, drone.rotation.z, alpha);
			droneDummy.position.set(pos.x, pos.y, pos.z);
			droneDummy.rotation.set(-rz, ry, -rx, "ZYX");
			droneDummy.scale.set(1, 1, 1);
			droneDummy.updateMatrix();
			droneInstancedMesh.setMatrixAt(i, droneDummy.matrix);

			const [r, g, b] = getDroneTintSrgb(drone);
			tempDroneColor.setRGB(Math.pow(r, 2.2), Math.pow(g, 2.2), Math.pow(b, 2.2), THREE.LinearSRGBColorSpace);
			droneInstancedMesh.setColorAt(i, tempDroneColor);
		}
		droneInstancedMesh.instanceMatrix.needsUpdate = true;
		if (droneInstancedMesh.instanceColor) droneInstancedMesh.instanceColor.needsUpdate = true;
	};

	renderer.setAnimationLoop(() => {
		const now = performance.now();
		const frameDt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
		lastTime = now;

		if (!game.paused) {
			const forwardMove = (keys.has("KeyW") ? 1 : 0) - (keys.has("KeyS") ? 1 : 0);
			const rightMove = (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0);
			const jumpHeld = keys.has("Space") || jumpPressedLatch;
			jumpPressedLatch = false;

			const input: PlayerInput = {
				forwardMove: game.mouseCaptured ? forwardMove : 0,
				rightMove: game.mouseCaptured ? rightMove : 0,
				jumpPressed: game.mouseCaptured ? jumpHeld : false
			};

			simAccumulator += frameDt;
			let ticks = 0;
			while (simAccumulator >= SIM_DELTA_SECONDS && ticks < 6) {
				updatePlayer(game, input, SIM_DELTA_SECONDS);
				updateDrones(game, effects, audio, SIM_DELTA_SECONDS);
				updateProjectiles(game, effects, audio, SIM_DELTA_SECONDS);
				simAccumulator -= SIM_DELTA_SECONDS;
				ticks++;
			}
			if (ticks === 6 && simAccumulator > SIM_DELTA_SECONDS) {
				simAccumulator = 0;
			}
		}

		const alpha = clamp(simAccumulator / SIM_DELTA_SECONDS, 0, 1);
		syncSceneTransforms(alpha);

		if (!game.paused && effects) {
			const frameDtMs = frameDt * 1000;
			effects.updateAreaEffectPosition(game);
			effects.updateStorm(game, audio, frameDtMs);
			updatePointLights(game, frameDtMs);
			updateWeapon(game, effects, audio, frameDt);
			audio?.update(frameDt);
		}

		lighting.update(game);
		if (effects && composer) {
			effects.update(frameDt, game, worldCamera, weaponCamera);
			composer.renderWithForeground(
				worldScene,
				worldCamera,
				effects.system,
				weaponScene,
				weaponCamera,
				effects.weaponPass
			);
		}

		fpsFrames++;
		fpsAccum += frameDt;
		if (fpsAccum >= 0.5) {
			displayedFps = Math.round(fpsFrames / fpsAccum);
			fpsFrames = 0;
			fpsAccum = 0;
		}

		hudRefreshTimer += frameDt;
		if (hudRefreshTimer >= 0.1 && effects && composer) {
			hudRefreshTimer = 0;
			hud.update(
				game,
				effects.getStats(),
				displayedFps,
				audio?.getMasterVolume() ?? 0,
				audio?.isMuted() ?? true,
				composer.isBloomEnabled,
				effects.isSoftParticlesEnabled(),
				effects.isDepthCollisionEnabled(),
				composer.toneMappingMode
			);
		}
	});
}

void main();
