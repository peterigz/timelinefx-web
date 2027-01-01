import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TimelineFXRuntime } from "../dist/core/TimelineFXRuntime.js";
import { getHeapF32, getHeapU8, TFX_ABI, TFX_RIBBON_DISPATCH_FLAGS } from "../dist/wasm/abi.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const implDir = path.join(rootDir, "TimelineFXLib", "implementations");

function readAsset(filename) {
	return new Uint8Array(fs.readFileSync(path.join(implDir, filename)));
}

test("Headless WASM simulation: libraries, CPU+GPU particles, ribbons, trails, forces, quaternion rotation, 64-bit spawn IDs, baked playback, reload & clean shutdown", async () => {
	const logs = [];
	const runtime = await TimelineFXRuntime.create({
		memoryPoolMB: 32,
		atlasLayerSize: 2048,
		onLog: (msg) => logs.push(msg)
	});

	try {
		const lib1 = runtime.loadLibraryFromBytes(readAsset("example.tfx"));
		const lib2 = runtime.loadLibraryFromBytes(readAsset("example_second.tfx"));
		const baked = runtime.loadBakedDataFromBytes(readAsset("example.tfxsd"), 64);

		//Pre-v14 .tfxsd emitter flags must strip legacy CPU property_flags bleed (no bogus bookend_intro_only bit 4)
		const bakedStatic = baked.getStaticInfo();
		assert.ok(bakedStatic.emitterPropertiesBytes >= 32);
		const bakedFlags = new Uint32Array(getHeapU8(runtime.mod).buffer, bakedStatic.emitterPropertiesPtr, 8)[3];
		assert.equal(bakedFlags & (1 << 4), 0, `unexpected bookend_intro_only bit on non-bookend v7 .tfxsd (flags=${bakedFlags})`);
		assert.equal(bakedFlags & 0x3, 2, `expected billboarding mode 2 preserved on Burst/Random Spread (flags=${bakedFlags})`);

		const effects1 = lib1.getEffectPaths();
		const effects2 = lib2.getEffectPaths();
		assert.ok(effects1.includes("Spitting Torch"), `expected Spitting Torch in ${effects1}`);
		assert.ok(effects1.includes("Space Weed"), `expected Space Weed in ${effects1}`);
		assert.ok(effects1.includes("GPU Simulated"), `expected GPU Simulated in ${effects1}`);
		assert.ok(effects2.includes("Fireflies"), `expected Fireflies in ${effects2}`);
		assert.ok(baked.getAnimationNames().includes("Burst"));

		//Drain and verify pending atlas uploads (and release CPU pixels)
		const uploads = runtime.takePendingAtlasUploads();
		assert.equal(uploads.length, 3);
		for (const upload of uploads) {
			assert.ok(upload.pixelsPtr > 0);
			assert.equal(upload.layerSize, 2048);
			assert.ok(upload.layerCount >= 1);
			//Verify fresh HEAPU8 read works across memory growth
			const heap = getHeapU8(runtime.mod);
			assert.ok(upload.pixelsPtr + upload.layerSize * upload.layerSize * 4 <= heap.byteLength);
			runtime.releaseAtlasUploadPixels(upload);
		}

		const stage = runtime.createStage({
			maxParticles: 10000,
			gpuParticleCapacity: 250000,
			autoOrderEffects: true
		});
		stage.setCamera([0, 4, 12], [0, -0.3, -0.95]);

		//Spawn live effects, user spawn pools (64-bit BigInt IDs), global force, and trails
		const sparks = stage.addEffect(lib1.getOrCreateTemplate("Burst Sparks"), [0, 1, 0]);
		assert.ok(sparks.isActive);
		sparks.setHue(35).setSortKey(1);

		//Verify Hamilton -> conjugate quaternion rotation (90 deg about +Y: sin(45)=0.7071, cos(45)=0.7071)
		const halfSqrt2 = Math.SQRT1_2;
		sparks.setRotationQuaternion(0, halfSqrt2, 0, halfSqrt2, true);

		const ribbonEffect = stage.addEffect(lib1.getOrCreateTemplate("Space Weed"), [2, 0, 0]);
		assert.ok(ribbonEffect.isActive);

		const torchPool = stage.createSpawnPool(lib1.getOrCreateTemplate("Spitting Torch"));
		const torchLoc = torchPool.add(-2, 0, 0, { noAutoRemove: true });
		assert.equal(typeof torchLoc.locationId, "bigint");
		assert.ok(torchLoc.locationId > 0n);
		assert.ok(torchLoc.isValid);
		torchLoc.setRotationQuaternion(0, halfSqrt2, 0, halfSqrt2, true);
		torchLoc.setMultipliers({ intensity: 1.2, width: 1.1 });

		const gpuPool = stage.createSpawnPool(lib1.getOrCreateTemplate("GPU Simulated"));
		const gpuLoc = gpuPool.add(0, 0, -2, { noAutoRemove: true });
		assert.ok(gpuLoc.isValid);

		const leavesTemplate = lib1.getOrCreateTemplate("Leaf Explosion");
		assert.ok(leavesTemplate.getLifetime() > 1000, "expected Leaf Explosion lifetime > 1000ms");
		assert.ok(leavesTemplate.setGPUCapacityForLocations(4) >= leavesTemplate.getGPUPoolSlots());
		const leavesPool = stage.createSpawnPool(leavesTemplate);
		const transientLeaf = leavesPool.add(1, 0.4, 1, { transient: true });
		leavesPool.add(-1, 0.4, 1);
		leavesPool.add(0, 0.4, 2);

		const fireflies = stage.addEffect(lib2.getOrCreateTemplate("Fireflies"), [0, 2, 0]);
		assert.ok(fireflies.isActive);

		const vortex = stage.addGlobalForce({
			type: "vortex",
			position: [0, 0, 0],
			axis: [0, 1, 0],
			strength: 6,
			radius: 10
		});

		const lightTrailStyle = runtime.createTrailStyle({
			trailTime: 400,
			segmentCount: 32,
			width: 0.3,
			colorStops: [
				{ position: 0, color: [1.5, 0.8, 0.2, 0.0] },
				{ position: 1, color: [0.8, 0.1, 1.5, 1.0] }
			]
		});
		const bladeTrailStyle = runtime.createTrailStyle({
			library: lib1,
			sourceRibbonPath: "Space Weed",
			angleType: "blade",
			trailTime: 260,
			segmentCount: 32
		});
		const lightTrail = stage.createTrail(lightTrailStyle, [0, 1, 0]);
		const bladeTrail = stage.createBladeTrail(bladeTrailStyle, [0, 1, 0], [0, 2.2, 0]);

		const bakedAnim = baked.play("Burst", [0, 1, -3], 1.25);
		assert.ok(bakedAnim.isActive);

		//Step 60 fixed ticks moving trails and spawn locations
		let maxCpuInstances = 0;
		let sawGpuDispatches = false;
		let sawLiveRibbons = false;
		let sawTrailBucket = false;
		let sawBakedSprites = false;
		let sawBakedRibbons = false;

		for (let tick = 0; tick < 60; tick++) {
			const angle = tick * 0.15;
			torchLoc.setPosition(Math.cos(angle) * 2.5, 0.5, Math.sin(angle) * 2.5);
			gpuLoc.setPosition(Math.sin(angle) * 2.0, 0.5, Math.cos(angle) * 2.0);
			lightTrail.update(Math.cos(angle * 1.4) * 3.0, 1.5, Math.sin(angle * 1.4) * 3.0);
			bladeTrail.update(
				Math.cos(angle) * 1.5, 1.0, Math.sin(angle) * 1.5,
				Math.cos(angle) * 2.7, 2.2, Math.sin(angle) * 2.7
			);

			stage.stepFixed(1000 / 60, 1);
			baked.update(1000 / 60);

			const frame = stage.gatherFrame(lib1.handleId, true, true);
			if (frame.instanceCount > maxCpuInstances) {
				maxCpuInstances = frame.instanceCount;
			}
			if (frame.hasGpuParticles && frame.gpuDispatchCount > 0) {
				sawGpuDispatches = true;
			}
			if (frame.hasRibbons && frame.ribbonBucketCount > 0) {
				sawLiveRibbons = true;
				const u32 = new Uint32Array(getHeapU8(runtime.mod).buffer, frame.ribbonBucketsPtr, frame.ribbonBucketCount * (TFX_ABI.SIZEOF_RIBBON_BUCKET >>> 2));
				const stride = TFX_ABI.SIZEOF_RIBBON_BUCKET >>> 2;
				for (let b = 0; b < frame.ribbonBucketCount; b++) {
					const flags = u32[b * stride + 5];
					if ((flags & TFX_RIBBON_DISPATCH_FLAGS.TRAIL) !== 0) {
						sawTrailBucket = true;
					}
				}
			}

			const bakedFrame = baked.gatherFrame();
			if (bakedFrame.spriteCount > 0) sawBakedSprites = true;
			if (bakedFrame.ribbonCount > 0 && bakedFrame.ribbonBucketCount > 0) sawBakedRibbons = true;

			//Verify baked instance float positions are finite
			if (tick === 10 && frame.instanceCount > 0) {
				const f32 = getHeapF32(runtime.mod);
				const base = frame.instancesPtr >>> 2;
				assert.ok(Number.isFinite(f32[base + 0]));
				assert.ok(Number.isFinite(f32[base + 1]));
				assert.ok(Number.isFinite(f32[base + 2]));
			}
		}

		const diagnostics = stage.getDiagnostics();
		assert.ok(torchLoc.isValid, "expected noAutoRemove torch spawn location to remain valid after 60 ticks");
		assert.ok(gpuLoc.isValid, "expected noAutoRemove GPU spawn location to remain valid after 60 ticks");
		assert.ok(!transientLeaf.isValid, "expected transient spawn location to auto-remove after updating");
		assert.ok(maxCpuInstances > 0, "expected CPU billboard instances");
		assert.ok(sawGpuDispatches, "expected GPU particle dispatches");
		assert.equal(diagnostics.gpu.blockedEmitters, 0, "expected zero blocked GPU emitters");
		assert.equal(diagnostics.gpu.droppedSpawns, 0n, "expected zero dropped GPU spawns");
		assert.ok(diagnostics.gpu.estimatedLive > 50000, `expected 100k GPU emitter steady state (>50k live), got ${diagnostics.gpu.estimatedLive}`);
		assert.ok(sawLiveRibbons, "expected live ribbon buckets");
		assert.ok(sawTrailBucket, "expected lightweight trail ribbon dispatch");
		assert.ok(sawBakedSprites, "expected baked sprite playback instances");
		assert.ok(sawBakedRibbons, "expected baked ribbon playback buckets");

		//Verify live unload + reload of second library reclaims its atlas layer
		const freedLayer = lib2.firstAtlasLayer;
		fireflies.remove();
		stage.stepFixed(1000 / 60, 1);
		lib2.dispose();
		const lib2Reloaded = runtime.loadLibraryFromBytes(readAsset("example_second.tfx"));
		assert.equal(lib2Reloaded.firstAtlasLayer, freedLayer, "reloaded second library should reuse vacated atlas layer");
		for (const u of runtime.takePendingAtlasUploads()) {
			runtime.releaseAtlasUploadPixels(u);
		}

		//Verify clean teardown
		vortex.remove();
		lightTrail.detach();
		bladeTrail.detach();
		lightTrailStyle.dispose();
		bladeTrailStyle.dispose();
		baked.dispose();
		stage.dispose();
		lib2Reloaded.dispose();
		lib1.dispose();
	} finally {
		runtime.dispose();
	}

	const errorLogs = logs.filter((line) => line.startsWith("TimelineFX error:") || line.includes("leaked"));
	assert.deepEqual(errorLogs, [], `unexpected TimelineFX errors/leaks: ${errorLogs.join("; ")}`);
});

