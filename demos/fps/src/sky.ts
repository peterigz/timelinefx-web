import * as THREE from "three";
import { MeshBasicNodeMaterial, PMREMGenerator, type Node, type WebGPURenderer } from "three/webgpu";
import {
	Fn,
	cameraPosition,
	clamp as tslClamp,
	dot as tslDot,
	exp,
	float,
	floor,
	fog,
	fract,
	length,
	max,
	mix,
	normalize,
	positionLocal,
	positionWorld,
	pow,
	smoothstep,
	vec3 as tslVec3,
	vec4 as tslVec4
} from "three/tsl";
import { MAP_GROUND_LEVEL, SCENE_DEFAULTS, STORM_EYE_POSITION } from "./config.js";
import {
	MAX_POINT_LIGHTS,
	PointLightFlags,
	radians,
	stormSpotLightIntensity,
	type GameState
} from "./types.js";
import { getMuzzleFlashLightPosition } from "./weapons.js";

//Linear radiance multiplier matching procedural_sky_cube.comp (originally authored for Uncharted2 @ exposure 4.5)
//under pre-particle Uncharted 2 / Filmic Bloom tonemapping @ exposure 1.0.
const SKY_EXPOSURE_SCALE = 2.05;
const IBL_EXPOSURE_SCALE = 3.5;
//Fixed number of always-visible PointLights in worldScene so Three.js WebGPU LightsNode never changes its
//cache key or recompiles WGSL shaders when muzzle flashes, impacts, or explosions spawn and expire.
const WORLD_POINT_LIGHT_SLOTS = 8;
//Pre-exposure midnight horizon fog RGB shared between the visible sky dome horizon band and worldScene.fogNode
//so the 100x100 ground plane melts invisibly into the horizon mist (matching Desktop sky_box.frag + pbr_irradiance.frag).
const HORIZON_FOG_RGB: readonly [number, number, number] = [0.032 * 0.50, 0.052 * 0.50, 0.086 * 0.50];
const FOG_MOON_SCATTER_SCALE = 0.045;

type Vec3Node = Node<"vec3">;

