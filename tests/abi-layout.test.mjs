import test from "node:test";
import assert from "node:assert/strict";
import { loadTimelineFXWasm } from "../dist/wasm/loadWasm.js";
import { TFX_ABI, verifyABILayout, getHeapU32 } from "../dist/wasm/abi.js";

test("WASM ABI struct sizes and offsets match C static_asserts", async () => {
	const mod = await loadTimelineFXWasm();
	verifyABILayout(mod);
	const ptr = mod._tfx_web_GetABILayoutPointer();
	const u32 = getHeapU32(mod);
	const b = ptr >>> 2;
	assert.equal(u32[b + 0], TFX_ABI.VERSION);
	assert.equal(u32[b + 5], TFX_ABI.SIZEOF_FRAME_SNAPSHOT);
	assert.equal(u32[b + 11], TFX_ABI.RIBBON_GLOBALS_LERP_OFFSET);
});
