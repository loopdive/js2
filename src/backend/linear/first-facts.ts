// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) What an analysis of the whole program begins with: where the host enters, and what it finds there.

import type { ValType } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import { HeldReferences, type Shapes } from "./held-references.js";
import type { PlaceFacts } from "./program-facts.js";

/** The memory and the globals of a program when the host enters it first. */
export interface Beginning {
  readonly image: Uint8Array;
  /** Where the first block of the image starts. */
  readonly start: number;
  global(index: number): number | bigint;
}

export function tellFirstFacts(
  facts: PlaceFacts,
  program: PhysicalModuleStorage<NeutralInstr>,
  shapes: Shapes,
  { image, start, global }: Beginning,
): void {
  const { places, types } = shapes;
  const held = new HeldReferences(shapes, image, facts);
  held.inObjects(start);
  held.inCaches();
  program.globals.forEach(({ type }, index) => held.inGlobal(index, type, global(index)));

  const enter = (handle: number): void => {
    const fn = physicalFunctionIndex(program, handle);
    facts.reach(fn);
    const { params } = types.signature(program.functions[fn]!.typeIdx);
    params.forEach((type: ValType, index) => facts.write(places.parameter(fn, index), type, {}));
  };
  if (program.startFuncIdx !== undefined) enter(program.startFuncIdx);
  for (const { desc } of program.exports)
    if (desc.kind === "func") enter(desc.index);
    else if (desc.kind === "global") facts.write(places.global(desc.index), program.globals[desc.index]!.type, {});
}
