// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { numberTruth } from "../../../runtime/wasmgc/values/primitive-layouts.js";
import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type {
  CodeEntry,
  Packed,
  PackedCode,
  PackedFunction,
  PackedStorage,
} from "../../../wasm/physical/packed-code.js";
import { listOf, localsWrittenIn, rowsBetween, writtenLocal } from "../../../wasm/physical/packed-lists.js";
import { numericProjection, type NumericProjection } from "./number-projection.js";

interface Demand {
  flag?: number;
  payload?: number;
}
interface Fact {
  demand: Demand;
  proven: boolean;
}
type Facts = Map<number, Fact>;
// A boolean flag can prove several Number tests. The demand belongs to one
// definition of the input, not to the storage slot holding the flag.
type Witness = { local: number; demand: Demand };
type Flags = Map<number, readonly Witness[]>;

type I32Range = readonly [min: number, max: number];
type Ranges = Map<number, I32Range>;
type Relation = "eq" | "ne" | "lt" | "le" | "gt" | "ge";
const I32_SIGN = 0x80000000;
const SIGNED_I32: I32Range = [-I32_SIGN, I32_SIGN - 1];
const reversed: Record<Relation, Relation> = { eq: "eq", ne: "ne", lt: "gt", le: "ge", gt: "lt", ge: "le" };
const negated: Record<Relation, Relation> = { eq: "ne", ne: "eq", lt: "ge", le: "gt", gt: "le", ge: "lt" };
const comparison: Partial<Record<string, Relation>> = {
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
  function include(left: number, right: number) {
    if (!unsigned) return intersect(left, right);
    // An unsigned interval can straddle the sign boundary. Intersect both
    // pieces with the existing signed fact before taking their hull.
    intersect(left, Math.min(right, I32_SIGN - 1));
    intersect(Math.max(left, I32_SIGN) - 2 * I32_SIGN, right - 2 * I32_SIGN);
  }
  const value = unsigned ? constant >>> 0 : constant | 0;
  // Partition the comparison into less, equal and greater without allocating
  // an array of intervals. Empty pieces drop out at the signed bounds.
  if (relation === "lt" || relation === "le" || relation === "ne") include(unsigned ? 0 : -I32_SIGN, value - 1);
  if (relation === "eq" || relation === "le" || relation === "ge") include(value, value);
  if (relation === "gt" || relation === "ge" || relation === "ne")
    include(value + 1, unsigned ? 2 * I32_SIGN - 1 : I32_SIGN - 1);
  return min <= max ? [min, max] : undefined;
}

/** Only an adjacent, effect-free condition can refine the Local on its two edges. The list begins at `start`. */
function i32Condition(code: PackedCode, start: number, branch: number) {
  let at = branch - 1,
    invert = false;
  while (at >= start && code.is(at, "i32.eqz")) {
    invert = !invert;
    at--;
  }
  if (at < start) return;
  const op = code.name(at);
  const condition = (local: number, constant: number, relation: Relation, unsigned: boolean) => ({
    local: code.word(local, 0),
    constant,
    relation: invert ? negated[relation] : relation,
    unsigned,
  });
  if (at < branch - 1 && op === "local.get") return condition(at, 0, "ne", false);
  const relation = comparison[op];
  const [left, right] = [at - 2, at - 1];
  if (!relation || left < start) return;
  if (code.is(left, "local.get") && code.is(right, "i32.const"))
    return condition(left, code.word(right, 0), relation, op.endsWith("_u"));
  if (code.is(left, "i32.const") && code.is(right, "local.get"))
    return condition(right, code.word(left, 0), reversed[relation], op.endsWith("_u"));
}

function refineI32(ranges: Ranges, condition: ReturnType<typeof i32Condition>, taken: boolean): Ranges {
  if (!condition) return ranges;
  const { local, constant, relation, unsigned } = condition;
  const proof = narrowI32(ranges.get(local) ?? SIGNED_I32, taken ? relation : negated[relation], constant, unsigned);
  return proof ? new Map(ranges).set(local, proof) : ranges;
}

/** What decides about the facts of a body. A child shared by distinct parents has no unique dominating input. */
function numbersIn(code: PackedCode, root: number, native: NumericProjection) {
  const tested = new Set<number>();
  const shared = new Set<number>();
  const nested = new Set<number>();
  let boxesNumber = false;
  for (const list of code.innerFirst(root)) {
    const [start, end] = [code.start(list), code.end(list)];
    for (let row = start; row < end; row++) {
      for (const inner of code.nestedIn(row)) (nested.has(inner) ? shared : nested).add(inner);
      if (code.is(row, "local.get") && native.isNumber(row + 1, end)) tested.add(code.word(row, 0));
      boxesNumber ||=
        native.isBox(row, end) &&
        (native.isTruth(row + 1, end) ||
          (row > start && (code.is(row - 1, "f64.const") || code.is(row - 1, "f64.convert_i32_s"))));
    }
  }
  return { tested, shared, boxesNumber };
}

