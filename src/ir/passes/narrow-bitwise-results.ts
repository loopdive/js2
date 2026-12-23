// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  collectTerminatorUses,
  directUses,
  forEachInstrDeep,
  mapNestedBuffers,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { irVal } from "../core/types.js";

/** The operators that read their operands' low 32 bits only. */
export const WORD_OPERATORS: ReadonlySet<IrBinop> = new Set([
  "js.bitand",
  "js.bitor",
  "js.bitxor",
  "js.shl",
  "js.shr_s",
  "js.shr_u",
]);
const word = irVal({ kind: "i32" });
const consumesWord = (i: IrInstr) => i.kind === "binary" && WORD_OPERATORS.has(i.op);

/**
 * The low 32 bits suffice for another bitwise operand or a nonzero test, even
 * after >>>. Keep the original JS operation and operand coercions. A single
 * use that observes the numeric magnitude keeps the f64 result for all users.
 */
export function narrowBitwiseResults(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const producers: IrInstr[] = [];
  const users = new Map<IrValueId, IrInstr[]>();
  const zeros = new Set<IrValueId>();
  const scan = (visit: (i: IrInstr) => void) => {
    for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
  };

  // An if names its arm results before their definitions in a deep walk.
  // Index only candidates and their possible abs intermediates first.
  scan((i) => {
    if (i.result === null || i.resultType?.kind !== "val" || i.resultType.val.kind !== "f64" || i.resultType.typeRef)
      return;
    if (i.kind === "const") {
      if (i.value.kind === "f64" && i.value.value === 0) zeros.add(i.result);
      return;
    }
    if (consumesWord(i)) producers.push(i);
    else if (i.kind !== "unary" || i.op !== "f64.abs") return;
    users.set(i.result, []);
  });
  if (!producers.length) return fn;
  for (const block of fn.blocks) for (const v of collectTerminatorUses(block)) users.delete(v);
  scan((i) => {
    for (const v of directUses(i)) users.get(v)?.push(i);
  });

  // abs(x) > 0 is equivalent to !!x for a proven integer. Do not change
  // abs if any consumer needs the magnitude or compares a different bound.
  const acceptsWord = (i: IrInstr): boolean => {
    if (consumesWord(i)) return true;
    if (i.kind !== "unary" || i.op !== "f64.abs" || i.result === null) return false;
    const tests = users.get(i.result);
    return (
      !!tests?.length &&
      tests.every(
        (t) =>
          t.kind === "binary" &&
          t.op === "f64.gt" &&
          t.lhs === i.result &&
          zeros.has(t.rhs) &&
          t.result !== null &&
          t.resultType?.kind === "val" &&
          t.resultType.val.kind === "i32",
      )
    );
  };
  const edits = new Map<IrInstr, IrInstr>();
  for (const producer of producers) {
    const uses = users.get(producer.result!);
    if (!uses?.length || !uses.every(acceptsWord)) continue;
    edits.set(producer, { ...producer, resultType: word });
    for (const use of uses) {
      if (use.kind !== "unary") continue;
      edits.set(use, { ...use, op: "i32.eqz", resultType: word });
      for (const test of users.get(use.result!)!) {
        edits.set(test, {
          kind: "unary",
          op: "i32.eqz",
          rand: use.result!,
          result: test.result,
          resultType: test.resultType,
          site: test.site,
        });
      }
    }
  }
  if (!edits.size) return fn;
  const apply = (buf: readonly IrInstr[]): readonly IrInstr[] =>
    buf.map((i) => mapNestedBuffers(edits.get(i) ?? i, apply));
  return { ...fn, blocks: fn.blocks.map((b) => ({ ...b, instrs: apply(b.instrs) })) };
}