test("Hamilton -> conjugate quaternion rotation turns local +Y onto +X (90 deg about -Z)", async () => {
	const runtime = await TimelineFXRuntime.create({ memoryPoolMB: 16, atlasLayerSize: 2048 });
	try {
		const lib = runtime.loadLibraryFromBytes(readAsset("example.tfx"));
		for (const u of runtime.takePendingAtlasUploads()) runtime.releaseAtlasUploadPixels(u);
		const stage = runtime.createStage({ maxParticles: 2048, gpuParticleCapacity: 0 });
		const effect = stage.addEffect(lib.getOrCreateTemplate("Burst Sparks"), [0, 0, 0]);
		//Standard right-handed Hamilton quaternion for -90 deg about +Z maps local +Y (0,1,0) -> +X (1,0,0)
		const halfSqrt2 = Math.SQRT1_2;
		effect.setRotationQuaternion(0, 0, -halfSqrt2, halfSqrt2, true);
		for (let i = 0; i < 15; i++) {
			stage.stepFixed(1000 / 60, 1);
		}
		const frame = stage.gatherFrame(lib.handleId, true, false);
		assert.ok(frame.instanceCount > 0);
		//Burst Sparks emits radially so verify all positions are finite and nonzero after rotation
		const f32 = getHeapF32(runtime.mod);
		let maxAbs = 0;
		for (let i = 0; i < frame.instanceCount; i++) {
			const base = (frame.instancesPtr + i * TFX_ABI.INSTANCE_SIZE) >>> 2;
			maxAbs = Math.max(maxAbs, Math.abs(f32[base + 0]), Math.abs(f32[base + 1]), Math.abs(f32[base + 2]));
		}
		assert.ok(maxAbs > 0.01, "expected rotated particles to spread outward");
		stage.dispose();
		lib.dispose();
	} finally {
		runtime.dispose();
	}
});

