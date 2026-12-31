// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8988) Sets of UTF-16 code units as sorted, disjoint, non-adjacent ranges: what one step of a pattern accepts, and
 * the Wasm test of a unit for membership.
 */
import { RE_LINE_TERMINATOR_ESCAPES, RE_WORD_RANGES, ReOp } from "../../../contracts/regexp-bytecode.js";
import { i64Const } from "../emit-idioms.js";
import { anyOf, c, eq, eqz, get, sel, sub, type X } from "../regexp-pattern-compiler/dsl.js";

export type UnitSet = readonly (readonly [lo: number, hi: number])[];

const LAST_UNIT = 0xffff;
const LAST_ASCII = 0x7f;
/** From this many ranges on, a set's ASCII part has a test of its own, and that test reads a table of bits. */
const SPLIT_RANGES = 3;

/** The units of the ranges, which come in any order and may overlap. */
function unitSet(ranges: Iterable<readonly [number, number]>): UnitSet {
  const merged: [number, number][] = [];
  for (const [lo, hi] of [...ranges].sort((left, right) => left[0] - right[0])) {
    const last = merged.at(-1);
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else merged.push([lo, hi]);
  }
  return merged;
}

const LINE_TERMINATORS = unitSet(RE_LINE_TERMINATOR_ESCAPES.map(([unit]) => [unit, unit]));

export const union = (left: UnitSet, right: UnitSet): UnitSet => unitSet([...left, ...right]);

/** The only accepted code unit, if there is exactly one. */
export function onlyUnit(set: UnitSet | undefined): number | undefined {
  if (set?.length !== 1) return undefined;
  const [lo, hi] = set[0]!;
  return lo === hi ? lo : undefined;
}

export function complement(set: UnitSet): UnitSet {
  const gaps: [number, number][] = [];
  let next = 0;
  for (const [lo, hi] of set) {
    if (lo > next) gaps.push([next, lo - 1]);
    next = hi + 1;
  }
  if (next <= LAST_UNIT) gaps.push([next, LAST_UNIT]);
  return gaps;
}

export const disjoint = (left: UnitSet, right: UnitSet): boolean =>
  !left.some(([lo, hi]) => right.some((other) => lo <= other[1] && other[0] <= hi));

export const sameUnits = (left: UnitSet, right: UnitSet): boolean =>
  left.length === right.length && left.every(([lo, hi], at) => lo === right[at]![0] && hi === right[at]![1]);

/** How often a unit of ASCII comes in ordinary text, against one capital letter, digit or sign. */
const commonness = (unit: number): number => (unit === 0x20 ? 8 : unit >= 0x61 && unit <= 0x7a ? 3 : 1);
const PRINTABLE = Array.from({ length: LAST_ASCII - 0x20 }, (_, offset) => 0x20 + offset);

/** (#9152) About which share of the units of an ordinary text is in the set: a guess for choosing, never for meaning. */
export function shareOfText(set: UnitSet): number {
  const weigh = (units: readonly number[]) => units.reduce((sum, unit) => sum + commonness(unit), 0);
  return weigh(PRINTABLE.filter((unit) => set.some(([lo, hi]) => lo <= unit && unit <= hi))) / weigh(PRINTABLE);
}

/** The units an instruction that consumes one unit accepts, or undefined for any other instruction. */
export function consumedUnits(op: number, a: number, b: number, classTable: readonly number[]): UnitSet | undefined {
  switch (op) {
    case ReOp.CHAR:
      return [[a, a]];
    case ReOp.CHARI:
      // The operand is folded: a capital letter as operand matches nothing.
      if (a >= 0x41 && a <= 0x5a) return [];
      return a >= 0x61 && a <= 0x7a
        ? unitSet([
            [a, a],
            [a - 0x20, a - 0x20],
          ])
        : [[a, a]];
    case ReOp.ANY:
      return complement(a === 0 ? LINE_TERMINATORS : []);
    case ReOp.CLASS: {
      const ranges: [number, number][] = [];
      for (let at = a + 1; at < a + 1 + 2 * classTable[a]!; at += 2)
        if (classTable[at]! <= LAST_UNIT) ranges.push([classTable[at]!, Math.min(classTable[at + 1]!, LAST_UNIT)]);
      const set = unitSet(ranges);
      return b === 0 ? set : complement(set);
    }
    default:
      return undefined;
  }
}

/** The comparisons a test of membership costs. */
export const testCost = (set: UnitSet): number => Math.min(set.length, complement(set).length);

/** Whether the unit in the local `unit` is in the set, as an i32. */
export function inSet(set: UnitSet, unit: number): X {
  const others = complement(set);
  if (others.length === 0) return c(1);
  return others.length < set.length ? eqz(inRanges(others, unit)) : inRanges(set, unit);
}

function inRanges(set: UnitSet, unit: number): X {
  if (set.length < SPLIT_RANGES) return anyRange(set, unit);
  // Most text is ASCII, so that part answers alone. A range that goes on behind it is in both arms.
  const ascii = set.filter(([lo]) => lo <= LAST_ASCII);
  return sel(
    { kind: "i32" },
    [...get(unit), ...c(LAST_ASCII), { op: "i32.le_u" }],
    ascii.length < SPLIT_RANGES ? anyRange(ascii, unit) : asciiBit(ascii, unit),
    anyRange(
      set.filter(([, hi]) => hi > LAST_ASCII),
      unit,
    ),
  );
}

/** The bit of the unit, which is below 128, in the two halves of the ASCII table. */
function asciiBit(set: UnitSet, unit: number): X {
  const half = (first: number): bigint => {
    let bits = 0n;
    for (const [lo, hi] of set)
      for (let at = Math.max(lo, first); at <= Math.min(hi, first + 63); at++) bits |= 1n << BigInt(at - first);
    return BigInt.asIntN(64, bits);
  };
  return [
    i64Const(half(64)),
    i64Const(half(0)),
    ...get(unit),
    ...c(64),
    { op: "i32.ge_u" },
    { op: "select" },
    ...get(unit),
    { op: "i64.extend_i32_u" },
    { op: "i64.shr_u" },
    { op: "i32.wrap_i64" },
    ...c(1),
    { op: "i32.and" },
  ];
}

function anyRange(set: UnitSet, unit: number): X {
  if (set.length === 0) return c(0);
  return anyOf(
    ...set.map(([lo, hi]) =>
      lo === hi ? eq(get(unit), c(lo)) : [...sub(get(unit), c(lo)), ...c(hi - lo), { op: "i32.le_u" } as const],
    ),
  );
}

export const isLineTerminator = (unit: number): X => inSet(LINE_TERMINATORS, unit);
export const isWordUnit = (unit: number): X => inSet(RE_WORD_RANGES, unit);
