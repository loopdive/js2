// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What the code of a function contains, remembered with its body (#9375): a pass asks here before it walks a
// function, and leaves the functions alone that hold nothing it looks for. A pass that changes a function answers a
// new body, so a remembered answer stays true for as long as its body is in use, also in the next build.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { walkInstructionDag } from "../model/instruction-walk.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { physicalFunctionIndex } from "./validate-module.js";

type Body = readonly NeutralInstr[];
type Op = NeutralInstr["op"];

export interface BodyContents {
  readonly ops: ReadonlySet<Op>;
  /** What direct calls name, tail calls included: an index or a stable handle, as written. */
  readonly callees: ReadonlySet<number>;
  /** What `function.value` instructions name, as written. */
  readonly values: ReadonlySet<number>;
}

function contentsOf(body: Body): BodyContents {
  const ops = new Set<Op>();
  const callees = new Set<number>();
  const values = new Set<number>();
  walkInstructionDag(body, (op) => {
    ops.add(op.op);
    if (op.op === "call" || op.op === "return_call") callees.add(op.funcIdx);
    else if (op.op === "function.value") values.add(op.function);
  });
  return { ops, callees, values };
}

const equalSets = (a: ReadonlySet<unknown>, b: ReadonlySet<unknown>) =>
  a.size === b.size && [...a].every((entry) => b.has(entry));

const known = new WeakMap<Body, BodyContents>();

export function bodyContents(body: Body): BodyContents {
  const before = known.get(body);
  if (before && !preparedValidationEnabled()) return before;
  const contents = contentsOf(body);
  if (
    before &&
    !(
      equalSets(before.ops, contents.ops) &&
      equalSets(before.callees, contents.callees) &&
      equalSets(before.values, contents.values)
    )
  )
    throw new Error("body contents: code changed in place after a pass asked what it contains");
  known.set(body, contents);
  return contents;
}

export const containsAny = (body: Body, ...ops: Op[]): boolean => {
  const contents = bodyContents(body);
  return ops.some((op) => contents.ops.has(op));
};

/** Resolved function indices; one that is `undefined` stands for no function. */
type Targets = Pick<ReadonlySet<number>, "has"> | readonly (number | undefined)[];

const naming = (part: "callees" | "values") => (mod: PhysicalModuleStorage<unknown>, targets: Targets) => {
  const wanted = "has" in targets ? targets : new Set(targets);
  return (body: Body): boolean => {
    for (const handle of bodyContents(body)[part]) if (wanted.has(physicalFunctionIndex(mod, handle))) return true;
    return false;
  };
};

/** Tells whether a body calls a function of `mod` whose resolved index is one of `targets`. */
export const callersOf = naming("callees");

/** Tells whether a body takes a function of `mod` whose resolved index is one of `targets` as a value. */
export const holdersOf = naming("values");