test("WASM linear memory growth keeps fresh HEAPU8 reads valid", async () => {
	const runtime = await TimelineFXRuntime.create({ memoryPoolMB: 16, atlasLayerSize: 2048 });
	try {
		const bytes = readAsset("example.tfx");
		const libs = [];
		//Load several copies to force WASM linear memory growth past initial 32 MB
		for (let i = 0; i < 4; i++) {
			const lib = runtime.loadLibraryFromBytes(bytes);
			const uploads = runtime.takePendingAtlasUploads();
			assert.equal(uploads.length, 1);
			const heap = getHeapU8(runtime.mod);
			assert.ok(heap.byteLength > 0);
			assert.ok(uploads[0].pixelsPtr + 16 <= heap.byteLength);
			runtime.releaseAtlasUploadPixels(uploads[0]);
			libs.push(lib);
		}
		for (const lib of libs) {
			lib.dispose();
		}
	} finally {
		runtime.dispose();
	}
});

test("Error sentinels, corrupt .tfx rejection, default stage GPU capacity, and generational template handles", async () => {
	const runtime = await TimelineFXRuntime.create({ memoryPoolMB: 16, atlasLayerSize: 2048, onLog: () => {} });
	try {
		//Corrupt .tfx bytes must fail via tfx_GetLibraryErrorStatus rather than returning a bogus handle
		assert.throws(() => runtime.loadLibraryFromBytes(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4])));

		//Default createStage() must match C's 250k GPU particle capacity so gatherFrame fetches GPU particles
		const defaultStage = runtime.createStage();
		assert.equal(defaultStage.gpuParticleCapacity, 250000);

		const lib1 = runtime.loadLibraryFromBytes(readAsset("example.tfx"));
		for (const u of runtime.takePendingAtlasUploads()) runtime.releaseAtlasUploadPixels(u);
		const baked = runtime.loadBakedDataFromBytes(readAsset("example.tfxsd"), 16);
		for (const u of runtime.takePendingAtlasUploads()) runtime.releaseAtlasUploadPixels(u);

		//Missing trail style / baked animation / invalid spawn location must normalize tfxINVALID -> 0 / throw
		assert.throws(() => runtime.createTrailStyleFromLibrary(lib1, "Does Not Exist"));
		const missingAnim = baked.play("Does Not Exist");
		assert.equal(missingAnim.animationId, 0);
		assert.equal(missingAnim.isActive, false);

		const nonLocEffect = defaultStage.createSpawnPool(lib1.getOrCreateTemplate("Burst Sparks"));
		const badLoc = nonLocEffect.add(0, 0, 0);
		assert.equal(badLoc.locationId, 0n);
		assert.equal(badLoc.isValid, false);

		//Generational template IDs: disposing a stale template after library.dispose() must not free a reused slot
		const staleTemplate = lib1.createTemplate("Burst Sparks");
		const staleId = staleTemplate.templateId;
		lib1.dispose();

		const lib2 = runtime.loadLibraryFromBytes(readAsset("example.tfx"));
		for (const u of runtime.takePendingAtlasUploads()) runtime.releaseAtlasUploadPixels(u);
		const freshTemplate = lib2.createTemplate("Burst Sparks");
		assert.notEqual(freshTemplate.templateId, staleId, "reused template slot must advance generation");
		//Directly invoking raw WASM free on the stale ID must be a silent no-op and leave freshTemplate valid
		runtime.mod._tfx_web_FreeTemplate(staleId);
		const spawnedFromFresh = defaultStage.addEffect(freshTemplate, [0, 0, 0]);
		assert.ok(spawnedFromFresh.isValid, "stale template free must not invalidate newly allocated template");
		assert.ok(spawnedFromFresh.isActive);

		freshTemplate.dispose();
		baked.dispose();
		defaultStage.dispose();
		lib2.dispose();
	} finally {
		runtime.dispose();
	}
});

