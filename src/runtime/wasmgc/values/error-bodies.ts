// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** The registered name read, in either the host or native string representation. */
export type ErrorNameValue =
  | { readonly kind: "global"; readonly index: number; readonly representation: "gc" | "externref" }
  | { readonly kind: "callable"; readonly handle: number; readonly representation: "gc" }
  | { readonly kind: "argument"; readonly index: number; readonly representation: "externref" }
  /** Leaves the name as an externref. */
  | { readonly kind: "instructions"; readonly instructions: readonly NeutralInstr[] };

function nameInstrs(name: ErrorNameValue): readonly NeutralInstr[] {
  if (name.kind === "instructions") return name.instructions;
  if (name.kind === "argument") return [{ op: "local.get", index: name.index }];
  const read: NeutralInstr =
    name.kind === "global" ? { op: "global.get", index: name.index } : { op: "call", funcIdx: name.handle };
  return name.representation === "gc" ? [read, { op: "value.from_object" }] : [read];
}

/**
 * (#6651 cluster C) The `message` slot producer.
 *
 * §20.5.1.1 step 3 defines `message` **only when the argument is not
 * `undefined`**, so `new Error()` and `new Error(undefined)` have no own
 * `message` while `new Error("m")` does. `fillErrorStructMessageOwnPropArms`
 * already answers `hasOwnProperty`/gOPD/`delete` from "field 1 is non-null",
 * which makes this the one place the distinction has to be made.
 *
 * The plain `local.get 0` is correct only when the caller can pass an absent
 * argument as a NULL externref. A derived builtin subclass cannot: the
 * implicit `class Err extends TypeError {}` forwarder has a fixed arity, so
 * `new Err()` pads slot 0 with the canonical `undefined` singleton and the
 * field came out non-null. Callers that can tell the two apart pass a
 * `messageSlot` that maps `undefined` back to null.
 */
export function buildErrorConstructorBody(
  structIdx: number,
  tagValue: number,
  argCount: number,
  name: ErrorNameValue,
  /** Replaces the bare `local.get 0` read of the message argument. */
  messageSlot?: readonly NeutralInstr[],
): NeutralInstr[] {
  const messageInstrs: NeutralInstr[] =
    argCount > 0
      ? messageSlot !== undefined
        ? [...messageSlot]
        : [{ op: "local.get", index: 0 }]
      : [{ op: "value.null" }];
  return [
    { op: "i32.const", value: tagValue },
    ...messageInstrs,
    ...nameInstrs(name),
    // Preserve the existing stack initializer and lazy property bag.
    { op: "value.null" },
    { op: "i32.const", value: -1 },
    { op: "value.null" },
    { op: "record.new", type: structIdx },
    { op: "value.from_object" },
  ];
}
