// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { WasmModule } from "../../src/ir/types.js";
import { neutralProgram } from "../../src/wasm/physical/neutral-program.js";
import { encodableProgram, gcProgram } from "../../src/wasm/physical/neutral-to-gc.js";

/** (#8446) An emitted Prepared module as WasmGC writes it, without the program passes. */
export const gcModule = (module: WasmModule) => gcProgram(encodableProgram(neutralProgram(module)));
