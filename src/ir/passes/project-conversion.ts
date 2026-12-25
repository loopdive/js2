// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { verifyIrIntrinsicSignature } from "../analysis/intrinsics.js";
import { irValueTypes } from "../analysis/value-types.js";
import {
  collectTerminatorUses,
  directUses,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrType,
  type IrInstrIntrinsic,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

/** (#9048) ToNumber of a value that is no object, or of one as NaN: the unbox runs no code of the program. */
export type ProjectedConversion = "js.value.to_boolean" | "js.number.unbox";

export const isPlainCarrier = (t: IrType | null | undefined) =>
  t?.kind === "val" && t.val.kind === "externref" && !t.typeRef;

/** A pass can append to an arm. A labeled exit must stay the last instruction of its own. */
export const endsInLabeledExit = (i: IrInstrIf) =>
  i.then.at(-1)?.kind === "br.label" || i.else.at(-1)?.kind === "br.label";

// Propagate demand backwards only when every use is the conversion. A second
// arm using the same value counts twice. A mixed use or an ungrounded cycle
// leaves an outstanding use and keeps the full value.
function conversionDemand(fn: IrFunction, id: ProjectedConversion, nativeBoolean: boolean) {
  const boxes = new Map<IrValueId, IrValueId>();
  const canonical = new Set<IrValueId>();
  const candidates = new Map<IrValueId, { join: IrInstrIf; remaining: number }>();
  const tests = new Set<IrInstrIntrinsic>();
  let types: ReturnType<typeof irValueTypes> | undefined;
  forEachBodyInstruction(fn, (i) => {
    if (i.kind === "raw.wasm") nativeBoolean = false;
    if (i.result === null || i.alloc !== undefined) return;
    if (nativeBoolean) {
      if (
        i.kind === "intrinsic" &&
        i.id === "js.boolean.box" &&
        !i.provider &&
        !verifyIrIntrinsicSignature(i, (types ??= irValueTypes(fn))).length &&
        types.has(i.args[0]!)
      )
        boxes.set(i.result, i.args[0]!);
      // The Boolean brand alone is not a proof of a physical 0/1 bit.
      if (
        i.resultType?.kind === "val" &&
        i.resultType.val.kind === "i32" &&
        !i.resultType.val.boolean &&
        ((i.kind === "unary" && i.op === "i32.eqz") ||
          (i.kind === "binary" && /^(i32|f64)\.(eq|ne|lt|gt|le|ge)(_s|_u)?$/.test(i.op)))
      )
        canonical.add(i.result);
    }
    if (i.kind === "if" && isPlainCarrier(i.resultType) && !endsInLabeledExit(i))
      candidates.set(i.result, { join: i, remaining: 0 });
    if (
      i.kind === "intrinsic" &&
      i.id === id &&
      !i.provider &&
      !verifyIrIntrinsicSignature(i, (types ??= irValueTypes(fn))).length &&
      types.has(i.args[0]!)
    )
      tests.add(i);
  });
  if (!nativeBoolean) boxes.clear();
  const demand = new Map<IrValueId, IrInstrIntrinsic>();
  for (const b of fn.blocks) for (const v of collectTerminatorUses(b)) candidates.delete(v);
  if (!tests.size || !candidates.size) return { tests, demand, boxes, canonical };
  forEachBodyInstruction(fn, (i) => {
    for (const v of directUses(i)) {
      const entry = candidates.get(v);
      if (entry) entry.remaining++;
    }
  });
  const pending: [IrInstrIf, IrInstrIntrinsic][] = [];
  function consume(v: IrValueId, test: IrInstrIntrinsic) {
    const entry = candidates.get(v);
    if (entry && --entry.remaining === 0) {
      // A legal join can hide an arm with a different logical carrier. Both
      // new intrinsic arguments must satisfy the direct externref contract.
      if (!isPlainCarrier(types!.get(entry.join.thenValue)) || !isPlainCarrier(types!.get(entry.join.elseValue)))
        return;
      demand.set(v, test);
      pending.push([entry.join, test]);
    }
  }
  for (const test of tests) consume(test.args[0]!, test);
  for (const [join, test] of pending) {
    consume(join.thenValue, test);
    consume(join.elseValue, test);
  }
  return { tests, demand, boxes, canonical };
}

/** Such a conversion is pure and observes the evaluated SSA snapshot. Each nested arm,
 * loop or exception buffer can reuse dominating tests but publishes no facts
 * to its siblings. A fresh read of a mutable location has its own SSA id. */
export function projectConversion(fn: IrFunction, id: ProjectedConversion, nativeBoolean = false): IrFunction {
  if (fn.asyncPlan) return fn;
  const { tests, demand, boxes, canonical } = conversionDemand(fn, id, nativeBoolean);
  if (!tests.size || (tests.size < 2 && !demand.size && !boxes.size)) return fn;
  const rename = new Map<IrValueId, IrValueId>();
  const facts = new Map<IrValueId, IrValueId>();
  const trail: IrValueId[] = [];
  let valueCount = fn.valueCount;
  let folded = false;
  const conditions = new Map<IrValueId, boolean>();
  function branch(cond: IrValueId, taken: boolean, buffer: readonly IrInstr[], finish?: (body: IrInstr[]) => void) {
    const saved = conditions.get(cond);
    conditions.set(cond, taken);
    const body = rewrite(buffer, finish);
    if (saved === undefined) conditions.delete(cond);
    else conditions.set(cond, saved);
    return body;
  }
  // Also used for the truth tests synthesized at the ends of projected arms.
  function emitTest(test: IrInstrIntrinsic, input: IrValueId, result: IrValueId, out: IrInstr[]): IrValueId {
    const raw = boxes.get(input);
    if (raw === undefined) {
      out.push(input === test.args[0] && result === test.result ? test : { ...test, args: [input], result });
      return result;
    }
    folded = true;
    const known = conditions.get(raw);
    const resultType = test.resultType;
    if (known !== undefined)
      out.push({ kind: "const", value: { kind: "i32", value: Number(known) }, result, resultType });
    else if (canonical.has(raw)) return raw;
    else {
      const inverted = valueCount++ as IrValueId;
      out.push(
        { kind: "unary", op: "i32.eqz", rand: raw, result: inverted, resultType },
        { kind: "unary", op: "i32.eqz", rand: inverted, result, resultType },
      );
    }
    return result;
  }
  function rewrite(ops: readonly IrInstr[], finish?: (body: IrInstr[]) => void): IrInstr[] {
    const start = trail.length;
    const out: IrInstr[] = [];
    for (const i of ops) {
      if (i.kind === "intrinsic" && tests.has(i)) {
        const input = i.args[0]!;
        const converted = demand.has(input) ? input : facts.get(input);
        if (converted !== undefined) {
          rename.set(i.result!, converted);
          continue;
        }
        const emitted = emitTest(i, input, i.result!, out);
        if (emitted !== i.result) rename.set(i.result!, emitted);
        facts.set(input, emitted);
        trail.push(input);
        continue;
      }
      const test = i.kind === "if" && i.result !== null && demand.get(i.result);
      if (i.kind === "if" && test) {
        const arm = (taken: boolean, buffer: readonly IrInstr[], value: IrValueId): [IrInstr[], IrValueId] => {
          let result!: IrValueId;
          const body = branch(i.cond, taken, buffer, (end) => {
            const known = demand.has(value) ? value : facts.get(value);
            result = known ?? emitTest(test, value, valueCount++ as IrValueId, end);
          });
          return [body, result];
        };
        const [then, thenValue] = arm(true, i.then, i.thenValue);
        const [otherwise, elseValue] = arm(false, i.else, i.elseValue);
        out.push({ ...i, then, thenValue, else: otherwise, elseValue, resultType: test.resultType });
      } else if (boxes.size && (i.kind === "if" || i.kind === "if.stmt")) {
        out.push({ ...i, then: branch(i.cond, true, i.then), else: branch(i.cond, false, i.else) });
      } else out.push(mapNestedBuffers(i, (buffer) => rewrite(buffer)));
    }
    finish?.(out);
    while (trail.length > start) facts.delete(trail.pop()!);
    return out;
  }
  const blocks = fn.blocks.map((b) => ({ ...b, instrs: rewrite(b.instrs) }));
  if (!rename.size && !folded) return fn;
  return {
    ...fn,
    valueCount,
    blocks: blocks.map((b) => ({
      ...b,
      instrs: b.instrs.map((i) => renameInstrOperands(i, rename)),
      terminator: renameTerminatorOperands(b.terminator, rename),
    })),
  };
}
