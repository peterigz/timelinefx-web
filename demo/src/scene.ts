import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { WebGPURenderer } from "three/webgpu";
import {
	TimelineFXBladeTrailNode,
	TimelineFXEffectNode,
	TimelineFXSpawnNode,
	TimelineFXThreeSystem,
	TimelineFXTrailNode,
	type TimelineFXBakedManager,
	type TimelineFXGlobalForce,
	type TimelineFXLibrary,
	type TimelineFXSpawnPool,
	type TimelineFXTrailStyle
} from "timelinefx-web/three";

export interface ShowcaseState {
	gpuFountainEnabled: boolean;
	trailsEnabled: boolean;
	bakedBurstsEnabled: boolean;
	vortexEnabled: boolean;
	orbitCamera: boolean;
	lightAngleDegrees: number;
	bloomEnabled: boolean;
	bloomStrength: number;
}

function createTiledFloorTexture(): THREE.CanvasTexture {
	const canvas = document.createElement("canvas");
	canvas.width = 512;
	canvas.height = 512;
	const ctx = canvas.getContext("2d")!;
	ctx.fillStyle = "#181d29";
	ctx.fillRect(0, 0, 512, 512);

	const tile = 64;
	for (let y = 0; y < 512; y += tile) {
		for (let x = 0; x < 512; x += tile) {
			const checker = ((x / tile + y / tile) & 1) === 0;
			ctx.fillStyle = checker ? "#1d2332" : "#151a25";
			ctx.fillRect(x + 2, y + 2, tile - 4, tile - 4);
		}
	}
	ctx.strokeStyle = "rgba(120, 145, 190, 0.14)";
	ctx.lineWidth = 2;
	for (let i = 0; i <= 512; i += tile) {
		ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke();
		ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke();
	}

	const tex = new THREE.CanvasTexture(canvas);
	tex.wrapS = THREE.RepeatWrapping;
	tex.wrapT = THREE.RepeatWrapping;
	tex.repeat.set(6, 6);
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;
}

export class ShowcaseScene {
	readonly scene = new THREE.Scene();
	readonly camera: THREE.PerspectiveCamera;
	readonly controls: OrbitControls;
	readonly directionalLight: THREE.DirectionalLight;
	readonly hemisphereLight: THREE.HemisphereLight;
	readonly tfx: TimelineFXThreeSystem;

	readonly state: ShowcaseState = {
		gpuFountainEnabled: true,
		trailsEnabled: true,
		bakedBurstsEnabled: true,
		vortexEnabled: false,
		orbitCamera: false,
		lightAngleDegrees: 55,
		bloomEnabled: true,
		bloomStrength: 0.42
	};

	private library!: TimelineFXLibrary;
	private secondLibrary: TimelineFXLibrary | null = null;
	private secondLibraryBytes: Uint8Array | null = null;
	private bakedManager: TimelineFXBakedManager | null = null;

	private brazierPivot = new THREE.Group();
	private swordPivot = new THREE.Group();
	private orbPivot = new THREE.Group();
	private gpuEmitterPivot = new THREE.Group();

	private torchPool!: TimelineFXSpawnPool;
	private torchNode!: TimelineFXSpawnNode;
	private leavesPool!: TimelineFXSpawnPool;
	private gpuPool!: TimelineFXSpawnPool;
	private gpuNode!: TimelineFXSpawnNode;
	private ribbonNode!: TimelineFXEffectNode;
	private firefliesNode: TimelineFXEffectNode | null = null;

	private lightTrailStyle!: TimelineFXTrailStyle;
	private bladeTrailStyle!: TimelineFXTrailStyle;
	private orbTrailNode: TimelineFXTrailNode | null = null;
	private bladeTrailNode: TimelineFXBladeTrailNode | null = null;
	private swordHilt!: THREE.Object3D;
	private swordTip!: THREE.Object3D;
	private orbMesh!: THREE.Mesh;

