// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which cells of the private receiver view the code can reach. Dynamic binders take an index argument: it is traced
// through private forwarding calls (including specialized setters) back to constant slots.

import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { localsWrittenIn } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

export interface ViewAccess {
  readonly caller: number;
  /** The row that pushes the index, and for a write the last one of the value and whether its first one is a load. */
  readonly index: number | undefined;
  readonly value?: number;
  readonly isLoaded?: boolean;
}

interface CallSite {
  readonly caller: number;
  readonly start: number;
  readonly row: number;
}

export interface ViewUses {
  readonly mod: PackedStorage;
  readonly accesses: readonly ViewAccess[];
  readonly calls: ReadonlyMap<number, readonly CallSite[]>;
  /** The functions that others than their callers in the code can call. */
  readonly exposed: ReadonlySet<number>;
}

/** Whether a row pushes a value that no other row can see or change. */
export function isLoad(code: PackedCode, row: number): boolean {
  const op = code.name(row);
  return op === "local.get" || op === "global.get" || op === "object.null";
}

/** The rows in front of the write in `row` that push its value: a load can be tested for null. */
export const valueRows = (code: PackedCode, row: number, start: number): number =>
  row > start && code.is(row - 1, "object.non_null") ? 2 : 1;

/** What the code does with cells of `view`, unless a function that is not here can reach them. */
export function viewUses(mod: PackedStorage, view: number): ViewUses | undefined {
  if (mod.imports.some(({ desc }) => desc.kind === "func")) return;
  const { code } = mod;
  const accesses: ViewAccess[] = [];
  const calls = new Map<number, CallSite[]>();
  const exposed = new Set<number>();
  const expose = (id: number) => void exposed.add(physicalFunctionIndex(mod, id));
  const seesFunctions = (init: readonly LoweredInstr[]) => {
    for (const op of init) if (op.op === "function.value") expose(op.function);
  };
  for (const { desc } of mod.exports) if (desc.kind === "func") expose(desc.index);
  for (const { funcIndices } of mod.elements) funcIndices.forEach(expose);
  mod.declaredFuncRefs.forEach(expose);
  for (const { init } of mod.globals) seesFunctions(init);

  const visit = (caller: number, row: number, start: number) => {
    const op = code.name(row);
    const before = (at: number) => (at >= start ? at : undefined);
    if (op === "function.value") expose(code.word(row, 0));
    else if (op === "call" || op === "return_call") {
      const target = physicalFunctionIndex(mod, code.word(row, 0));
      const sites = calls.get(target);
      const site = { caller, start, row };
      if (sites) sites.push(site);
      else calls.set(target, [site]);
    } else if (op === "sequence.get" && code.word(row, 0) === view) accesses.push({ caller, index: before(row - 1) });
    else if (op === "sequence.set" && code.word(row, 0) === view) {
      const first = row - valueRows(code, row, start);
      const isLoaded = first >= start && isLoad(code, first);
      accesses.push({ caller, index: before(first - 1), value: before(row - 1), isLoaded });
    }
  };
  for (const [caller, { list }] of mod.functions.entries())
    for (const inner of code.innerFirst(list))
      for (let [start, row] = [code.start(inner), code.start(inner)]; row < code.end(inner); row++)
        visit(caller, row, start);
  return { mod, accesses, calls, exposed };
}

/**
 * Whether the `needed` accesses only use constant slots for which `check` holds. An exported, reassigned or indirectly
 * callable parameter cannot prove that.
 */
export function privateIndices(
  { mod, accesses, calls, exposed }: ViewUses,
  check: (slot: number) => boolean,
  needed: (access: ViewAccess) => boolean,
): boolean {
  const { code } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const written = localsWrittenIn(code);
  /** Parameters that hand on an index. */
  const pending = new Map<string, [number, number]>();
  const isPrivate = (fn: number, row: number | undefined): boolean => {
    if (row === undefined) return false;
    if (code.is(row, "i32.const")) return check(code.word(row, 0) >>> 0);
    if (!code.is(row, "local.get")) return false;
    const local = code.word(row, 0);
    pending.set(`${fn}/${local}`, [fn, local]);
    return true;
  };
  for (const access of accesses)
    if (needed(access) && (access.isLoaded === false || !isPrivate(access.caller, access.index))) return false;
  // Map iteration includes newly discovered forwarding parameters.
  for (const [target, index] of pending.values()) {
    const fn = mod.functions[target]!;
    const { params } = types[fn.typeIdx]!.definition as FuncTypeDef;
    if (exposed.has(target) || fn.exported || params[index]?.kind !== "i32") return false;
    if (written(fn.list).includes(index)) return false;
    for (const { caller, start, row } of calls.get(target) ?? []) {
      const argument = row - params.length + index;
      for (let at = Math.max(argument + 1, start); at < row; at++)
        if (!isLoad(code, at) && !code.is(at, "i32.const")) return false;
      if (!isPrivate(caller, argument >= start ? argument : undefined)) return false;
    }
  }
  return true;
}
