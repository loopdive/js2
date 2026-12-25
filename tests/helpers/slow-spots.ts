// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { finalIr } from "../../scripts/annotate-ir.mts";
import { type SlowSpot, type SourceFunction, sourceFunctions } from "../../src/ir/text/slow-spots.js";
import { entryText } from "../../src/ir/text/source-units.js";

export type FoundSpot = SlowSpot & { readonly functionName: string };

/** The functions of a program of one file. */
export function functionsOf(fileName: string, source: string): SourceFunction[] {
  const program = finalIr(fileName, source);
  return sourceFunctions(program, entryText(program, source));
}

/** The slow places of a program of one file, the most costly first. */
export function findSlowSpots(fileName: string, source: string): FoundSpot[] {
  return functionsOf(fileName, source)
    .flatMap(({ name, spots }) => spots.map((spot) => ({ ...spot, functionName: name })))
    .sort((a, b) => b.cost - a.cost);
}