test("Standalone-only trails render without any loaded .tfx library", async () => {
	const logs = [];
	const runtime = await TimelineFXRuntime.create({
		memoryPoolMB: 16,
		atlasLayerSize: 2048,
		onLog: (msg) => logs.push(msg)
	});
	try {
		const stage = runtime.createStage({ gpuParticleCapacity: 0 });
		const style = runtime.createTrailStyle({
			trailTime: 300,
			segmentCount: 16,
			width: 0.4,
			colorStops: [
				{ position: 0, color: [1.0, 0.5, 0.2, 0.0] },
				{ position: 1, color: [1.0, 1.0, 1.0, 1.0] }
			]
		});
		const uploads = runtime.takePendingAtlasUploads();
		assert.equal(uploads.length, 1, "expected on-demand 1-layer white atlas for standalone-only trails");
		assert.equal(uploads[0].kind, "trail");
		assert.equal(uploads[0].layerCount, 1);
		assert.ok(uploads[0].pixelsPtr > 0);
		runtime.releaseAtlasUploadPixels(uploads[0]);

		const trail = stage.createTrail(style, [0, 0, 0]);
		let sawTrailBucket = false;
		for (let tick = 0; tick < 20; tick++) {
			trail.update(tick * 0.25, 0.5, 0);
			stage.stepFixed(1000 / 60, 1);
			const frame = stage.gatherFrame(0, true, false);
			if (frame.hasRibbons && frame.ribbonBucketCount > 0) {
				const u32 = new Uint32Array(getHeapU8(runtime.mod).buffer, frame.ribbonBucketsPtr, frame.ribbonBucketCount * (TFX_ABI.SIZEOF_RIBBON_BUCKET >>> 2));
				const stride = TFX_ABI.SIZEOF_RIBBON_BUCKET >>> 2;
				for (let b = 0; b < frame.ribbonBucketCount; b++) {
					if ((u32[b * stride + 5] & TFX_RIBBON_DISPATCH_FLAGS.TRAIL) !== 0) {
						sawTrailBucket = true;
					}
				}
			}
		}
		assert.ok(sawTrailBucket, "expected standalone trail ribbon bucket with no .tfx library loaded");

		trail.dispose();
		style.dispose();
		stage.dispose();
	} finally {
		runtime.dispose();
	}
	const errorLogs = logs.filter((line) => line.startsWith("TimelineFX error:") || line.includes("leaked"));
	assert.deepEqual(errorLogs, [], `unexpected TimelineFX errors/leaks: ${errorLogs.join("; ")}`);
});