/** Operations behind which nothing is known of the way to the next one. */
const LEAVES = new Set<string>([
  "br",
  "br_if",
  "br_table",
  "br_on_non_null",
  "return",
  "return_call",
  "function.tail_call",
  "throw",
  "rethrow",
  "unreachable",
]);

const fitsSmallInteger = ([min, max]: I32Range) => min >= -0x40000000 && max < 0x40000000;

/** Forgets what is known of the locals that a row and what is nested in it write. */
function forgetWritten(
  code: PackedCode,
  row: number,
  localsWritten: (list: number) => readonly number[],
  facts: Facts,
  ranges: Ranges,
  flags: Flags,
) {
  function forget(index: number) {
    facts.delete(index);
    ranges.delete(index);
    flags.delete(index);
  }
  const written = writtenLocal(code, row);
  if (written !== undefined) forget(written);
  for (const inner of code.nestedIn(row)) for (const index of localsWritten(inner)) forget(index);
}

/** A true conjunction proves both operands. Read only the closed postfix expression in this list. */
function numberCondition(
  code: PackedCode,
  start: number,
  end: number,
  native: NumericProjection,
  facts: Facts,
  flags: Flags,
): readonly Witness[] | undefined {
  let cursor = end;
  function operand(): readonly Witness[] | undefined {
    const last = --cursor;
    if (last < start) return;
    if (code.is(last, "local.get") || code.is(last, "local.tee")) return flags.get(code.word(last, 0));
    if (!native.isNumber(last, end) || --cursor < start || !code.is(cursor, "local.get")) return;
    const local = code.word(cursor, 0);
    const fact = facts.get(local);
    return fact && [{ local, demand: fact.demand }];
  }
  if (end === start || !code.is(end - 1, "i32.and")) return operand();
  cursor--;
  // A tee consumes its input. The preceding row need not be the left operand.
  if (cursor > start && code.is(cursor - 1, "local.tee")) return operand();
  const right = operand();
  const left = right && operand();
  // Bound the proof even if the same flag is combined with itself many times.
  if (left && right && left.length + right.length <= 2) return [...left, ...right];
}

function onTrue(facts: Facts, witnesses: readonly Witness[]) {
  const yes = new Map(facts);
  for (const { local, demand } of witnesses) {
    if (facts.get(local)?.demand === demand) yes.set(local, { demand, proven: true });
  }
  return yes;
}

/** A shorter box for the Number that `row` makes of an integer. */
function boxOf(
  code: PackedCode,
  native: NumericProjection,
  row: number,
  start: number,
  ranges: Ranges,
): NeutralInstr[] | undefined {
  if (code.is(row, "f64.convert_i32_s")) {
    const source = row - 1;
    const range = source >= start && code.is(source, "local.get") ? ranges.get(code.word(source, 0)) : undefined;
    return [range && fitsSmallInteger(range) ? { op: "integer.box" } : native.boxSignedI32()];
  }
  if (!code.is(row, "f64.const")) return;
  // Fold only the immediate signed i31 arm of buildBoxNumberBody.
  // Negative zero needs its original f64 sign bit.
  const value = code.operand(row, 0) as number;
  return Number.isInteger(value) && !Object.is(value, -0) && fitsSmallInteger([value, value])
    ? [{ op: "i32.const", value }, { op: "integer.box" }]
    : undefined;
}

/** `out` with the test of each producer changed to one that also leaves what later uses demand of it. */
function withDemands(
  out: readonly CodeEntry[],
  producers: ReadonlyMap<number, Demand>,
  native: NumericProjection,
): CodeEntry[] {
  return out.flatMap((entry, at): CodeEntry[] => {
    const demand = producers.get(at);
    if (!demand) return [entry];
    const { payload, flag } = demand;
    return [
      ...(payload === undefined
        ? [entry]
        : [native.project(), { op: "local.set", index: payload } satisfies NeutralInstr]),
      ...(flag === undefined ? [] : [{ op: "local.tee", index: flag } satisfies NeutralInstr]),
    ];
  });
}

