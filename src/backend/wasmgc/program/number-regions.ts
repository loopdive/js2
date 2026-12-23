// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkChildren, rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";
import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";

interface Demand {
  flag?: number;
  payload?: number;
}
interface Fact {
  demand: Demand;
  proven: boolean;
}
type Facts = Map<number, Fact>;

type I32Range = readonly [min: number, max: number];
type Ranges = Map<number, I32Range>;
type Relation = "eq" | "ne" | "lt" | "le" | "gt" | "ge";
const I32_SIGN = 0x80000000;
const SIGNED_I32: I32Range = [-I32_SIGN, I32_SIGN - 1];
const reversed: Record<Relation, Relation> = { eq: "eq", ne: "ne", lt: "gt", le: "ge", gt: "lt", ge: "le" };
const negated: Record<Relation, Relation> = { eq: "ne", ne: "eq", lt: "ge", le: "gt", gt: "le", ge: "lt" };
const comparison: Partial<Record<NeutralInstr["op"], Relation>> = {
  "i32.eq": "eq",
  "i32.ne": "ne",
  "i32.lt_s": "lt",
  "i32.lt_u": "lt",
  "i32.le_s": "le",
  "i32.le_u": "le",
  "i32.gt_s": "gt",
  "i32.gt_u": "gt",
  "i32.ge_s": "ge",
  "i32.ge_u": "ge",
};

function comparisonBounds(relation: Relation, value: number, low: number, high: number): I32Range[] {
  switch (relation) {
    case "eq":
      return [[value, value]];
    case "ne":
      return [
        [low, value - 1],
        [value + 1, high],
      ];
    case "lt":
      return [[low, value - 1]];
    case "le":
      return [[low, value]];
    case "gt":
      return [[value + 1, high]];
    case "ge":
      return [[value, high]];
  }
}

function narrowI32(range: I32Range, relation: Relation, constant: number, unsigned: boolean): I32Range | undefined {
  let min = Infinity,
    max = -Infinity;
  function intersect(left: number, right: number) {
    const low = Math.max(left, range[0]),
      high = Math.min(right, range[1]);
    if (low <= high) {
      min = Math.min(min, low);
      max = Math.max(max, high);
    }
  }
  const [low, high] = unsigned ? [0, 2 * I32_SIGN - 1] : SIGNED_I32;
  for (const [left, right] of comparisonBounds(relation, unsigned ? constant >>> 0 : constant | 0, low, high)) {
    if (unsigned) {
      // An unsigned interval can straddle the sign boundary. Intersect both
      // pieces with the existing signed fact before taking their hull.
      intersect(left, Math.min(right, I32_SIGN - 1));
      intersect(Math.max(left, I32_SIGN) - 2 * I32_SIGN, right - 2 * I32_SIGN);
    } else intersect(left, right);
  }
  return min <= max ? [min, max] : undefined;
}

/** Only an adjacent, effect-free condition can refine the Local on its two edges. */
function i32Condition(ops: NeutralInstr[], branch: number) {
  let at = branch - 1,
    invert = false;
  while (ops[at]?.op === "i32.eqz") {
    invert = !invert;
    at--;
  }
  const op = ops[at],
    left = ops[at - 2],
    right = ops[at - 1];
  if (!op) return;
  const relation = comparison[op.op];
  const condition = (local: number, constant: number, relation: Relation, unsigned: boolean) => ({
    local,
    constant,
    relation: invert ? negated[relation] : relation,
    unsigned,
  });
  if (relation && left?.op === "local.get" && right?.op === "i32.const")
    return condition(left.index, right.value, relation, op.op.endsWith("_u"));
  if (relation && left?.op === "i32.const" && right?.op === "local.get")
    return condition(right.index, left.value, reversed[relation], op.op.endsWith("_u"));
  if (at < branch - 1 && op.op === "local.get") return condition(op.index, 0, "ne", false);
}