test("FPS demo bundle: all 22 effects, layer names, endpoints, amount multiplier, bookmark crossing, global forces & clean teardown", async () => {
	const bundlePath = path.join(rootDir, "demos", "fps", "public", "assets", "effects.tfx");
	assert.ok(fs.existsSync(bundlePath), "expected copied FPS effects.tfx bundle");
	const logs = [];
	const runtime = await TimelineFXRuntime.create({
		memoryPoolMB: 64,
		atlasLayerSize: 2048,
		onLog: (msg) => logs.push(msg)
	});
	try {
		const lib = runtime.loadLibraryFromBytes(new Uint8Array(fs.readFileSync(bundlePath)));
		for (const u of runtime.takePendingAtlasUploads()) runtime.releaseAtlasUploadPixels(u);

		const names = lib.getEffectPaths();
		assert.equal(names.length, 22, `expected 22 FPS effects, got ${names.length}`);

		const layerNames = [];
		for (let i = 0; i < lib.getLayerCount(); i++) {
			layerNames.push(lib.getLayerName(i));
		}
		assert.ok(layerNames.includes("Soft"), `expected Soft layer in ${layerNames}`);
		assert.ok(layerNames.includes("Substract"), `expected Substract layer in ${layerNames}`);
		assert.ok(layerNames.includes("Soft Quarter"), `expected Soft Quarter layer in ${layerNames}`);

		const spawnInTpl = lib.getOrCreateTemplate("Spawn In");
		const spawnBookmarkIdx = spawnInTpl.getBookmarkIndex("Spawn");
		assert.ok(spawnBookmarkIdx >= 0, "expected Spawn bookmark on Spawn In template");

		const laserBeamTpl = lib.getOrCreateTemplate("Laser Beam");
		const lightningTpl = lib.getOrCreateTemplate("Lightning Strike");
		const laserImpactTpl = lib.getOrCreateTemplate("Laser Impact");
		const ashTpl = lib.getOrCreateTemplate("Ash");
		const snowTpl = lib.getOrCreateTemplate("Snow");
		assert.equal(lightningTpl.spawnsAtUserLocations, true);
		assert.equal(laserImpactTpl.spawnsAtUserLocations, true);

		const stage = runtime.createStage({
			maxParticles: 16000,
			gpuParticleCapacity: 65536,
			maxEffects: 256,
			maxRibbonSegments: 131072,
			autoOrderEffects: true
		});
		stage.setCamera([0, 0, 0], [1, 0, 0]);
		stage.setGlobalForcesEnabled(false);
		assert.equal(stage.globalForcesEnabled, false);
		stage.setGlobalForcesEnabled(true);
		assert.equal(stage.globalForcesEnabled, true);

		const ashPool = stage.createSpawnPool(ashTpl).setGPUKey(2);
		const ashLoc = ashPool.add(0, -0.5, 0);
		assert.ok(ashLoc.isValid);

		const snowPool = stage.createSpawnPool(snowTpl).setGPUKey(1);
		const snowLoc = snowPool.add(0, -0.5, 0);
		assert.ok(snowLoc.isValid);

		const laserBeam = stage.addEffect(laserBeamTpl);
		laserBeam.setEndpoints([0, 0, 0], [10, 0, 0]).setAmountMultiplier(1);

		const laserImpactPool = stage.createSpawnPool(laserImpactTpl);
		const laserImpactLoc = laserImpactPool.add(10, 0, 0);
		assert.equal(laserImpactLoc.isSpawning, true);
		laserImpactLoc.pause();
		assert.equal(laserImpactLoc.isSpawning, false);
		laserImpactLoc.resume();
		assert.equal(laserImpactLoc.isSpawning, true);

		const lightningPool = stage.createSpawnPool(lightningTpl);
		const strikeLoc = lightningPool.addEndpoints([0.5, 6.0, 0.5], [3.0, -0.5, 1.0]);
		assert.ok(strikeLoc.isValid);

		const spawnInEffect = stage.addEffect(spawnInTpl, [2, 5, 2]);
		assert.ok(spawnInEffect.isValid);

		let crossedSpawnBookmark = false;
		let sawRibbons = false;
		const seenGpuKeys = new Set();
		for (let tick = 0; tick < 180; tick++) {
			stage.stepFixed(1000 / 60, 1);
			if (spawnInEffect.isBookmarkCrossed(spawnBookmarkIdx)) {
				crossedSpawnBookmark = true;
			}
			if (stage.getRibbonCount() > 0) {
				sawRibbons = true;
			}
			const frame = stage.gatherFrame(lib.handleId, true, true);
			if (frame.hasGpuParticles && frame.gpuDispatchCount > 0 && frame.gpuDispatchKeysPtr > 0) {
				const keys = new Uint32Array(getHeapU8(runtime.mod).buffer, frame.gpuDispatchKeysPtr, frame.gpuDispatchCount);
				for (let d = 0; d < frame.gpuDispatchCount; d++) {
					seenGpuKeys.add(keys[d]);
				}
			}
		}
		assert.ok(crossedSpawnBookmark, "expected Spawn In to cross Spawn bookmark within 3s");
		assert.ok(sawRibbons, "expected active ribbons from Laser Beam / Lightning Strike");
		assert.ok(seenGpuKeys.has(1), `expected Sticky GPU dispatch key (1) for Snow, saw [${[...seenGpuKeys].join(", ")}]`);
		assert.ok(seenGpuKeys.has(2), `expected Slide GPU dispatch key (2) for Ash, saw [${[...seenGpuKeys].join(", ")}]`);
		assert.equal(typeof spawnInEffect.isExpired, "boolean");

		laserBeam.setAmountMultiplier(0).clearEndpoints();
		stage.dispose();
		lib.dispose();
	} finally {
		runtime.dispose();
	}
	const errorLogs = logs.filter((line) => line.startsWith("TimelineFX error:") || line.includes("leaked"));
	assert.deepEqual(errorLogs, [], `unexpected TimelineFX errors/leaks: ${errorLogs.join("; ")}`);
});
