// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";

/** Bounded provenance for consumers of an already evaluated Get. A path is a
 * profitability hint only. It never certifies the current value or its type. */
export function receiverPaths(body: NeutralInstr[], isRead: (op: Extract<NeutralInstr, { op: "call" }>) => boolean) {
  const writes = new Map<number, Array<[NeutralInstr[], number]>>();
  const visited = new WeakSet<NeutralInstr[]>();
  // A set/get pair can be erased together only if no read observes
  // a value from a different sequence, including exceptional successors.
  const exposedReads = new Set<number>();
  let containsGet = false;
  const scan = (ops: NeutralInstr[]): void => {
    if (visited.has(ops)) return;
    visited.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.get") {
        const previous = ops[i - 1];
        if (previous?.op !== "local.set" || previous.index !== op.index) exposedReads.add(op.index);
      }
      if (op.op === "call" && isRead(op)) containsGet = true;
      if (op.op === "local.set" || op.op === "local.tee") {
        const defs = writes.get(op.index) ?? [];
        defs.push([ops, i - 1]);
        writes.set(op.index, defs);
      }
      walkChildren(op, scan);
    }
  };
  scan(body);
  if (!containsGet) return;
  // A local can have many identical incoming aliases. Reuse its answer only at
  // the same depth so the remaining search limit and cycle cutoff stay exact.
  const answers: Map<number, boolean>[] = [];
  const fromProperty = (ops: NeutralInstr[], at: number, depth = 0): boolean => {
    if (depth > 10) return false;
    const op = ops[at];
    if (!op) return false;
    if (op.op === "call") return isRead(op);
    if (op.op === "local.tee") return fromProperty(ops, at - 1, depth + 1);
    if (op.op === "local.get") {
      const level = (answers[depth] ??= new Map<number, boolean>());
      const known = level.get(op.index);
      if (known !== undefined) return known;
      const sites = writes.get(op.index);
      const result = !!sites?.length && sites.every(([body, i]) => fromProperty(body, i, depth + 1));
      level.set(op.index, result);
      return result;
    }
    if (op.op === "block") return fromProperty(op.body, op.body.length - 1, depth + 1);
    if (op.op !== "if" || !op.else) return false;
    // A checked read returns its saved result on a hit. Primitive and
    // accessor misses can expand to arbitrary expressions. The consumer
    // still checks the representation of the value selected by the join.
    const input = ops[at - 2];
    const hit = op.else[0];
    if (
      ops[at - 1]?.op === "object.is_null" &&
      input?.op === "local.get" &&
      op.else.length === 1 &&
      hit?.op === "local.get" &&
      input.index === hit.index
    )
      return fromProperty(op.else, 0, depth + 1);
    return fromProperty(op.then, op.then.length - 1, depth + 1) && fromProperty(op.else, op.else.length - 1, depth + 1);
  };

  // A method result can be read as an object, then compared with an
  // earlier value (e.g. a loop's input). Track the two saved aliases back
  // to the same call on this sequence only. A successful property access
  // is a hint, never a proof: primitives can have properties too.
  function returnedBase(ops: NeutralInstr[], at: number): boolean {
    const left = ops[at];
    if (left?.op !== "local.get") return false;
    let compared = left.index;
    const bases = new Set<number>();
    for (let i = at - 1; i >= Math.max(0, at - 24); i--) {
      const op = ops[i]!;
      if (op.op === "call" && isRead(op)) {
        const base = ops[i - 3];
        if (base?.op === "local.get") bases.add(base.index);
      }
      if (op.op !== "local.set" && op.op !== "local.tee") continue;
      const source = ops[i - 1];
      const used = bases.delete(op.index);
      if (source?.op === "local.get") {
        if (used) bases.add(source.index);
        if (op.index === compared) compared = source.index;
      } else if (op.index === compared) return used && source?.op === "call";
    }
    return false;
  }

  return { fromProperty, exposedReads, returnedBase };
}

/** Both operands have already been evaluated. The proven arm requires a non-null
 * JS object on the right, e.g. a direct realm builtin. Otherwise test the actual
 * value and preserve primitive strict equality without a second observable Get. */
export function readIdentityComparison(
  typeIdx: number,
  rule: { kind: "proven" } | { kind: "guarded"; object: number; strictEq: number },
): WasmFunction<NeutralInstr> {
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const identity = sameObject(get(0), get(1));
  const fn: WasmFunction<NeutralInstr> = {
    name: "__same_read_builtin",
    typeIdx,
    exported: false,
    locals: [],
    body: identity,
  };
  if (rule.kind === "proven") return fn;
  return {
    ...fn,
    name: "__same_read_object",
    body: [
      get(1),
      { op: "object.is", type: rule.object },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: identity,
        else: [get(0), get(1), { op: "call", funcIdx: rule.strictEq }],
      },
    ],
  };
}

// A non-null object witness is unequal to null by ref.eq itself. Only
// foreign references outside eq need a separate false path. Both operands
// are already evaluated and are read from locals without further effects.
export function sameObject(other: NeutralInstr, witness: NeutralInstr): NeutralInstr[] {
  return [
    other,
    { op: "object.is", type: COMPARABLE_OBJECT, nullable: true },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        other,
        { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
        witness,
        { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
        { op: "object.same" },
      ],
      else: [{ op: "i32.const", value: 0 }],
    },
  ];
}

export function inlineReturnedIdentity(
  left: Extract<NeutralInstr, { op: "local.get" }>,
  right: Extract<NeutralInstr, { op: "local.get" }>,
  object: number,
  original: Extract<NeutralInstr, { op: "call" }>,
): NeutralInstr[] {
  return [
    left,
    { op: "object.is", type: object },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: sameObject(right, left),
      else: [left, right, original],
    },
  ];
}