function createNightSkyMaterial(
	includeStars: boolean,
	mipLevel: number,
	exposureScale: number,
	lowerHemisphereRgb: readonly [number, number, number],
	blendHorizonFog: boolean
): MeshBasicNodeMaterial {
	const sunDir = tslVec3(
		SCENE_DEFAULTS.sunDirection.x,
		SCENE_DEFAULTS.sunDirection.y,
		SCENE_DEFAULTS.sunDirection.z
	).normalize();

	const hash33 = (cell: Vec3Node): Vec3Node => {
		const p3 = fract(cell.mul(tslVec3(0.1031, 0.1030, 0.0973)));
		const d = tslDot(p3, p3.yxz.add(33.33));
		const q = p3.add(d);
		return fract(q.xxy.add(q.yxx).mul(q.zyx));
	};

	const valueNoise3 = (pos: Vec3Node) => {
		const cell = floor(pos);
		const f = fract(pos);
		const w = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));

		const n000 = hash33(cell.add(tslVec3(0, 0, 0))).x;
		const n100 = hash33(cell.add(tslVec3(1, 0, 0))).x;
		const n010 = hash33(cell.add(tslVec3(0, 1, 0))).x;
		const n110 = hash33(cell.add(tslVec3(1, 1, 0))).x;
		const n001 = hash33(cell.add(tslVec3(0, 0, 1))).x;
		const n101 = hash33(cell.add(tslVec3(1, 0, 1))).x;
		const n011 = hash33(cell.add(tslVec3(0, 1, 1))).x;
		const n111 = hash33(cell.add(tslVec3(1, 1, 1))).x;

		const nx00 = mix(n000, n100, w.x);
		const nx10 = mix(n010, n110, w.x);
		const nx01 = mix(n001, n101, w.x);
		const nx11 = mix(n011, n111, w.x);
		const nxy0 = mix(nx00, nx10, w.y);
		const nxy1 = mix(nx01, nx11, w.y);
		return mix(nxy0, nxy1, w.z);
	};

	const fbm3 = (startPos: Vec3Node) => {
		const p0 = startPos;
		const p1 = p0.mul(2.03).add(tslVec3(17.1, 31.7, 11.3));
		const p2 = p1.mul(2.03).add(tslVec3(17.1, 31.7, 11.3));
		const p3 = p2.mul(2.03).add(tslVec3(17.1, 31.7, 11.3));
		return valueNoise3(p0).mul(0.5)
			.add(valueNoise3(p1).mul(0.25))
			.add(valueNoise3(p2).mul(0.125))
			.add(valueNoise3(p3).mul(0.0625));
	};

	const starLayer = (dir: Vec3Node, gridScale: number, threshold: number, radius: number, brightness: number): Vec3Node => {
		const scaled = dir.mul(gridScale);
		const cell = floor(scaled);
		const local = fract(scaled).sub(0.5);
		const randPos = hash33(cell);
		const randAttr = hash33(cell.add(tslVec3(97.0, 193.0, 389.0)));
		const starCenter = randPos.sub(0.5).mul(0.44);
		const dist = length(local.sub(starCenter));
		const starSize = float(radius).mul(mix(float(0.65), float(1.20), randAttr.y));
		const core = float(1.0).sub(smoothstep(starSize.mul(0.25), starSize, dist));
		const active = smoothstep(float(threshold), float(threshold + 0.001), randAttr.x);
		const intensity = core.mul(core).mul(mix(float(0.18), float(1.0), randAttr.z.mul(randAttr.z))).mul(brightness).mul(active);
		const starColor = mix(tslVec3(1.0, 0.84, 0.68), tslVec3(0.72, 0.86, 1.0), randAttr.y);
		return starColor.mul(intensity);
	};

	const skyColorNode = Fn(() => {
		const worldDir = normalize(positionLocal);
		const elevation = tslClamp(worldDir.y, 0.0, 1.0);
		const sunDot = max(tslDot(worldDir, sunDir), 0.0);

		const zenithColor = tslVec3(0.004, 0.008, 0.022);
		const midSkyColor = tslVec3(0.011, 0.022, 0.048);
		const horizonColor = tslVec3(0.032, 0.052, 0.086);
		const horizonGlow = exp(elevation.mul(-7.0));
		let sky: Vec3Node = mix(midSkyColor, zenithColor, pow(max(elevation, 0.0001), 0.55));
		sky = mix(sky, horizonColor, horizonGlow);

		//Wide atmospheric scatter toward the moon azimuth
		const sunDot2 = sunDot.mul(sunDot);
		const sunDot4 = sunDot2.mul(sunDot2);
		sky = sky.add(tslVec3(0.016, 0.026, 0.044).mul(sunDot4).mul(float(0.35).add(horizonGlow.mul(0.65))));

		//Subtle diagonal Milky Way dust band
		const bandNormal = tslVec3(0.55, 0.38, 0.74).normalize();
		const bandDist = tslDot(worldDir, bandNormal).mul(2.8);
		const bandMask = exp(bandDist.mul(bandDist).negate()).mul(smoothstep(0.03, 0.25, worldDir.y));
		const nebulaNoise = fbm3(worldDir.mul(4.2).add(tslVec3(2.3, -1.1, 4.7)));
		const nebulaDetail = fbm3(worldDir.mul(9.5).add(tslVec3(-3.4, 2.8, 1.9)));
		const nebula = smoothstep(0.36, 0.78, nebulaNoise).mul(float(0.55).add(nebulaDetail.mul(0.45))).mul(bandMask);
		sky = sky.add(mix(tslVec3(0.010, 0.016, 0.032), tslVec3(0.020, 0.028, 0.048), nebulaDetail).mul(nebula));

		//Wispy moonlit clouds
		const cloudNoise = fbm3(worldDir.mul(tslVec3(2.6, 5.2, 2.6)).add(tslVec3(5.2, 0.4, -2.7)));
		const cloudMask = smoothstep(0.48, 0.78, cloudNoise)
			.mul(smoothstep(0.0, 0.22, worldDir.y))
			.mul(float(1.0).sub(smoothstep(0.55, 0.95, worldDir.y)));
		const cloudColor = mix(tslVec3(0.014, 0.024, 0.044), tslVec3(0.055, 0.075, 0.110), sunDot2.mul(sunDot));
		sky = mix(sky, cloudColor, cloudMask.mul(0.55));

		//Moon disc and corona aligned with directional moonlight
		const sunCos = tslDot(worldDir, sunDir);
		const sunDotSafe = max(sunDot, 0.0001);
		sky = sky.add(tslVec3(0.048, 0.068, 0.105).mul(pow(sunDotSafe, 42.0)));
		sky = sky.add(tslVec3(0.20, 0.25, 0.34).mul(pow(sunDotSafe, 280.0)));
		const moonSoftness = float(0.00018 * Math.pow(2, mipLevel));
		const moonMask = smoothstep(float(0.99924).sub(moonSoftness), float(0.99938).add(moonSoftness), sunCos);
		const lunarMaria = float(0.76).add(fbm3(worldDir.mul(38.0)).mul(0.24));
		sky = mix(sky, tslVec3(1.55, 1.70, 1.95).mul(lunarMaria), moonMask);

		//Two-layer pinpoint stars on the visible sky dome (omitted for PMREM IBL to keep reflections firefly-free)
		if (includeStars) {
			const starFade = smoothstep(0.02, 0.18, worldDir.y)
				.mul(float(1.0).sub(moonMask))
				.mul(float(1.0).sub(cloudMask.mul(0.75)));
			const starsA = starLayer(worldDir, 105.0, 0.78, 0.16, 1.15);
			const starsB = starLayer(worldDir, 195.0, 0.70, 0.19, 0.42);
			sky = sky.add(starsA.add(starsB).mul(starFade));
		}

		//Dark misty lower hemisphere (elevated slightly in PMREM IBL for realistic moonlight ground bounce on metals)
		const groundColor = tslVec3(lowerHemisphereRgb[0], lowerHemisphereRgb[1], lowerHemisphereRgb[2]);
		let blendedSky: Vec3Node = mix(groundColor, sky, smoothstep(-0.08, 0.04, worldDir.y));

		//Blend the visible sky's horizon band into the exact scene height-fog color (including subtle moon scatter)
		if (blendHorizonFog) {
			const sunTint = tslVec3(
				SCENE_DEFAULTS.sunColorTint.x,
				SCENE_DEFAULTS.sunColorTint.y,
				SCENE_DEFAULTS.sunColorTint.z
			);
			const fogScatter = pow(sunDot, 8.0).mul(SCENE_DEFAULTS.fogSunScatter * FOG_MOON_SCATTER_SCALE);
			const horizonFog = tslVec3(HORIZON_FOG_RGB[0], HORIZON_FOG_RGB[1], HORIZON_FOG_RGB[2]).add(sunTint.mul(fogScatter));
			const horizonBlend = float(1.0).sub(smoothstep(0.0, 0.16, max(worldDir.y, 0.0)));
			blendedSky = mix(blendedSky, horizonFog, horizonBlend);
		}

		const finalRgb = blendedSky.mul(exposureScale);
		return tslVec4(finalRgb, 1.0);
	})();

	const material = new MeshBasicNodeMaterial({
		side: THREE.BackSide,
		depthWrite: false,
		depthTest: true,
		fog: false
	});
	material.colorNode = skyColorNode;
	return material;
}

