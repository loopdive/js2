// A compiled program as a function. Workers compile WebAssembly ahead of time and hand over the module.
import program from "./program.wasm";
// Not `wrapExports` of "@loopdive/js2/runtime", which brings the whole compiler with it (#8919).
import { splitValueBridge } from "../../../src/runtime/value-bridge.ts";

export const start = () => splitValueBridge(new WebAssembly.Instance(program, {}).exports, true).wrapped.handle;
