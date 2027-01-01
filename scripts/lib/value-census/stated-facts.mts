// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The parts of today's facts that state something at a node of the program. The census counts a place where
// one of them does, and the comparison with the answers says of each part what it compares (`todays-facts.mts`): a
// part that is added here has to be named there.
import type { SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { ts } from "../../../src/ts-api.ts";

export const STATING = [
  "accesses",
  "choices",
  "indexed",
  "keptReads",
  "calls",
  "mixedCalls",
  "constructions",
  "generalConstructions",
  "instanceTests",
] as const satisfies readonly (keyof SealedView)[];

export type StatingPart = (typeof STATING)[number];

export const statesAt = (view: SealedView, node: ts.Node): boolean =>
  STATING.some((part) => (view[part] as { has(node: ts.Node): boolean }).has(node));