export interface FpsSceneLighting {
	skyDome: THREE.Mesh;
	environmentTexture: THREE.Texture;
	moonLight: THREE.DirectionalLight;
	hemiLight: THREE.HemisphereLight;
	stormSpotLight: THREE.SpotLight;
	pointLightPool: THREE.PointLight[];
	weaponMoonLight: THREE.DirectionalLight;
	weaponHemiLight: THREE.HemisphereLight;
	weaponStormSpotLight: THREE.SpotLight;
	weaponMuzzleLight: THREE.PointLight;
	update(game: GameState): void;
	dispose(): void;
}

export function createFpsSkyAndLighting(
	renderer: WebGPURenderer,
	worldScene: THREE.Scene,
	weaponScene: THREE.Scene
): FpsSceneLighting {
	//1. Visible midnight sky dome following camera position
	const skyGeo = new THREE.SphereGeometry(480, 48, 32);
	const skyMat = createNightSkyMaterial(true, 0, SKY_EXPOSURE_SCALE, [0.007, 0.010, 0.016], true);
	const skyDome = new THREE.Mesh(skyGeo, skyMat);
	skyDome.frustumCulled = false;
	skyDome.renderOrder = -1000;
	worldScene.add(skyDome);

	//2. Bake PMREM IBL environment from a starless soft-moon sky dome (matches mip-faded prefiltered cubemap)
	const iblScene = new THREE.Scene();
	const iblGeo = new THREE.SphereGeometry(40, 32, 24);
	const iblMat = createNightSkyMaterial(false, 2.5, IBL_EXPOSURE_SCALE, [0.028, 0.038, 0.058], false);
	const iblDome = new THREE.Mesh(iblGeo, iblMat);
	iblScene.add(iblDome);

	const pmrem = new PMREMGenerator(renderer);
	const pmremTarget = pmrem.fromScene(iblScene, 0.015, 0.1, 100);
	const environmentTexture = pmremTarget.texture;
	worldScene.environment = environmentTexture;
	weaponScene.environment = environmentTexture;
	pmrem.dispose();
	iblGeo.dispose();
	iblMat.dispose();

	//Desktop-matched exponential height fog via Three.js WebGPU scene.fogNode:
	//keeps elevated drones & upper structures crisp while dissolving the distant 100x100 ground edge into the horizon mist.
	const fogColor = new THREE.Color().setRGB(
		HORIZON_FOG_RGB[0] * SKY_EXPOSURE_SCALE,
		HORIZON_FOG_RGB[1] * SKY_EXPOSURE_SCALE,
		HORIZON_FOG_RGB[2] * SKY_EXPOSURE_SCALE,
		THREE.LinearSRGBColorSpace
	);
	worldScene.background = fogColor;
	worldScene.fog = null;

	const fogSunDir = tslVec3(
		SCENE_DEFAULTS.sunDirection.x,
		SCENE_DEFAULTS.sunDirection.y,
		SCENE_DEFAULTS.sunDirection.z
	).normalize();
	const fogSunTint = tslVec3(
		SCENE_DEFAULTS.sunColorTint.x,
		SCENE_DEFAULTS.sunColorTint.y,
		SCENE_DEFAULTS.sunColorTint.z
	);
	const fogBaseRgb = tslVec3(
		HORIZON_FOG_RGB[0] * SKY_EXPOSURE_SCALE,
		HORIZON_FOG_RGB[1] * SKY_EXPOSURE_SCALE,
		HORIZON_FOG_RGB[2] * SKY_EXPOSURE_SCALE
	);
	const heightFogColorNode = Fn(() => {
		const toFrag = positionWorld.sub(cameraPosition);
		const dist = length(toFrag);
		const viewDir = toFrag.div(max(dist, 0.0001));
		const sunScatter = pow(max(tslDot(viewDir, fogSunDir), 0.0), 8.0)
			.mul(SCENE_DEFAULTS.fogSunScatter * FOG_MOON_SCATTER_SCALE * SKY_EXPOSURE_SCALE);
		return fogBaseRgb.add(fogSunTint.mul(sunScatter));
	})();
	const heightFogFactorNode = Fn(() => {
		const toFrag = positionWorld.sub(cameraPosition);
		const dist = length(toFrag);
		const camHeight = max(cameraPosition.y.sub(MAP_GROUND_LEVEL), 0.0);
		const fragHeight = max(positionWorld.y.sub(MAP_GROUND_LEVEL), 0.0);
		const avgHeight = camHeight.add(fragHeight).mul(0.5);
		const optical = max(dist.sub(SCENE_DEFAULTS.fogStart), 0.0)
			.mul(SCENE_DEFAULTS.fogDensity)
			.mul(exp(avgHeight.mul(-SCENE_DEFAULTS.fogHeightFalloff)));
		return float(1.0).sub(exp(optical.mul(optical).negate()));
	})();
	(worldScene as THREE.Scene & { fogNode: unknown }).fogNode = fog(heightFogColorNode, heightFogFactorNode);

	//3. World Moonlight DirectionalLight + shadow map
	const sunColor = new THREE.Color().setRGB(
		SCENE_DEFAULTS.sunColorTint.x,
		SCENE_DEFAULTS.sunColorTint.y,
		SCENE_DEFAULTS.sunColorTint.z,
		THREE.LinearSRGBColorSpace
	);
	const moonLight = new THREE.DirectionalLight(sunColor, SCENE_DEFAULTS.sunIntensity);
	moonLight.position.set(
		SCENE_DEFAULTS.sunDirection.x * 26,
		SCENE_DEFAULTS.sunDirection.y * 26,
		SCENE_DEFAULTS.sunDirection.z * 26
	);
	moonLight.target.position.set(0, 0, 0);
	moonLight.castShadow = true;
	moonLight.shadow.mapSize.set(2048, 2048);
	moonLight.shadow.camera.near = 2;
	moonLight.shadow.camera.far = 64;
	const shadowExtent = 14.5;
	moonLight.shadow.camera.left = -shadowExtent;
	moonLight.shadow.camera.right = shadowExtent;
	moonLight.shadow.camera.top = shadowExtent;
	moonLight.shadow.camera.bottom = -shadowExtent;
	moonLight.shadow.bias = -0.0005;
	moonLight.shadow.normalBias = 0.025;
	worldScene.add(moonLight);
	worldScene.add(moonLight.target);

	//4. Subtle world HemisphereLight
	const skyTint = new THREE.Color().setRGB(
		SCENE_DEFAULTS.skyLightTint.x,
		SCENE_DEFAULTS.skyLightTint.y,
		SCENE_DEFAULTS.skyLightTint.z,
		THREE.LinearSRGBColorSpace
	);
	const groundTint = new THREE.Color().setRGB(
		SCENE_DEFAULTS.groundLightTint.x,
		SCENE_DEFAULTS.groundLightTint.y,
		SCENE_DEFAULTS.groundLightTint.z,
		THREE.LinearSRGBColorSpace
	);
	const hemiLight = new THREE.HemisphereLight(skyTint, groundTint, SCENE_DEFAULTS.ambientScale * 1.25);
	worldScene.add(hemiLight);

	//5. Overhead crimson storm SpotLight at (0.5, 6.0, 0.5) aimed straight down
	const stormColor = new THREE.Color().setRGB(
		SCENE_DEFAULTS.stormLightColor.x,
		SCENE_DEFAULTS.stormLightColor.y,
		SCENE_DEFAULTS.stormLightColor.z,
		THREE.LinearSRGBColorSpace
	);
	const stormOuterAngle = radians(SCENE_DEFAULTS.stormLightOuterAngleDegrees);
	const stormPenumbra = 1 - SCENE_DEFAULTS.stormLightInnerAngleDegrees / SCENE_DEFAULTS.stormLightOuterAngleDegrees;
	const stormSpotLight = new THREE.SpotLight(
		stormColor,
		SCENE_DEFAULTS.stormLightBaseIntensity * 2.2,
		SCENE_DEFAULTS.stormLightRadius,
		stormOuterAngle,
		stormPenumbra,
		1.0
	);
	stormSpotLight.position.set(STORM_EYE_POSITION.x, STORM_EYE_POSITION.y, STORM_EYE_POSITION.z);
	stormSpotLight.target.position.set(STORM_EYE_POSITION.x, -0.5, STORM_EYE_POSITION.z);
	stormSpotLight.castShadow = true;
	stormSpotLight.shadow.mapSize.set(1024, 1024);
	stormSpotLight.shadow.camera.near = 0.5;
	stormSpotLight.shadow.camera.far = 26;
	stormSpotLight.shadow.bias = -0.0006;
	worldScene.add(stormSpotLight);
	worldScene.add(stormSpotLight.target);

	//6. Pre-allocated dynamic PointLight pool — kept permanently visible (intensity = 0 when idle)
	//so WebGPURenderer LightsNode never invalidates shader pipelines when lights activate or expire.
	const pointLightPool: THREE.PointLight[] = [];
	for (let i = 0; i < WORLD_POINT_LIGHT_SLOTS; i++) {
		const light = new THREE.PointLight(0xffffff, 0, 5, 2);
		light.visible = true;
		worldScene.add(light);
		pointLightPool.push(light);
	}

	//7. Foreground viewmodel scene lights (camera at origin, world lights translated by -camera.position)
	const weaponMoonLight = new THREE.DirectionalLight(sunColor, SCENE_DEFAULTS.sunIntensity * 0.72);
	weaponMoonLight.position.copy(moonLight.position);
	weaponMoonLight.target.position.set(0, 0, 0);
	weaponScene.add(weaponMoonLight);
	weaponScene.add(weaponMoonLight.target);

	const weaponHemiLight = new THREE.HemisphereLight(skyTint, groundTint, SCENE_DEFAULTS.ambientScale * 0.65);
	weaponScene.add(weaponHemiLight);

	const weaponStormSpotLight = new THREE.SpotLight(
		stormColor,
		SCENE_DEFAULTS.stormLightBaseIntensity * 2.2,
		SCENE_DEFAULTS.stormLightRadius,
		stormOuterAngle,
		stormPenumbra,
		1.0
	);
	weaponScene.add(weaponStormSpotLight);
	weaponScene.add(weaponStormSpotLight.target);

	const weaponMuzzleLight = new THREE.PointLight(0xffffff, 0, 2, 2);
	weaponMuzzleLight.visible = true;
	weaponScene.add(weaponMuzzleLight);

	const activeWorldLights: Array<{
		x: number;
		y: number;
		z: number;
		r: number;
		g: number;
		b: number;
		intensity: number;
		radius: number;
		followMuzzle: boolean;
	}> = [];

	return {
		skyDome,
		environmentTexture,
		moonLight,
		hemiLight,
		stormSpotLight,
		pointLightPool,
		weaponMoonLight,
		weaponHemiLight,
		weaponStormSpotLight,
		weaponMuzzleLight,

		update(game: GameState) {
			skyDome.position.set(game.camera.position.x, game.camera.position.y, game.camera.position.z);

			const stormIntensity = stormSpotLightIntensity(game.storm);
			const scaledStormIntensity = stormIntensity * 2.2;
			stormSpotLight.intensity = scaledStormIntensity;

			//Sync camera-relative storm light on foreground viewmodel scene
			const relStormX = game.storm.eyePosition.x - game.camera.position.x;
			const relStormY = game.storm.eyePosition.y - game.camera.position.y;
			const relStormZ = game.storm.eyePosition.z - game.camera.position.z;
			weaponStormSpotLight.position.set(relStormX, relStormY, relStormZ);
			weaponStormSpotLight.target.position.set(relStormX, relStormY - 6.5, relStormZ);
			weaponStormSpotLight.target.updateMatrixWorld();
			weaponStormSpotLight.intensity = scaledStormIntensity;

			weaponMuzzleLight.intensity = 0;
			activeWorldLights.length = 0;

			for (let i = 0; i < game.pointLights.length && i < MAX_POINT_LIGHTS; i++) {
				const src = game.pointLights[i];
				const followMuzzle = (src.flags & PointLightFlags.FollowMuzzle) !== 0;
				if (followMuzzle) {
					src.position = getMuzzleFlashLightPosition(game);
				}
				let fade = 1;
				if ((src.flags & PointLightFlags.Steady) === 0) {
					const progress = Math.min(1, Math.max(0, src.ageMs / src.lifetimeMs));
					fade = (1 - progress) * (1 - progress);
				}
				const intensity = src.intensity * fade;
				if (intensity <= 0.001 || src.radius <= 0) continue;

				if (followMuzzle) {
					weaponMuzzleLight.position.set(
						src.position.x - game.camera.position.x,
						src.position.y - game.camera.position.y,
						src.position.z - game.camera.position.z
					);
					weaponMuzzleLight.color.setRGB(src.color.x, src.color.y, src.color.z, THREE.LinearSRGBColorSpace);
					weaponMuzzleLight.intensity = intensity * 1.1;
					weaponMuzzleLight.distance = Math.max(src.radius, 1.5);
				}

				activeWorldLights.push({
					x: src.position.x,
					y: src.position.y,
					z: src.position.z,
					r: src.color.x,
					g: src.color.y,
					b: src.color.z,
					intensity,
					radius: src.radius,
					followMuzzle
				});
			}

			//If more than WORLD_POINT_LIGHT_SLOTS lights are active at once, keep the muzzle flash and brightest bursts
			if (activeWorldLights.length > WORLD_POINT_LIGHT_SLOTS) {
				activeWorldLights.sort((a, b) => {
					if (a.followMuzzle !== b.followMuzzle) return a.followMuzzle ? -1 : 1;
					return b.intensity - a.intensity;
				});
			}

			const usedCount = Math.min(activeWorldLights.length, WORLD_POINT_LIGHT_SLOTS);
			for (let i = 0; i < usedCount; i++) {
				const src = activeWorldLights[i];
				const dst = pointLightPool[i];
				dst.position.set(src.x, src.y, src.z);
				dst.color.setRGB(src.r, src.g, src.b, THREE.LinearSRGBColorSpace);
				dst.intensity = src.intensity * 0.9;
				dst.distance = src.radius;
			}
			for (let i = usedCount; i < WORLD_POINT_LIGHT_SLOTS; i++) {
				pointLightPool[i].intensity = 0;
			}
		},

		dispose() {
			pmremTarget.dispose();
			skyGeo.dispose();
			skyMat.dispose();
		}
	};
}