	private vortexForce!: TimelineFXGlobalForce;
	private shockwaveForce!: TimelineFXGlobalForce;

	private elapsed = 0;
	private orbPhaseOffset = 0;
	private nextLeafBurst = 0.6;
	private nextBakedBurst = 0.4;
	private nextOrbTeleport = 3.2;

	private readonly raycaster = new THREE.Raycaster();
	private readonly pointerNdc = new THREE.Vector2();
	private readonly floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
	private readonly hitPoint = new THREE.Vector3();

	private constructor(renderer: WebGPURenderer, tfx: TimelineFXThreeSystem) {
		this.tfx = tfx;
		this.scene.background = new THREE.Color(0x090d16);
		this.scene.fog = new THREE.FogExp2(0x090d16, 0.022);

		this.camera = new THREE.PerspectiveCamera(52, window.innerWidth / window.innerHeight, 0.1, 200);
		this.camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
		this.camera.position.set(0, 7.2, 16.5);
		this.camera.updateProjectionMatrix();

		this.controls = new OrbitControls(this.camera, renderer.domElement);
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.06;
		this.controls.target.set(0, 2.2, 0);
		this.controls.minDistance = 4;
		this.controls.maxDistance = 40;
		this.controls.maxPolarAngle = Math.PI * 0.49;

		this.hemisphereLight = new THREE.HemisphereLight(0x5b76a8, 0x201815, 0.75);
		this.scene.add(this.hemisphereLight);

		this.directionalLight = new THREE.DirectionalLight(0xfff1dc, 2.1);
		this.directionalLight.castShadow = true;
		this.directionalLight.shadow.mapSize.set(1024, 1024);
		this.directionalLight.shadow.camera.near = 1;
		this.directionalLight.shadow.camera.far = 45;
		const d = 14;
		this.directionalLight.shadow.camera.left = -d;
		this.directionalLight.shadow.camera.right = d;
		this.directionalLight.shadow.camera.top = d;
		this.directionalLight.shadow.camera.bottom = -d;
		this.scene.add(this.directionalLight);
		this.scene.add(this.directionalLight.target);
		this.updateLightAngle(this.state.lightAngleDegrees);

		this.buildArenaGeometry();
	}

	static async create(renderer: WebGPURenderer): Promise<ShowcaseScene> {
		const tfx = await TimelineFXThreeSystem.create(renderer, {
			memoryPoolMB: 48,
			atlasLayerSize: 2048,
			stage: {
				maxParticles: 16000,
				gpuParticleCapacity: 250000,
				maxEffects: 1000,
				maxRibbonSegments: 131072,
				autoOrderEffects: true
			}
		});
		const showcase = new ShowcaseScene(renderer, tfx);
		await showcase.loadAssets();
		showcase.startEffects();
		return showcase;
	}

