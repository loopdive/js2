// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) What an analysis of the whole program begins with: where the host enters, and what it finds there.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import { HeldReferences, type Shapes } from "./held-references.js";
import { expose, type PlaceFacts } from "./program-facts.js";

/** The memory and the globals of a program when the host enters it first. */
export interface Beginning {
  readonly image: Uint8Array;
  /** Where the first block of the image starts. */
  readonly start: number;
  /** Nothing for an object that whoever reads the global knows: the image need not have it. */
  global(index: number): number | bigint | undefined;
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
  program.globals.forEach(({ type }, index) => {
    const value = global(index);
    if (value !== undefined) held.inGlobal(index, type, value);
  });

  const enter = (handle: number): void => {
    const fn = physicalFunctionIndex(program, handle);
    expose({ facts, places }, fn, types.signature(program.functions[fn]!.typeIdx));
  };
  if (program.startFuncIdx !== undefined) enter(program.startFuncIdx);
  for (const { desc } of program.exports)
    if (desc.kind === "func") enter(desc.index);
    else if (desc.kind === "global") facts.write(places.global(desc.index), program.globals[desc.index]!.type, {});
}