function refineI32(ranges: Ranges, condition: ReturnType<typeof i32Condition>, taken: boolean): Ranges {
  if (!condition) return ranges;
  const { local, constant, relation, unsigned } = condition;
  const proof = narrowI32(ranges.get(local) ?? SIGNED_I32, taken ? relation : negated[relation], constant, unsigned);
  return proof ? new Map(ranges).set(local, proof) : ranges;
}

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
  let boxesNumber = false;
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
      if ((op.op === "f64.const" || op.op === "f64.convert_i32_s") && native.isBox(ops[i + 1])) boxesNumber = true;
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
    boxesNumber,
    shared,
    invalidate(op: NeutralInstr, facts: Facts, ranges: Ranges) {
      function forget(index: number) {
        facts.delete(index);
        ranges.delete(index);
      }
      if (op.op === "local.set" || op.op === "local.tee") forget(op.index);
      walkChildren(op, (child) => {
        for (const index of writes.get(child)!) forget(index);
      });
    },
  };
}

function specialize(
  fn: WasmFunction<NeutralInstr>,
  paramCount: number,
  native: NumericProjection,
): WasmFunction<NeutralInstr> {
  const { tested, boxesNumber, shared, invalidate } = localEffects(fn.body, native);
  if (!tested.size && !boxesNumber) return fn;
  const locals = fn.locals.slice();
  function add(kind: "i32" | "f64") {
    const index = paramCount + locals.length;
    locals.push({ name: "numberRegion" + index, type: { kind } });
    return index;
  }

  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[], incoming: Facts, incomingRanges: Ranges): NeutralInstr[] {
    const old = cache.get(ops);
    if (old) return old;
    const facts: Facts = shared.has(ops) ? new Map() : new Map(incoming);
    const ranges: Ranges = !boxesNumber || shared.has(ops) ? new Map() : new Map(incomingRanges);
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
      if (op.op === "f64.convert_i32_s" && native.isBox(ops[i + 1])) {
        const source = ops[i - 1];
        const range = source?.op === "local.get" ? ranges.get(source.index) : undefined;
        out.push(
          range && range[0] >= -0x40000000 && range[1] < 0x40000000 ? { op: "integer.box" } : native.boxSignedI32(),
        );
        i++;
        continue;
      }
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
          invalidate(convert.op, facts, ranges);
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
              then: rewrite(branch.then, yes, ranges),
              ...(branch.else && { else: rewrite(branch.else, facts, ranges) }),
            });
            invalidate(branch, facts, ranges);
            i += 2;
          } else i++;
          continue;
        }
      }
      // A backedge or exception can reach the child after a partial write.
      // All child writes are also barriers at the normal join. Calls cannot
      // mutate this activation's locals or the immutable Number payload.
      if (op.op === "loop" || op.op === "try_table") {
        invalidate(op, facts, ranges);
        ranges.clear();
      }
      const condition = boxesNumber && op.op === "if" ? i32Condition(ops, i) : undefined;
      out.push(
        rewriteChildren(op, (child) =>
          rewrite(child, facts, refineI32(ranges, condition, op.op === "if" && child === op.then)),
        ),
      );
      invalidate(op, facts, ranges);
      switch (op.op) {
        case "br":
        case "br_if":
        case "br_table":
        case "br_on_non_null":
        case "return":
        case "return_call":
        case "function.tail_call":
        case "throw":
        case "rethrow":
        case "unreachable":
          ranges.clear();
      }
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
  const body = rewrite(fn.body, new Map(), new Map());
  return { ...fn, body, locals };
}

/** Share only proven Number projections, never the result of JS coercion. */
export function specializeNumberRegions<M extends PhysicalModuleStorage<NeutralInstr>>(
  original: M,
  closed: M,
  onProject?: (index: number) => void,
): M {
  const native = numericProjection(original, closed);
  if (!native) return closed;
  const functions = closed.functions.map((fn, index) => {
    const type = native.signature(index);
    return type ? specialize(fn, type.params.length, native) : fn;
  });
  const projector = native.projector();
  if (projector !== undefined) onProject?.(projector);
  return native.finish(functions);
}
