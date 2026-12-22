// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkChildren, rewriteChildren } from "../../../wasm/model/instruction-walk.js";

import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";

const get = (index: number): PlainInstr => ({ op: "local.get", index });
interface Demand {
  flag?: number;
  payload?: number;
}
interface Fact {
  demand: Demand;
  proven: boolean;
}
type Facts = Map<number, Fact>;

/** Model the closed primitive guard used by ToNumber. The only bypassed
 * instructions are primitive tests on one local and a numeric unbox. The
 * fallback must contain no labels targeting an outer block, since it moves
 * under one additional if. Its calls and writes run in their original order. */
function conversion(ops: NeutralInstr[], start: number, local: number, native: NumericProjection) {
  let k = start,
    count = 0,
    number = false;
  for (;;) {
    const arg = ops[k],
      test = ops[k + 1];
    if (arg?.op !== "local.get" || arg.index !== local || !test || !native.isPrimitiveTest(test)) break;
    if (count && ops[k + 2]?.op !== "i32.or") break;
    number ||= native.isNumber(test);
    k += count ? 3 : 2;
    count++;
  }
  const op = ops[k];
  if (
    !number ||
    count < 2 ||
    op?.op !== "if" ||
    op.blockType.kind !== "val" ||
    op.blockType.type.kind !== "f64" ||
    op.then.length !== 2 ||
    op.then[0]?.op !== "local.get" ||
    op.then[0].index !== local ||
    !native.isUnbox(op.then[1]) ||
    !op.else?.every((t) => t.op === "local.get" || t.op === "local.set" || t.op === "call")
  )
    return;
  return { op, end: k };
}

/** A child shared by distinct parents has no unique dominating input.
 * Compute the writes for each physical body once, including nested branches. */
function localEffects(body: NeutralInstr[], native: NumericProjection) {
  const writes = new WeakMap<NeutralInstr[], Set<number>>();
  const shared = new WeakSet<NeutralInstr[]>();
  const tested = new Set<number>();
  let boxesLiteral = false;
  function visit(ops: NeutralInstr[]): Set<number> {
    const prior = writes.get(ops);
    if (prior) {
      shared.add(ops);
      return prior;
    }
    const targets = new Set<number>();
    writes.set(ops, targets);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.op === "local.get" && native.isNumber(ops[i + 1])) tested.add(op.index);
      if (op.op === "f64.const" && native.isBox(ops[i + 1])) boxesLiteral = true;
      if (op.op === "local.set" || op.op === "local.tee") targets.add(op.index);
      walkChildren(op, (child) => {
        for (const index of visit(child)) targets.add(index);
      });
    }
    return targets;
  }
  visit(body);
  return {
    tested,
    boxesLiteral,
    shared,
    invalidate(op: NeutralInstr, facts: Facts) {
      if (op.op === "local.set" || op.op === "local.tee") facts.delete(op.index);
      walkChildren(op, (child) => {
        for (const index of writes.get(child)!) facts.delete(index);
      });
    },
  };
}

function specialize(
  fn: WasmFunction<NeutralInstr>,
  paramCount: number,
  native: NumericProjection,
): WasmFunction<NeutralInstr> {
  const { tested, boxesLiteral, shared, invalidate } = localEffects(fn.body, native);
  if (!tested.size && !boxesLiteral) return fn;
  const locals = fn.locals.slice();
  function add(kind: "i32" | "f64") {
    const index = paramCount + locals.length;
    locals.push({ name: "numberRegion" + index, type: { kind } });
    return index;
  }

  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[], incoming: Facts): NeutralInstr[] {
    const old = cache.get(ops);
    if (old) return old;
    const facts: Facts = shared.has(ops) ? new Map() : new Map(incoming);
    const out: NeutralInstr[] = [];
    // Resolve each producer only after all dominated consumers have been
    // visited. An unrelated unbox of a later definition cannot demand a payload.
    const producers = new Map<number, Demand>();
    function test(index: number) {
      const known = facts.get(index);
      if (known) {
        out.push(known.proven ? { op: "i32.const", value: 1 } : get((known.demand.flag ??= add("i32"))));
        return known;
      }
      const fact: Fact = { demand: {}, proven: false };
      facts.set(index, fact);
      out.push(get(index));
      producers.set(out.length, fact.demand);
      out.push(native.test());
      return fact;
    }
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      // Fold only the immediate signed i31 arm of buildBoxNumberBody.
      // Negative zero needs its original f64 sign bit.
      if (
        op.op === "f64.const" &&
        native.isBox(ops[i + 1]) &&
        Number.isInteger(op.value) &&
        !Object.is(op.value, -0) &&
        op.value >= -0x40000000 &&
        op.value < 0x40000000
      ) {
        out.push({ op: "i32.const", value: op.value }, { op: "integer.box" });
        i++;
        continue;
      }
      if (op.op === "local.get" && tested.has(op.index)) {
        const index = op.index;
        const known = facts.get(index);
        if (known?.proven && native.isUnbox(ops[i + 1])) {
          out.push(get((known.demand.payload ??= add("f64"))));
          i++;
          continue;
        }
        const convert = conversion(ops, i, index, native);
        if (convert) {
          const { demand } = test(index);
          out.push({
            op: "if",
            blockType: convert.op.blockType,
            then: [get((demand.payload ??= add("f64")))],
            else: ops.slice(i, convert.end + 1),
          });
          invalidate(convert.op, facts);
          i = convert.end;
          continue;
        }
        if (native.isNumber(ops[i + 1])) {
          const fact = test(index);
          const branch = ops[i + 2];
          if (branch?.op === "if") {
            const yes = new Map(facts);
            yes.set(index, { demand: fact.demand, proven: true });
            out.push({
              ...branch,
              then: rewrite(branch.then, yes),
              ...(branch.else && { else: rewrite(branch.else, facts) }),
            });
            invalidate(branch, facts);
            i += 2;
          } else i++;
          continue;
        }
      }
      // A backedge or exception can reach the child after a partial write.
      // All child writes are also barriers at the normal join. Calls cannot
      // mutate this activation's locals or the immutable Number payload.
      if (op.op === "loop" || op.op === "try_table") invalidate(op, facts);
      out.push(rewriteChildren(op, (child) => rewrite(child, facts)));
      invalidate(op, facts);
    }
    const result: NeutralInstr[] = [];
    for (let i = 0; i < out.length; i++) {
      const demand = producers.get(i);
      if (demand?.payload !== undefined) result.push(native.project(), { op: "local.set", index: demand.payload });
      else result.push(out[i]!);
      if (demand?.flag !== undefined) result.push({ op: "local.tee", index: demand.flag });
    }
    cache.set(ops, result);
    return result;
  }
  const body = rewrite(fn.body, new Map());
  return { ...fn, body, locals };
}

/** Share only proven Number projections, never the result of JS coercion. */
export function specializeNumberRegions<M extends PhysicalModuleStorage<NeutralInstr>>(original: M, closed: M): M {
  const native = numericProjection(original, closed);
  if (!native) return closed;
  return native.finish(
    closed.functions.map((fn, index) => {
      const type = native.signature(index);
      return type ? specialize(fn, type.params.length, native) : fn;
    }),
  );
}
