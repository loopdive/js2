// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #8038 — a lowered sync generator's `gen.start` reads its own function object from its module home, so a test
// that lowers one function alone hands it this stand-in home.
import { irModuleGlobalBindingId, irSourceGlobalRef } from "../../src/ir/abi-bindings.js";
import type { ModuleBindingGlobal } from "../../src/ir/ast-lowering-plans.js";
import { irDynamic } from "../../src/ir/core/types.js";
import type { IrSourceId } from "../../src/ir/identity.js";

/** The home of a generator's function object: a module global of the dynamic carrier. */
export const TEST_GENERATOR_HOME: ModuleBindingGlobal = {
  globalRef: irSourceGlobalRef(
    irModuleGlobalBindingId("ir-source:v1:0000000000000000:entry:g.ts" as IrSourceId, 0),
    "g",
  ),
  tdzGlobalRef: null,
  globalName: "g",
  tdzGlobalName: null,
  type: irDynamic(),
};