	private buildArenaGeometry(): void {
		const floorMat = new THREE.MeshStandardMaterial({
			map: createTiledFloorTexture(),
			roughness: 0.78,
			metalness: 0.12
		});
		const floor = new THREE.Mesh(new THREE.PlaneGeometry(48, 48), floorMat);
		floor.rotation.x = -Math.PI / 2;
		floor.receiveShadow = true;
		this.scene.add(floor);

		const stoneMat = new THREE.MeshStandardMaterial({
			color: 0x2c3547,
			roughness: 0.72,
			metalness: 0.15
		});
		const accentMat = new THREE.MeshStandardMaterial({
			color: 0x3b82f6,
			emissive: 0x2563eb,
			emissiveIntensity: 2.2,
			roughness: 0.35,
			metalness: 0.4
		});

		//Central plinth
		const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.9, 0.7, 8), stoneMat);
		plinth.position.set(0, 0.35, 0);
		plinth.castShadow = true;
		plinth.receiveShadow = true;
		this.scene.add(plinth);

		const plinthRing = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.045, 12, 48), accentMat);
		plinthRing.rotation.x = Math.PI / 2;
		plinthRing.position.set(0, 0.71, 0);
		this.scene.add(plinthRing);

		//Four stone pillars positioned so orbiting flames, ribbons, and GPU particles pass behind & in front (proving real depth occlusion)
		const pillarCoords: Array<[number, number]> = [
			[-5.4, -3.6],
			[5.4, -3.6],
			[-5.4, 3.6],
			[5.4, 3.6]
		];
		for (const [px, pz] of pillarCoords) {
			const group = new THREE.Group();
			group.position.set(px, 0, pz);

			const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.6, 1.5), stoneMat);
			base.position.y = 0.3;
			base.castShadow = true;
			base.receiveShadow = true;
			group.add(base);

			const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.64, 5.2, 12), stoneMat);
			shaft.position.y = 3.2;
			shaft.castShadow = true;
			shaft.receiveShadow = true;
			group.add(shaft);

			const cap = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.45, 1.45), stoneMat);
			cap.position.y = 5.95;
			cap.castShadow = true;
			cap.receiveShadow = true;
			group.add(cap);

			const runeBand = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.035, 10, 28), accentMat);
			runeBand.rotation.x = Math.PI / 2;
			runeBand.position.y = 4.6;
			group.add(runeBand);

			this.scene.add(group);
		}

		//Orbiting bronze brazier mesh carrying the Spitting Torch effect node
		const bronzeMat = new THREE.MeshStandardMaterial({ color: 0x8b6b4a, roughness: 0.42, metalness: 0.72 });
		const brazierBowl = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.24, 0.45, 10), bronzeMat);
		brazierBowl.position.set(4.6, 1.4, 0);
		brazierBowl.castShadow = true;
		this.brazierPivot.add(brazierBowl);
		this.scene.add(this.brazierPivot);

		//Swinging sword prop with explicit hilt & tip sockets for TimelineFXBladeTrailNode
		this.swordPivot.position.set(-2.6, 1.9, 1.8);
		const bladeMat = new THREE.MeshStandardMaterial({
			color: 0xdbeafe,
			emissive: 0x1d4ed8,
			emissiveIntensity: 0.6,
			roughness: 0.25,
			metalness: 0.88
		});
		const guard = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 0.14), bronzeMat);
		guard.position.set(0, 0.55, 0);
		const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 2.0, 0.04), bladeMat);
		blade.position.set(0, 1.6, 0);
		blade.castShadow = true;
		this.swordHilt = new THREE.Object3D();
		this.swordHilt.position.set(0, 0.65, 0);
		this.swordTip = new THREE.Object3D();
		this.swordTip.position.set(0, 2.6, 0);
		this.swordPivot.add(guard, blade, this.swordHilt, this.swordTip);
		this.scene.add(this.swordPivot);

		//Orbiting emissive crystal orb driving a standalone HDR TimelineFXTrailNode
		const orbMat = new THREE.MeshStandardMaterial({
			color: 0xfef3c7,
			emissive: 0xf59e0b,
			emissiveIntensity: 3.2,
			roughness: 0.2,
			metalness: 0.1
		});
		this.orbMesh = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 16), orbMat);
		this.orbMesh.position.set(3.2, 2.6, 0);
		this.orbPivot.add(this.orbMesh);
		this.scene.add(this.orbPivot);

		//GPU particle emitter anchor orbiting central plinth
		const emitterCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.2, 0), accentMat);
		emitterCore.position.set(0, 1.35, -2.5);
		this.gpuEmitterPivot.add(emitterCore);
		this.scene.add(this.gpuEmitterPivot);
	}

	private async loadAssets(): Promise<void> {
		const [lib1Res, lib2Res, bakedRes] = await Promise.all([
			fetch("./assets/example.tfx"),
			fetch("./assets/example_second.tfx"),
			fetch("./assets/example.tfxsd")
		]);
		if (!lib1Res.ok || !lib2Res.ok || !bakedRes.ok) {
			throw new Error("Failed to fetch demo .tfx / .tfxsd assets");
		}
		const lib1Bytes = new Uint8Array(await lib1Res.arrayBuffer());
		this.secondLibraryBytes = new Uint8Array(await lib2Res.arrayBuffer());
		const bakedBytes = new Uint8Array(await bakedRes.arrayBuffer());

		this.library = await this.tfx.loadLibrary(lib1Bytes);
		this.secondLibrary = await this.tfx.loadLibrary(this.secondLibraryBytes);
		this.bakedManager = await this.tfx.loadBakedData(bakedBytes, 128);
	}

	private startEffects(): void {
		const stage = this.tfx.stage;

		//1. Spitting Torch attached to the orbiting bronze brazier
		this.torchPool = stage.createSpawnPool(this.library.getOrCreateTemplate("Spitting Torch"));
		this.torchNode = new TimelineFXSpawnNode(this.torchPool, { noAutoRemove: true });
		this.torchNode.position.set(4.6, 1.65, 0);
		this.brazierPivot.add(this.torchNode);
		this.tfx.trackNode(this.torchNode);

		//2. Leaf Explosion shared user-spawn pool (lit + depth-writing cutout layer)
		//Size its GPU ring for overlapping periodic bursts plus rapid floor clicks
		const leavesTemplate = this.library.getOrCreateTemplate("Leaf Explosion");
		const autoOverlap = Math.ceil(leavesTemplate.getLifetime() / 2200) + 1;
		leavesTemplate.setGPUCapacityForLocations(Math.max(8, autoOverlap));
		this.leavesPool = stage.createSpawnPool(leavesTemplate);

		//3. Space Weed ribbon effect (lit + depth-writing cutout layer) near right pillar
		this.ribbonNode = new TimelineFXEffectNode(stage, this.library.getOrCreateTemplate("Space Weed"), true);
		this.ribbonNode.position.set(2.8, 0.2, -1.6);
		this.scene.add(this.ribbonNode);
		this.tfx.trackNode(this.ribbonNode);

		//4. 100k GPU-simulated particle fountain attached to the orbiting crystal
		this.gpuPool = stage.createSpawnPool(this.library.getOrCreateTemplate("GPU Simulated"));
		this.gpuNode = new TimelineFXSpawnNode(this.gpuPool, { noAutoRemove: true });
		this.gpuNode.position.set(0, 1.4, -2.5);
		this.gpuEmitterPivot.add(this.gpuNode);
		this.tfx.trackNode(this.gpuNode);

		//5. Second library effect (Fireflies)
		this.spawnSecondLibraryEffect();

		//6. Global forces (interactive vortex + floor-click shockwave)
		this.vortexForce = stage.addGlobalForce({
			type: "vortex",
			enabled: this.state.vortexEnabled,
			position: [0, 1.8, 0],
			axis: [0, 1, 0],
			strength: 12,
			radius: 9,
			radialRatio: -0.25,
			axialRatio: 0.2
		});
		this.shockwaveForce = stage.addGlobalForce({
			type: "shockwave",
			enabled: true,
			position: [0, 0.5, 0],
			strength: 26,
			radius: 12,
			speed: 14,
			thickness: 1.8
		});

		//7. Lightweight trails: standalone HDR orb & sword blade trails
		this.lightTrailStyle = this.tfx.createTrailStyle({
			trailTime: 460,
			maxPoints: 16,
			segmentCount: 32,
			width: 0.26,
			minSpeed: 0.4,
			fullWidthSpeed: 6.0,
			minWidthScale: 0.25,
			widthProfile: [1, 0.5, 0.2, 0.05],
			alphaProfile: [1, 0.5, 0.15, 0],
			colorStops: [
				{ position: 0.0, color: [2.4, 1.5, 0.4, 0.0] },
				{ position: 0.45, color: [1.8, 0.45, 0.15, 0.45] },
				{ position: 1.0, color: [1.2, 0.2, 1.8, 1.0] }
			]
		});
		this.bladeTrailStyle = this.tfx.createTrailStyle({
			angleType: "blade",
			trailTime: 280,
			maxPoints: 16,
			segmentCount: 32,
			minSpeed: 1.0,
			intensity: 1.25,
			widthProfile: [1, 1, 0.85, 0.45],
			alphaProfile: [1, 0.85, 0.35, 0],
			colorStops: [
				{ position: 0.0, color: [1.4, 2.4, 3.6, 0.08] },
				{ position: 0.5, color: [0.35, 1.1, 2.8, 0.45] },
				{ position: 1.0, color: [0.1, 0.25, 1.5, 1.0] }
			]
		});
		this.setTrailsEnabled(this.state.trailsEnabled);
	}

	private spawnSecondLibraryEffect(): void {
		if (!this.secondLibrary) return;
		this.firefliesNode = new TimelineFXEffectNode(
			this.tfx.stage,
			this.secondLibrary.getOrCreateTemplate("Fireflies"),
			true
		);
		this.firefliesNode.position.set(0, 2.4, 0);
		this.scene.add(this.firefliesNode);
		this.tfx.trackNode(this.firefliesNode);
	}

	updateLightAngle(degrees: number): void {
		this.state.lightAngleDegrees = degrees;
		const yaw = (degrees * Math.PI) / 180;
		const radius = 14;
		this.directionalLight.position.set(Math.sin(yaw) * radius, 11.5, Math.cos(yaw) * radius);
		this.directionalLight.target.position.set(0, 1.5, 0);
		this.tfx.setLight(this.directionalLight, this.hemisphereLight);
	}

	setGPUFountainEnabled(enabled: boolean): void {
		this.state.gpuFountainEnabled = enabled;
		if (enabled) {
			this.gpuNode.resume();
		} else {
			this.gpuNode.pause();
		}
	}

	setTrailsEnabled(enabled: boolean): void {
		this.state.trailsEnabled = enabled;
		if (enabled) {
			if (!this.orbTrailNode) {
				this.orbTrailNode = new TimelineFXTrailNode(this.tfx.stage, this.lightTrailStyle);
				this.orbMesh.add(this.orbTrailNode);
				this.tfx.trackNode(this.orbTrailNode);
			}
			if (!this.bladeTrailNode) {
				this.bladeTrailNode = new TimelineFXBladeTrailNode(this.tfx.stage, this.bladeTrailStyle, this.swordHilt, this.swordTip);
				this.tfx.trackNode(this.bladeTrailNode);
			}
		} else {
			if (this.orbTrailNode) {
				this.tfx.untrackNode(this.orbTrailNode);
				this.orbMesh.remove(this.orbTrailNode);
				this.orbTrailNode.detach();
				this.orbTrailNode = null;
			}
			if (this.bladeTrailNode) {
				this.tfx.untrackNode(this.bladeTrailNode);
				this.bladeTrailNode.detach();
				this.bladeTrailNode = null;
			}
		}
	}

	setVortexEnabled(enabled: boolean): void {
		this.state.vortexEnabled = enabled;
		this.vortexForce.update({ enabled });
	}

	triggerBurstAt(x: number, y: number, z: number, withShockwave = false): void {
		const sparks = this.tfx.stage.addEffect(this.library.getOrCreateTemplate("Burst Sparks"), [x, y + 0.5, z]);
		sparks.setHue((Math.random() - 0.5) * 80);
		this.leavesPool.add(x, y + 0.35, z);
		if (this.bakedManager && this.state.bakedBurstsEnabled) {
			this.bakedManager.play("Burst", [x, y + 1.0, z], 0.9);
		}
		if (withShockwave) {
			this.shockwaveForce.update({ position: [x, y + 0.5, z] }).trigger();
		}
	}

	triggerRandomBurst(): void {
		const angle = Math.random() * Math.PI * 2;
		const dist = 1.5 + Math.random() * 4.5;
		this.triggerBurstAt(Math.cos(angle) * dist, 0, Math.sin(angle) * dist, false);
	}

	triggerCenterShockwave(): void {
		this.shockwaveForce.update({ position: [0, 1.0, 0] }).trigger();
	}

	async reloadSecondLibrary(): Promise<void> {
		if (!this.secondLibraryBytes) return;
		if (this.firefliesNode) {
			this.tfx.untrackNode(this.firefliesNode);
			this.scene.remove(this.firefliesNode);
			this.firefliesNode.kill();
			this.firefliesNode = null;
		}
		if (this.secondLibrary) {
			//Flush one zero-dt tick so the removed effect frees its stage slot before freeing the library
			this.tfx.stage.stepFixed(0, 1);
			this.secondLibrary.dispose();
			this.secondLibrary = null;
		}
		this.secondLibrary = await this.tfx.loadLibrary(this.secondLibraryBytes);
		this.spawnSecondLibraryEffect();
	}

	handleFloorClick(clientX: number, clientY: number, domElement: HTMLElement): void {
		const rect = domElement.getBoundingClientRect();
		this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
		this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
		this.raycaster.setFromCamera(this.pointerNdc, this.camera);
		if (this.raycaster.ray.intersectPlane(this.floorPlane, this.hitPoint)) {
			const x = Math.max(-12, Math.min(12, this.hitPoint.x));
			const z = Math.max(-12, Math.min(12, this.hitPoint.z));
			this.triggerBurstAt(x, 0, z, true);
		}
	}

	update(deltaSeconds: number): void {
		const dt = Math.min(0.1, Math.max(0, deltaSeconds));
		this.elapsed += dt;

		if (this.state.orbitCamera) {
			const angle = this.elapsed * 0.25;
			this.camera.position.x = Math.sin(angle) * 16.5;
			this.camera.position.z = Math.cos(angle) * 16.5;
			this.camera.position.y = 6.8 + Math.sin(angle * 0.7) * 1.2;
		}
		this.controls.update();

		//Animate Three.js props (TimelineFXObject3D nodes follow their world transforms automatically)
		this.brazierPivot.rotation.y = this.elapsed * 0.58;
		this.gpuEmitterPivot.rotation.y = -this.elapsed * 0.42;

		//Sword rhythmic diagonal slash
		const swingPhase = this.elapsed * 2.4;
		this.swordPivot.rotation.z = Math.sin(swingPhase) * 1.35;
		this.swordPivot.rotation.y = Math.cos(swingPhase * 0.5) * 0.75;
		this.swordPivot.rotation.x = Math.sin(swingPhase * 0.5) * 0.35;

		//Crystal orb helical motion with periodic BreakTrail warp
		if (this.orbTrailNode && this.elapsed >= this.nextOrbTeleport) {
			this.nextOrbTeleport = this.elapsed + 3.5;
			this.orbPhaseOffset += Math.PI;
			this.orbTrailNode.breakNextSync();
		}
		this.orbPivot.rotation.y = this.elapsed * 1.65 + this.orbPhaseOffset;
		this.orbMesh.position.y = 2.6 + Math.sin(this.elapsed * 2.8) * 1.2;

		//Periodic leaf & baked bursts
		if (this.elapsed >= this.nextLeafBurst) {
			this.nextLeafBurst = this.elapsed + 2.2;
			const a = this.elapsed * 1.3;
			this.leavesPool.add(Math.cos(a) * 3.4, 0.4, Math.sin(a) * 3.4);
		}
		if (this.state.bakedBurstsEnabled && this.bakedManager && this.elapsed >= this.nextBakedBurst) {
			this.nextBakedBurst = this.elapsed + 1.4;
			const a = this.elapsed * 1.9;
			this.bakedManager.play("Burst", [Math.cos(a) * 6.5, 1.8, -5.5 + Math.sin(a) * 2.0], 0.85);
		}

		this.tfx.update(dt, this.camera);
	}

	dispose(): void {
		this.controls.dispose();
		this.tfx.dispose();
	}
}