function specialize(
  code: PackedCode,
  fn: PackedFunction,
  paramCount: number,
  native: NumericProjection,
  localsWritten: (list: number) => readonly number[],
): PackedFunction {
  const { tested, shared, boxesNumber } = numbersIn(code, fn.list, native);
  if (!tested.size && !boxesNumber) return fn;
  const locals = fn.locals.slice();
  function add(kind: "i32" | "f64") {
    const index = paramCount + locals.length;
    locals.push({ name: "numberRegion" + index, type: { kind } });
    return index;
  }
  const cache = new Map<number, number>();
  function rewrite(list: number, incoming: Facts, incomingRanges: Ranges, incomingFlags: Flags): number {
    const old = cache.get(list);
    if (old !== undefined) return old;
    const facts: Facts = shared.has(list) ? new Map() : new Map(incoming);
    const flags: Flags = shared.has(list) ? new Map() : new Map(incomingFlags);
    const ranges: Ranges = !boxesNumber || shared.has(list) ? new Map() : new Map(incomingRanges);
    const out: CodeEntry[] = [];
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
    const invalidate = (row: number) => forgetWritten(code, row, localsWritten, facts, ranges, flags);
    /** Rewrites the use of the tested local that `row` loads, and answers its last row. */
    function useAt(row: number, end: number): number | undefined {
      const index = code.word(row, 0);
      const known = facts.get(index);
      if (known?.proven && native.isUnbox(row + 1, end)) {
        out.push(get((known.demand.payload ??= add("f64"))));
        return row + 1;
      }
      const convert = native.conversion(row, end, index);
      // A single test is the one below, whose answer later tests share.
      if (convert && convert.tests > 1) {
        const { demand } = test(index);
        const payload = code.add([get((demand.payload ??= add("f64")))]);
        const original = rowsBetween(row, convert.row + 1);
        out.push({
          of: { op: "if", blockType: convert.blockType, then: [], else: [] },
          nested: [payload, code.add(original)],
        });
        invalidate(convert.row);
        return convert.row;
      }
      if (!native.isNumber(row + 1, end)) return;
      test(index);
      return row + 1;
    }
    const [start, end] = [code.start(list), code.end(list)];
    for (let row = start; row < end; row++) {
      if (native.isBox(row, end)) {
        const previous = row - 1;
        const adjacent = previous >= start && out.at(-1) === previous;
        if (native.isTruth(row + 1, end)) {
          // The fresh box cannot escape. Only remove an untouched lossless
          // conversion, preserving any effects that produced its operand.
          if (adjacent && code.is(previous, "f64.convert_i32_s")) {
            out.pop();
            out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
          } else out.push(...numberTruth(true));
          row++;
          continue;
        }
        const boxed = adjacent && boxOf(code, native, previous, start, ranges);
        if (boxed) {
          out.pop();
          out.push(...boxed);
          continue;
        }
      }
      const used = code.is(row, "local.get") && tested.has(code.word(row, 0)) ? useAt(row, end) : undefined;
      if (used !== undefined) {
        row = used;
        continue;
      }
      // A backedge or exception can reach the child after a partial write.
      // All child writes are also barriers at the normal join. Calls cannot
      // mutate this activation's locals or the immutable Number payload.
      if (code.is(row, "loop") || code.is(row, "try_table")) {
        invalidate(row);
        ranges.clear();
      }
      const isBranch = code.is(row, "if");
      const assigns = writtenLocal(code, row);
      const guard =
        facts.size && (isBranch || assigns !== undefined)
          ? numberCondition(code, start, row, native, facts, flags)
          : undefined;
      const condition = boxesNumber && isBranch ? i32Condition(code, start, row) : undefined;
      out.push(
        code.withNested(row, (inner, arm) => {
          const yes = isBranch && arm === 0;
          return rewrite(inner, yes && guard ? onTrue(facts, guard) : facts, refineI32(ranges, condition, yes), flags);
        }),
      );
      invalidate(row);
      if (assigns !== undefined && guard) flags.set(assigns, guard);
      if (LEAVES.has(code.name(row))) ranges.clear();
    }
    const rewritten = listOf(code, list, withDemands(out, producers, native));
    cache.set(list, rewritten);
    return rewritten;
  }
  return { ...fn, list: rewrite(fn.list, new Map(), new Map(), new Map()), locals };
}

/** Share only proven Number projections, never the result of JS coercion. */
export function specializeNumberRegions<M extends PhysicalModuleStorage<NeutralInstr>>(
  original: Pick<PackedStorage, "types">,
  closed: Packed<M>,
  onProject?: (index: number) => void,
): Packed<M> {
  const native = numericProjection(original, closed);
  if (!native) return closed;
  const localsWritten = localsWrittenIn(closed.code);
  const functions = closed.functions.map((fn, index) => {
    const type = native.signature(index);
    return type && native.testsOrBoxes(fn.list)
      ? specialize(closed.code, fn, type.params.length, native, localsWritten)
      : fn;
  });
  const projector = native.projector();
  if (projector !== undefined) onProject?.(projector);
  return native.finish(functions);
}
