// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrLoop } from "../analysis/slot-ssa.js";
import type { Definitions } from "../analysis/speculation.js";
import { calledIntrinsic } from "../core/node-questions.js";
import {
  asValueId,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrIf,
  type IrValueId,
} from "../nodes.js";
import { realmCall } from "../program/dynamic-realm-calls.js";
import { F64, STRING, i32Const, numberConst } from "../program/dynamic-value-types.js";
import { positions } from "../program/string-positions.js";
import { definitionsIn } from "../packed/definitions.js";
import { dropInstruction, replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { conditionBuffer, placesOf } from "../packed/places.js";
import { onPacked, readingOf } from "../packed/reading.js";
import {
  guardedSearches,
  projectedText,
  reuseGuardedSearches,
  unitSearch,
  type UnitSearch,
} from "./guarded-searches.js";

/**
 * (#9133) A loop reads the units of a flat string without a call: a test that it is flat, a test of the index and a
 * load. A string joined from others answers the flat string it keeps, which takes a call. Outside of a loop the one call
 * for everything is smaller.
 */
export function readFlatStrings(fn: IrFunction): IrFunction {
  const packed = readingOf(fn);
  const readsText = packed.inOrder().some((row) => {
    const name = calledIntrinsic(packed.sources[row]!);
    return name === "js.object.string-char-code-at" || name === "js.object.string-index-of";
  });
  if (!readsText) return fn;
  const places = placesOf(packed);
  const { reads, searches, units } = stringReads(packed, places);
  const plan = guardedSearches(packed, places, searches);
  if (!reads.size && !plan && !units.size) return fn;
  return onPacked(fn, (packed) => {
    if (plan) {
      reuseGuardedSearches(packed, plan);
      for (const row of plan.reads.keys()) units.delete(row);
    }
    if (!reads.size && !units.size) return true;
    const fresh = (): IrValueId => asValueId(packed.newValue());
    rewriteInstructions(packed, (instr, out) => {
      const search = units.get(instr);
      if (search) {
        const { result, site } = packed.sources[instr]!;
        const unit = fresh();
        out.push({ ...i32Const(search.unit, unit), site });
        replaceInstruction(packed, instr, {
          ...realmCall("js.object.string-index-of-unit", [search.text, unit], result),
          site,
        });
      }
      if (reads.has(instr)) {
        for (const object of unitOrNaN(packed.sources[instr] as IrInstrCall, fresh)) out.push(object);
        dropInstruction(packed, instr, undefined);
      } else out.add(instr);
    });
    return true;
  });
}

/** A literal unit can be searched directly even outside loops. Repeated searches in loops still share one result. */
function stringReads(packed: PackedFunction, { rows, around }: ReturnType<typeof placesOf>) {
  const reads = new Set<number>();
  const searches: number[] = [];
  const units = new Map<number, UnitSearch>();
  let definitions: Definitions | undefined;
  const repeats = new Uint8Array(packed.instrCount);
  for (const instr of rows) {
    const outer = around[instr]!;
    if (outer !== NONE && (repeats[outer] || packed.flagsOf(outer) & Part.isLoop)) repeats[instr] = 1;
    const source = packed.sources[instr]!;
    const name = calledIntrinsic(source);
    if (name === "js.object.string-char-code-at" && repeats[instr]) reads.add(instr);
    if (name === "js.object.string-index-of") {
      if (repeats[instr]) searches.push(instr);
      const unit = unitSearch(source, (definitions ??= definitionsIn(packed.fn)));
      if (unit) units.set(instr, unit);
    }
  }
  return { reads, searches, units };
}

function unitOrNaN({ args, result, site }: IrInstrCall, fresh: () => IrValueId): readonly IrInstr[] {
  const [text, at] = args as [IrValueId, IrValueId];
  const [isFlat, joined, flat] = [fresh(), fresh(), fresh()];
  const [unit, number, none] = [fresh(), fresh(), fresh()];
  const body: IrInstr[] = [];
  const choose = (choice: Omit<IrInstrIf, "kind">): void => void body.push({ kind: "if", ...choice });
  body.push(realmCall("js.object.string-is-flat", [text], isFlat));
  choose({
    cond: isFlat,
    then: [],
    thenValue: text,
    else: [realmCall("js.object.string-flatten", [text], joined)],
    elseValue: joined,
    result: flat,
    resultType: STRING,
  });
  const p = positions(fresh, body);
  choose({
    cond: p.isIndexBelow(at, p.length(text)),
    then: [
      realmCall("js.object.flat-string-unit", [flat, at], unit),
      { kind: "unary", op: "f64.convert_i32_s", rand: unit, result: number, resultType: F64 },
    ],
    thenValue: number,
    else: [numberConst(NaN, none)],
    elseValue: none,
    result,
    resultType: F64,
  });
  return body.map((instr) => ({ ...instr, site }));
}

/** The flatten helper already returns a flat input unchanged. At a site
 * that runs once, the fast arm above can be folded back into this call. */
export function flattenChoice(instr: IrInstrIf, definitions: Definitions): IrInstrCall | undefined {
  if (instr.then.length || instr.else.length !== 1) return;
  const check = definitions.get(instr.cond);
  const join = instr.else[0]!;
  if (
    check?.kind !== "call" ||
    calledIntrinsic(check) !== "js.object.string-is-flat" ||
    join.kind !== "call" ||
    calledIntrinsic(join) !== "js.object.string-flatten" ||
    check.args[0] !== instr.thenValue ||
    join.args[0] !== instr.thenValue ||
    join.result !== instr.elseValue
  )
    return;
  return { ...join, result: instr.result, site: instr.site };
}

/** A length in position arithmetic. Two projections of the same carrier
 * yield the same string, including through a no-op externref conversion. */
function measuredText(bound: IrValueId, defs: Definitions): IrValueId | undefined {
  const size = defs.get(bound);
  if (size?.kind !== "unary" || size.op !== "i32.trunc_sat_f64_s") return;
  const length = defs.get(size.rand);
  if (length?.kind !== "string.len" || length.inputEncoding !== undefined) return;
  return projectedText(length.value, defs) ?? length.value;
}

function isCountFromZero(loop: IrLoop, index: IrValueId, defs: Definitions): boolean {
  const at = loop.params!.findIndex((p) => p.result === index);
  if (at < 0) return false;
  const constant = (id: IrValueId) => {
    const instr = defs.get(id);
    return instr?.kind === "const" && instr.value.kind === "i32" ? instr.value.value : undefined;
  };
  const next = defs.get(loop.nexts![at]!);
  return (
    next?.kind === "binary" &&
    next.op === "i32.add" &&
    next.lhs === index &&
    constant(next.rhs) === 1 &&
    constant(loop.inits![at]!) === 0
  );
}

/**
 * (#9906) In for (i = 0; i < text.length; i++), the signed test also
 * proves the unsigned one. Even the last increment cannot wrap since
 * the bound is at most INT32_MAX. Match the actual carried value.
 * Answers whether a test is gone.
 */
export function reuseStringBounds(packed: PackedFunction, row: number, defs: Definitions): boolean {
  const loop = packed.sources[row]!;
  if (loop.kind !== "for.loop" || !loop.params?.length) return false;
  const test = defs.get(loop.condValue);
  if (test?.kind !== "binary" || test.op !== "i32.lt_s" || !isCountFromZero(loop, test.lhs, defs)) return false;
  const text = measuredText(test.rhs, defs);
  if (text === undefined) return false;
  let changed = false;
  for (let instr = packed.firsts[conditionBuffer(packed, row) + 1]!; instr !== NONE; instr = packed.next[instr]!) {
    const source = packed.sources[instr]!;
    if (source.kind !== "binary" || source.op !== "i32.lt_u") continue;
    if (source.lhs !== test.lhs || measuredText(source.rhs, defs) !== text) continue;
    const { result, resultType, site } = source;
    replaceInstruction(packed, instr, { kind: "const", value: { kind: "i32", value: 1 }, result, resultType, site });
    changed = true;
  }
  return changed;
}
