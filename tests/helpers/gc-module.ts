// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { WasmModule } from "../../src/ir/types.js";
import type { LoweredInstr } from "../../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../src/wasm/physical/module-reservations.js";
import { neutralProgram } from "../../src/wasm/physical/neutral-program.js";
import { gcProgram } from "../../src/wasm/physical/neutral-to-gc.js";
import { packModule, unpackModule } from "../../src/wasm/physical/packed-code.js";
import { toGcModule } from "../../src/wasm/physical/packed-gc-form.js";

/** A neutral program with its code in columns. */
export const inColumns = <M extends PhysicalModuleStorage<LoweredInstr>>(program: M) =>
  packModule(program, false, "neutral");

/** A neutral program as WasmGC has it. */
export const inGcForm = <M extends PhysicalModuleStorage<LoweredInstr>>(program: M) =>
  gcProgram(unpackModule<M>(toGcModule(inColumns(program))));

/** (#8446) An emitted Prepared module as WasmGC writes it, without the program passes. */
export const gcModule = (module: WasmModule) => inGcForm(neutralProgram(module));
