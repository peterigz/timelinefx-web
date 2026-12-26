import createTimelineFXModule from "../generated/wasm/timelinefx_wasm.js";
import { verifyABILayout, type TimelineFXWasmModule } from "./abi.js";

export interface LoadWasmOptions {
	wasmUrl?: string | URL;
	locateFile?: (filename: string, prefix: string) => string;
}

export async function loadTimelineFXWasm(options: LoadWasmOptions = {}): Promise<TimelineFXWasmModule> {
	const wasmHref = options.wasmUrl
		? String(options.wasmUrl)
		: new URL("../generated/wasm/timelinefx_wasm.wasm", import.meta.url).href;

	const mod = await createTimelineFXModule({
		locateFile: options.locateFile ?? ((filename: string, prefix: string) => {
			if (filename.endsWith(".wasm")) {
				return wasmHref;
			}
			return prefix + filename;
		})
	});
	verifyABILayout(mod);
	return mod;
}
