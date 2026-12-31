// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import { keptList } from "../../../wasm/model/instruction-walk.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type CodeEntry,
  innerFirstLists,
  type Packed,
  type PackedCode,
  type PackedStorage,
} from "../../../wasm/physical/packed-code.js";
import { closedScalarInterface } from "./closed-projection.js";
import { retypeDefinition, retypePacked, typesIn } from "./retype-module.js";
import { keepsTypeIdentities, packedFunctionValues } from "./type-identities.js";

const EQ: ValType = { kind: "eqref" };
const isCarrier = (heap: number) => heap === COMPARABLE_OBJECT || heap === ANY_OBJECT;

/** What gives a value to JavaScript or takes one from it. */
const CONVERSIONS = new Set<string>(["value.to_object", "value.from_object", "value.null"]);

const isForeign = (t: ValType): boolean =>
  t.kind === "externref" || t.kind === "ref_extern" || ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0);

/** Whether a value can come from outside the module's own objects. */
function hasForeignValues({ code, types, functions, globals }: PackedStorage): boolean {
  const isForeignRow = code.holding((row) => {
    if (CONVERSIONS.has(code.name(row))) return true;
    const part = code.part(row);
    return part !== undefined && "blockType" in part && part.blockType.kind === "val" && isForeign(part.blockType.type);
  });
  return (
    types.some((type) => typesIn(type).some(isForeign)) ||
    globals.some(({ type, init }) => isForeign(type) || init.some(({ op }) => CONVERSIONS.has(op))) ||
    functions.some(({ locals, list }) => locals.some(({ type }) => isForeign(type)) || isForeignRow(list))
  );
}

/**
 * The operands and the comparison of `value is comparable or null ? value === other : ...`, whose test always holds.
 * Only a straight line is inlined, so no branch loses its target, and the consumed load has no effect.
 */
function certainComparison(code: PackedCode, row: number, out: readonly CodeEntry[]): number[] | undefined {
  const [load, test] = out.slice(-2);
  if (typeof load !== "number" || typeof test !== "number" || code.name(load) !== "local.get") return undefined;
  if (code.name(test) !== "object.is" || !code.isMarked(test, "nullable") || !isCarrier(code.word(test, 0)))
    return undefined;
  const { instr, nested } = code.kept(row)!;
  if (instr.op !== "if" || instr.blockType.kind !== "val" || instr.blockType.type.kind !== "i32") return undefined;
  const [first, end] = [code.start(nested[0]!), code.end(nested[0]!)];
  const rows = [first, first + 1, first + 2];
  const isComparison =
    end - first === 3 && rows.map((at) => code.name(at)).join() === "local.get,local.get,object.same";
  return isComparison ? rows : undefined;
}

/** Drops the tests in `list` that always hold once a value is an `eqref`. Answers whether something changed. */
function dropCertainTests(code: PackedCode, list: number): boolean {
  let isRetyped = false;
  let isRewritten = false;
  const out: CodeEntry[] = [];
  const replace = (...entries: CodeEntry[]) => {
    out.push(...entries);
    isRewritten = true;
  };
  for (let row = code.start(list); row < code.end(list); row++) {
    const op = code.name(row);
    if (op === "if") {
      const comparison = certainComparison(code, row, out);
      if (comparison) {
        out.length -= 2;
        replace(...comparison);
        continue;
      }
    } else if (op === "object.null" && (code.word(row, 0) ?? ANY_OBJECT) === ANY_OBJECT) {
      code.setWord(row, 0, COMPARABLE_OBJECT);
      isRetyped = true;
    } else if ((op === "object.is" || op === "object.as") && isCarrier(code.word(row, 0))) {
      const isNullable = code.isMarked(row, "nullable");
      if (op === "object.as") {
        replace(...(isNullable ? [] : [{ op: "object.non_null" } as const]));
        continue;
      }
      if (!isNullable) {
        replace({ op: "object.is_null" }, { op: "i32.eqz" });
        continue;
      }
    }
    out.push(row);
  }
  if (isRewritten) code.rewrite(list, out);
  return isRetyped || isRewritten;
}

const comparableNull = (op: NeutralInstr): NeutralInstr =>
  op.op === "object.null" && (op.type ?? ANY_OBJECT) === ANY_OBJECT ? { ...op, type: COMPARABLE_OBJECT } : op;

/**
 * Type every JavaScript value of a closed module `eqref` instead of `anyref`, and drop the tests that then always hold.
 * (#8871) The general GC hierarchy can only receive the module's own structs, arrays and i31s, or null. Function and
 * exception references are disjoint, and the extern conversion would be the only way to manufacture another anyref. An
 * engine cannot tell from `anyref`, so each `ref.test` of a type with subtypes first asked whether the reference is a
 * Wasm object at all. The passes before this one recognize the carrier by its kind `anyref`.
 *
 * It changes the code it gets, unless it answers `mod` itself.
 */
export function projectClosedEqref<M extends PhysicalModuleStorage<NeutralInstr>>(mod: Packed<M>): Packed<M> {
  const boundary = closedScalarInterface(mod);
  if (!boundary || hasForeignValues(mod)) return mod;
  let changed = false;
  const value = (t: ValType): ValType => {
    if (t.kind !== "anyref") return t;
    changed = true;
    return EQ;
  };
  const types = mod.types.map((type) => retypeDefinition(type, value));
  if (!keepsTypeIdentities(mod, packedFunctionValues(mod), types, boundary.publicTypes)) return mod;
  const retyped = retypePacked(mod, value);
  // Whether a comparison is all that an arm does shows only once its own casts are gone.
  for (const list of innerFirstLists(mod)) if (dropCertainTests(mod.code, list)) changed = true;
  const globals = retyped.globals.map((global) => {
    const init = keptList(global.init, global.init.map(comparableNull));
    changed ||= init !== global.init;
    return { ...global, init };
  });
  return changed ? { ...retyped, types, globals } : mod;
}
