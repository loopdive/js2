// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
  i32Const as n,
  ifEmpty,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { buildObjectHintedIndex, buildExactObjectKeyMatch } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { neutralToGc } from "../../../wasm/physical/neutral-to-gc.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
const miss: Instr = { op: "br_if", depth: 0 };
const eqz: Instr = { op: "i32.eqz" };
const ret: Instr = { op: "return" };
type FieldTest = NonNullable<NativeReceiverSlots["fieldTest"]>;

export function checkedMap({ object, state }: NativeReceiverSlots, value: number, map: number): Instr[] {
  return [
    get(value),
    { op: "ref.test", typeIdx: object },
    eqz,
    miss,
    { op: "global.get", index: state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(value),
    { op: "ref.cast", typeIdx: object },
    field(object, OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss,
    // Lazy records have no ordinary map yet. Let the original reader handle them.
    get(value),
    { op: "ref.cast", typeIdx: object },
    field(object, OBJECT_FIELD.props),
    tee(map),
    { op: "ref.is_null" },
    miss,
  ];
}

/** For a checked map and a hashed key, return only an exact slot. The caller
 * must still reject tombstones and apply its own descriptor-kind policy. */
export function hintedPropertyCell(
  { propMap, propEntry, hashedString }: NativeReceiverSlots,
  at: { map: number; cell: number },
  key: number,
): Instr[] {
  return [
    get(at.map),
    ...neutralToGc(
      buildObjectHintedIndex(hashedString, key, [get(at.map), { op: "sequence.length" }, n(1), { op: "i32.sub" }]),
    ),
    { op: "array.get", typeIdx: propMap },
    tee(at.cell),
    { op: "ref.is_null" },
    miss,
    ...neutralToGc(buildExactObjectKeyMatch(propEntry, at.cell, key)),
    eqz,
    miss,
  ];
}

export function liveField(s: NativeReceiverSlots, at: { map: number; cell: number }, key: number): Instr[] {
  const { propEntry } = s;
  return [
    ...hintedPropertyCell(s, at, key),
    ...neutralToGc(maskOwnDataEntryFlags(propEntry, at.cell)),
    miss,
    get(at.cell),
    field(propEntry, PROP_ENTRY_FIELD.value),
  ];
}

/** Emit inside an empty block. Only null and boxed false fall through.
 * The caller verified each literal key. No JS can run between the probes,
 * so the map stays live even as the scratch value is reused for each field. */
export function emitFalseFieldTests(
  slots: NativeReceiverSlots,
  test: FieldTest,
  at: { value: number; map: number; cell: number; key: number },
  keys: readonly number[],
): Instr[] {
  const out = checkedMap(slots, at.value, at.map);
  const nestedMiss: Instr = { op: "br_if", depth: 1 };
  for (const index of keys) {
    out.push(
      { op: "global.get", index },
      { op: "ref.cast", typeIdx: slots.hashedString },
      set(at.key),
      ...liveField(slots, at, at.key),
      tee(at.value),
      { op: "ref.is_null" },
      eqz,
      ifEmpty([
        get(at.value),
        { op: "ref.test", typeIdx: test.boolean },
        eqz,
        nestedMiss,
        get(at.value),
        { op: "ref.cast", typeIdx: test.boolean },
        field(test.boolean, 0),
        nestedMiss,
      ]),
    );
  }
  return out;
}

/** Only exact live own data can bypass the original Get. No observable code runs
 * before a miss. A hit returns the live value or its current truth value. */
function reader(s: NativeReceiverSlots, test: FieldTest | undefined, fused: number, typeIdx: number): WasmFunction {
  const { propMap, propEntry } = s;
  const { at, locals } = localSlotTable(3, {
    map: { name: "map", type: nullable(propMap) },
    cell: { name: "cell", type: nullable(propEntry) },
  });
  const value = 3 + locals.length;
  if (test) locals.push({ name: "value", type: anyref });
  const convert: Instr[] = test ? [{ op: "call", funcIdx: test.truth }] : [];
  const convertHit: Instr[] = test
    ? [
        tee(value),
        { op: "ref.test", typeIdx: test.boolean },
        ifEmpty([get(value), { op: "ref.cast", typeIdx: test.boolean }, field(test.boolean, 0), ret]),
        get(value),
        { op: "ref.is_null" },
        ifEmpty([n(0), ret]),
        get(value),
        ...convert,
      ]
    : [];
  return {
    name: test ? "__test_literal_field" : "__read_literal_field",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...checkedMap(s, 0, at.map), ...liveField(s, at, 1), ...convertHit, ret],
      },
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: fused },
      ...convert,
    ],
  };
}

/** Preserve every store and later use of the original JS value. The consumer
 * selects a smaller reader but does not establish a type for the payload. */
function savedConsumer(ops: Instr[], i: number, truth: (op: Instr | undefined) => boolean): boolean {
  const save = ops[i];
  const set = save?.op === "local.tee" ? i + 1 : i;
  const store = ops[set],
    read = ops[set + 1],
    use = ops[set + 2];
  return (
    store?.op === "local.set" &&
    read?.op === "local.get" &&
    (read.index === store.index || (save?.op === "local.tee" && read.index === save.index)) &&
    (truth(use) || (use?.op === "ref.test" && use.typeIdx === SMALL_INTEGER))
  );
}

export function fuseFieldTests<M extends PhysicalModuleStorage>(
  mod: M,
  slots: NativeReceiverSlots,
  test: FieldTest,
  fused: number,
  children: (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr,
): M {
  const extra: WasmFunction[] = [];
  const signatures: FuncTypeDef[] = [];
  let sig: number | undefined, predicate: number | undefined, value: number | undefined;
  const add = (convert: boolean) => {
    sig ??= indexPhysicalTypes(mod.types).entries.length;
    const target = mod.functions.length + extra.length;
    extra.push(reader(slots, convert ? test : undefined, fused, sig + signatures.length));
    signatures.push({
      kind: "func",
      params: [anyref, nullable(slots.hashedString), i32],
      results: [convert ? i32 : anyref],
    });
    return target;
  };
  const match = directCallMatcher(mod);
  const truth = (op: Instr | undefined) => match(op, test.truth);
  const functions = mod.functions.map((fn) => {
    let hasRead = false;
    walkInstructionDag(fn.body, (op) => {
      if (match(op, fused)) hasRead = true;
    });
    if (!hasRead) return fn;
    let changed = false;
    const memo = new WeakMap<Instr[], Instr[]>();
    const rewrite = (ops: Instr[]): Instr[] => {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out: Instr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (
          op.op === "global.get" &&
          ops[i + 1]?.op === "i32.const" &&
          match(ops[i + 2], fused) &&
          literalPropertyKey(mod.globals[op.index], slots.hashedString)
        ) {
          const consume = truth(ops[i + 3]);
          if (consume || savedConsumer(ops, i + 3, truth)) {
            const target = consume ? (predicate ??= add(true)) : (value ??= add(false));
            out.push(op, { op: "ref.cast", typeIdx: slots.hashedString }, ops[i + 1]!, { op: "call", funcIdx: target });
            i += consume ? 3 : 2;
            changed = true;
            continue;
          }
        }
        out.push(children(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
  if (!extra.length) return mod;
  functions.push(...extra);
  return { ...mod, functions, types: [...mod.types, ...signatures] };
}
