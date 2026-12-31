// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localTee as tee,
  globalGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CodeEntry, Packed, PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes, type PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex, rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { builtinOwnData } from "./builtin-own-data.js";
import { projectionRewriter } from "./closed-projection.js";
import type { BlockType, LocalDef } from "../../../wasm/model/instructions.js";
import type { FunctionObjectSlots } from "./pending-function-objects.js";
import type { LiteralTableSlots } from "./literal-tables.js";
import type { StringMethodSlots } from "./string-method-cells.js";

export interface BuiltinSingletonReadSlots {
  readonly ownData?: { readonly get: number | undefined; readonly object: number };
  readonly literals?: LiteralTableSlots;
  readonly state: number;
  readonly initialize: number;
  readonly getters: ReadonlyMap<number, number>;
  /** (#9471) Where the program holds source function objects: what makes them. */
  readonly functionObjects?: FunctionObjectSlots;
  /** (#9614) Where the program reads methods of texts by name. */
  readonly stringMethods?: StringMethodSlots;
}
interface Sites extends BuiltinSingletonReadSlots {
  readonly program: ReadonlySet<number>;
}
const sitesByTypes = new WeakMap<readonly TypeDef[], Sites>();
const i32 = { kind: "i32" } as const;
const maxSitesPerFunction = 24;

export function registerBuiltinSingletonReads(types: readonly TypeDef[], slots: Sites): void {
  sitesByTypes.set(types, slots);
}

export function registeredBuiltinRealm(types: readonly TypeDef[]) {
  return sitesByTypes.get(types);
}

export function copyBuiltinSingletonReads(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = sitesByTypes.get(original);
  if (slots) registerBuiltinSingletonReads(copy, slots);
}

const isReady = (code: PackedCode, row: number) => code.is(row, "i32.const", BUILTIN_REALM_INITIALIZED);
const straightLine = new Set([
  "local.get",
  "local.tee",
  "local.set",
  "global.get",
  "i32.const",
  "i64.const",
  "f64.const",
  "object.is",
  "object.as",
  "object.non_null",
  "object.is_null",
  "object.same",
  "record.get",
  "sequence.get",
  "sequence.length",
  "i32.eq",
  "i32.eqz",
  "i32.ne",
  "i32.and",
  "i32.or",
  "drop",
  "select",
]);

/**
 * Marks the calls of getters in the functions of the program, so that copies of them in other functions can use the proof
 * without confusing native bootstrap or JS property lookup bodies for callers.
 */
export function markBuiltinReads<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M, slots: Sites): M {
  const { getters, program } = slots;
  const rewrite = projectionRewriter(seek([], mod, { calls: getters.keys() }), (ops, child) =>
    ops.map((op) =>
      op.op === "call" && getters.has(physicalFunctionIndex(mod, op.funcIdx))
        ? { ...op, readsBuiltin: true }
        : rewriteChildren(op, child),
    ),
  );
  return {
    ...mod,
    functions: mod.functions.map((fn, index) => (program.has(index) ? withBody(fn, rewrite(fn.body)) : fn)),
  };
}

/** What a getter does once its realm is there. */
interface Reader {
  /** The rows that load the object, and a list of them. */
  readonly load: readonly number[];
  readonly list: number;
  readonly blockType: BlockType;
}

/** The getters that still have the body they were made with. */
function singletonReaders(mod: PackedStorage, slots: Sites, types: readonly PhysicalTypeEntry[]) {
  const { code } = mod;
  const calls = rowCallMatcher(mod);
  const readers = new Map<number, Reader>();
  for (const [getter, singleton] of slots.getters) {
    const fn = mod.functions[getter];
    const signature = fn && types[fn.typeIdx]?.definition;
    if (!fn || fn.locals.length || signature?.kind !== "func" || signature.params.length) continue;
    const [result] = signature.results;
    if (signature.results.length !== 1 || !["externref", "anyref", "eqref"].includes(result!.kind)) continue;
    const rows = code.rowsOf(fn.list);
    if (rows.length !== (result!.kind === "externref" ? 7 : 6)) continue;
    const [state, ready, ne, slow, get, cast, conversion] = rows as [
      number,
      number,
      number,
      number,
      number,
      number,
      number?,
    ];
    const branch = code.part(slow);
    if (branch?.op !== "if" || branch.blockType.kind !== "empty") continue;
    const [first, ...others] = Array.from(code.nestedIn(slow));
    if (
      code.is(state, "global.get", slots.state) &&
      isReady(code, ready) &&
      code.is(ne, "i32.ne") &&
      others.every((list) => code.isEmpty(list)) &&
      code.end(first!) - code.start(first!) === 1 &&
      calls(code.start(first!), slots.initialize) &&
      code.is(get, "global.get", singleton) &&
      code.is(cast, "object.non_null") &&
      (conversion === undefined || code.is(conversion, "value.from_object"))
    ) {
      const load = rows.slice(4);
      readers.set(getter, { load, list: code.add(load), blockType: { kind: "val", type: result! } });
    }
  }
  return readers;
}

