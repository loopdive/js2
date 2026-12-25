// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9195) The clock of whoever embeds a compiled program: the capability `clock@1`, `env.__date_now`. A program that
 * reads the clock imports it; any other program stays closed.
 */
import { CLOCK_NOW, EMBEDDER_CLOCK } from "../../../shared/contracts/host-time.js";
import type { Import } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { isDropped } from "../../../wasm/physical/started-module.js";
import { contractPosition, importHostFunctions, openModule, replaceBody } from "../host-functions.js";

type Module = PhysicalModuleStorage & {
  platformCapabilityImportProvenance?: Map<Import, { readonly capabilityId: string; readonly providerId: string }>;
};

/** `program` that reads the clock of its embedder; its instructions belong to the new module afterwards. */
export function withHostClock<M extends Module>(program: M): M {
  const at = contractPosition(program, CLOCK_NOW);
  if (at === undefined || isDropped(program.functions[at]!)) return program;
  const module = openModule(program);
  const [clock] = importHostFunctions(module, [{ ...EMBEDDER_CLOCK, params: [], results: [{ kind: "f64" }] }]);
  module.platformCapabilityImportProvenance = new Map([[clock!, EMBEDDER_CLOCK]]);
  // A time value is a whole number, whatever the embedder answers.
  replaceBody(module, at, { locals: [], body: [{ op: "call", funcIdx: 0 }, { op: "f64.floor" }] });
  return module;
}

/** `program` that traps where it reads the clock: what depends on the time cannot run while compiling. */
export function trappingOnClock<M extends PhysicalModuleStorage>(program: M): M {
  const module = { ...program, functions: [...program.functions] };
  replaceBody(module, contractPosition(program, CLOCK_NOW), { locals: [], body: [{ op: "unreachable" }] });
  return module;
}
