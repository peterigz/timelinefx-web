import type { TimelineFXWasmModule } from "../../wasm/abi.js";

export default function createTimelineFXModule(
	options?: Record<string, unknown>
): Promise<TimelineFXWasmModule>;