/** What is known at a place of the code about the realm being there. */
interface Readiness {
  /** The code only gets here with a finished realm. */
  isProven: boolean;
  /** Where the result of the first test of this stretch goes into a local, once a second read asks for it. */
  test: number | "kept" | undefined;
}

/** Writes the reads of one function: the load of the object, behind a test where nothing proves the realm. */
function readWriter(code: PackedCode, state: number, allocate: (slot: LocalDef) => number) {
  let shared: number | undefined;
  return (out: CodeEntry[], row: number, { load, list, blockType }: Reader, readiness: Readiness) => {
    if (readiness.isProven) {
      out.push(...load);
      return;
    }
    if (readiness.test === undefined) {
      out.push(globalGet(state), n(BUILTIN_REALM_INITIALIZED), { op: "i32.eq" });
      readiness.test = out.length;
    } else {
      shared ??= allocate({ name: "builtinRealmReady", type: i32 });
      if (readiness.test !== "kept") out.splice(readiness.test, 0, tee(shared));
      readiness.test = "kept";
      out.push(get(shared));
    }
    // A false cached result only takes the original getter. It cannot
    // claim readiness after reentry or if only part of bootstrap ran.
    const test: NeutralInstr = { op: "if", blockType, then: [], else: [] };
    out.push({ of: test, nested: [list, code.add([row])] });
  };
}

/** Reads the objects of the realm in place, behind one test for all of a stretch without branches and calls. */
export function readBuiltinsInPlace<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  slots: Sites,
  closed: M["functions"],
): Packed<M> {
  if (mod.imports.length || mod.globals[slots.state]?.type.kind !== "i32") return mod;
  const { code } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const readers = singletonReaders(mod, slots, types);
  if (!readers.size) return mod;
  const readerOf = (row: number) => {
    const callee = code.callee(row);
    return callee === undefined ? undefined : readers.get(physicalFunctionIndex(mod, callee));
  };
  /** Whether the branch in `row` leaves unless the realm is there. */
  const provesRealm = (row: number, start: number) =>
    row - 3 >= start &&
    code.is(row, "br_if") &&
    code.is(row - 1, "i32.ne") &&
    isReady(code, row - 2) &&
    code.is(row - 3, "global.get", slots.state);
  const ownData = builtinOwnData(mod, types, slots, closed);
  const isSought = code.holding((row) => !!readerOf(row));
  const functions = mod.functions.map((fn, index) => {
    const isOfProgram = slots.program.has(index);
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func" || !isSought(fn.list)) return fn;
    const local = signature.params.length + fn.locals.length;
    const extra: LocalDef[] = [];
    const allocate = (slot: LocalDef) => local + extra.push(slot) - 1;
    const inline = isOfProgram ? ownData?.(allocate) : undefined;
    const writeRead = readWriter(code, slots.state, allocate);
    let count = 0;
    const rewritten = new Map<number, number>();
    /** Lists in the order of the code, which decides on the numbers of the locals and which reads are within the limit. */
    function rewrite(list: number): number {
      if (!isSought(list)) return list;
      const known = rewritten.get(list);
      if (known !== undefined) return known;
      const [start, end] = [code.start(list), code.end(list)];
      let readiness: Readiness = { isProven: false, test: undefined };
      let isChanged = false;
      const out: CodeEntry[] = [];
      for (let row = start; row < end; row++) {
        const reader = isOfProgram || code.isMarked(row, "readsBuiltin") ? readerOf(row) : undefined;
        if (!reader || count >= maxSitesPerFunction) {
          if (!straightLine.has(code.name(row))) readiness = { isProven: provesRealm(row, start), test: undefined };
          const entry = code.withNested(row, rewrite);
          out.push(entry);
          isChanged ||= entry !== row;
          continue;
        }
        count++;
        isChanged = true;
        writeRead(out, row, reader, readiness);
        const site = inline?.(row, end, reader.load[0]!);
        if (site) {
          out.push(...site.body);
          row = site.last;
          // The original Get can call user code on a miss.
          readiness = { isProven: false, test: undefined };
        }
      }
      const result = isChanged ? code.add(out) : list;
      rewritten.set(list, result);
      return result;
    }
    const list = rewrite(fn.list);
    return count ? { ...fn, list, locals: [...fn.locals, ...extra] } : fn;
  });
  return { ...mod, functions };
}
