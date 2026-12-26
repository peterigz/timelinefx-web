import { getHeapU8, type TimelineFXWasmModule } from "../wasm/abi.js";
import type { PendingAtlasUpload } from "../core/types.js";

function computeMipCount(size: number): number {
	let mips = 1;
	while ((size >> mips) > 0) {
		mips++;
	}
	return mips;
}

//2x2 box filter matching tfx_impl_webgpu__downsample in tfx_impl_webgpu.cpp
function downsampleBox2x2(source: Uint8Array, sourceOffset: number, sourceSize: number, destination: Uint8Array, destOffset: number): void {
	const destSize = sourceSize > 1 ? sourceSize >>> 1 : 1;
	const last = sourceSize - 1;
	let out = destOffset;
	for (let y = 0; y < destSize; y++) {
		const y0 = (y * 2 < last ? y * 2 : last) * sourceSize * 4;
		const y1 = (y * 2 + 1 < last ? y * 2 + 1 : last) * sourceSize * 4;
		for (let x = 0; x < destSize; x++) {
			const x0 = (x * 2 < last ? x * 2 : last) * 4;
			const x1 = (x * 2 + 1 < last ? x * 2 + 1 : last) * 4;
			const i00 = sourceOffset + y0 + x0;
			const i10 = sourceOffset + y0 + x1;
			const i01 = sourceOffset + y1 + x0;
			const i11 = sourceOffset + y1 + x1;
			destination[out++] = (source[i00] + source[i10] + source[i01] + source[i11] + 2) >>> 2;
			destination[out++] = (source[i00 + 1] + source[i10 + 1] + source[i01 + 1] + source[i11 + 1] + 2) >>> 2;
			destination[out++] = (source[i00 + 2] + source[i10 + 2] + source[i01 + 2] + source[i11 + 2] + 2) >>> 2;
			destination[out++] = (source[i00 + 3] + source[i10 + 3] + source[i01 + 3] + source[i11 + 3] + 2) >>> 2;
		}
	}
}

export class TimelineFXAtlasManager {
	private readonly device: GPUDevice;
	private readonly queue: GPUQueue;
	private texture: GPUTexture | null = null;
	private textureView: GPUTextureView | null = null;
	private layerSize = 0;
	private layerCapacity = 0;
	private mipCount = 1;
	private mipScratch: Uint8Array<ArrayBuffer> = new Uint8Array(0);
	private generation = 0;

	constructor(device: GPUDevice) {
		this.device = device;
		this.queue = device.queue;
	}

	get view(): GPUTextureView | null {
		return this.textureView;
	}

	get resourceGeneration(): number {
		return this.generation;
	}

	get size(): number {
		return this.layerSize;
	}

	get capacity(): number {
		return this.layerCapacity;
	}

	private ensureCapacity(layerSize: number, neededLayers: number): void {
		if (this.texture && this.layerSize === layerSize && neededLayers <= this.layerCapacity) {
			return;
		}
		if (this.texture && this.layerSize !== layerSize) {
			throw new Error(`TimelineFX atlas layer size mismatch: existing ${this.layerSize}px, upload ${layerSize}px`);
		}

		const newCapacity = Math.max(neededLayers, this.layerCapacity === 0 ? Math.max(4, neededLayers) : this.layerCapacity + Math.ceil(this.layerCapacity / 2));
		const mipCount = computeMipCount(layerSize);
		const newTexture = this.device.createTexture({
			label: "TimelineFX Shape Atlas",
			size: { width: layerSize, height: layerSize, depthOrArrayLayers: newCapacity },
			mipLevelCount: mipCount,
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC
		});

		const oldTexture = this.texture;
		const oldLayers = this.layerCapacity;
		if (oldTexture && oldLayers > 0) {
			//Submit copy immediately before any subsequent queue.writeTexture writes into newTexture
			const encoder = this.device.createCommandEncoder({ label: "TimelineFX Atlas Grow Copy" });
			let mipSize = layerSize;
			for (let mip = 0; mip < mipCount; mip++) {
				encoder.copyTextureToTexture(
					{ texture: oldTexture, mipLevel: mip, origin: { x: 0, y: 0, z: 0 } },
					{ texture: newTexture, mipLevel: mip, origin: { x: 0, y: 0, z: 0 } },
					{ width: mipSize, height: mipSize, depthOrArrayLayers: oldLayers }
				);
				mipSize = mipSize > 1 ? mipSize >>> 1 : 1;
			}
			this.queue.submit([encoder.finish()]);
			oldTexture.destroy();
		}

		this.texture = newTexture;
		this.textureView = newTexture.createView({
			format: "rgba8unorm",
			dimension: "2d-array",
			mipLevelCount: mipCount,
			arrayLayerCount: newCapacity,
			aspect: "all"
		});
		this.layerSize = layerSize;
		this.layerCapacity = newCapacity;
		this.mipCount = mipCount;
		this.generation++;

		const scratchNeeded = (layerSize * layerSize * 4) >>> 1;
		if (this.mipScratch.byteLength < scratchNeeded) {
			this.mipScratch = new Uint8Array(scratchNeeded);
		}
	}

	upload(mod: TimelineFXWasmModule, upload: PendingAtlasUpload): void {
		if (!upload.pixelsPtr || upload.layerCount === 0 || upload.layerSize === 0) {
			return;
		}
		this.ensureCapacity(upload.layerSize, upload.firstLayer + upload.layerCount);
		const texture = this.texture!;
		const heap = getHeapU8(mod) as Uint8Array<ArrayBuffer>;
		const layerBytes = upload.layerSize * upload.layerSize * 4;

		for (let layer = 0; layer < upload.layerCount; layer++) {
			const targetLayer = upload.firstLayer + layer;
			const srcOffset = upload.pixelsPtr + layer * layerBytes;
			let size = upload.layerSize;

			this.queue.writeTexture(
				{ texture, mipLevel: 0, origin: { x: 0, y: 0, z: targetLayer } },
				heap.subarray(srcOffset, srcOffset + layerBytes),
				{ bytesPerRow: size * 4, rowsPerImage: size },
				{ width: size, height: size, depthOrArrayLayers: 1 }
			);

			let prevBuf: Uint8Array = heap;
			let prevOffset = srcOffset;
			let dstOffset = 0;
			for (let mip = 1; mip < this.mipCount; mip++) {
				downsampleBox2x2(prevBuf, prevOffset, size, this.mipScratch, dstOffset);
				size = size > 1 ? size >>> 1 : 1;
				const mipBytes = size * size * 4;
				this.queue.writeTexture(
					{ texture, mipLevel: mip, origin: { x: 0, y: 0, z: targetLayer } },
					this.mipScratch.subarray(dstOffset, dstOffset + mipBytes),
					{ bytesPerRow: size * 4, rowsPerImage: size },
					{ width: size, height: size, depthOrArrayLayers: 1 }
				);
				prevBuf = this.mipScratch;
				prevOffset = dstOffset;
				dstOffset += mipBytes;
			}
		}
	}

	dispose(): void {
		if (this.texture) {
			this.texture.destroy();
			this.texture = null;
		}
		this.textureView = null;
		this.layerSize = 0;
		this.layerCapacity = 0;
		this.mipScratch = new Uint8Array(0);
	}
}
