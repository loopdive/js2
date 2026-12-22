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
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildObjectHintedIndex, buildExactObjectKeyMatch } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
const ret: NeutralInstr = { op: "return" };
type FieldTest = NonNullable<NativeReceiverSlots["fieldTest"]>;

export function checkedMap({ object, state }: NativeReceiverSlots, value: number, map: number): NeutralInstr[] {
  return [
    get(value),
    { op: "object.is", type: object },
    eqz,
    miss,
    { op: "global.get", index: state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(value),
    { op: "object.as", type: object },
    field(object, OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss,
    // Lazy records have no ordinary map yet. Let the original reader handle them.
    get(value),
    { op: "object.as", type: object },
    field(object, OBJECT_FIELD.props),
    tee(map),
    { op: "object.is_null" },
    miss,
  ];
}

/** For a checked map and a hashed key, return only an exact slot. The caller
 * must still reject tombstones and apply its own descriptor-kind policy. */
export function hintedPropertyCell(
  { propMap, propEntry, hashedString }: NativeReceiverSlots,
  at: { map: number; cell: number },
  key: number,
): NeutralInstr[] {
  return [
    get(at.map),
    ...buildObjectHintedIndex(hashedString, key, [get(at.map), { op: "sequence.length" }, n(1), { op: "i32.sub" }]),
    { op: "sequence.get", type: propMap },
    tee(at.cell),
    { op: "object.is_null" },
    miss,
    ...buildExactObjectKeyMatch(propEntry, at.cell, key),
    eqz,
    miss,
  ];
}

export function liveField(s: NativeReceiverSlots, at: { map: number; cell: number }, key: number): NeutralInstr[] {
  const { propEntry } = s;
  return [
    ...hintedPropertyCell(s, at, key),
    ...maskOwnDataEntryFlags(propEntry, at.cell),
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
): NeutralInstr[] {
  const out = checkedMap(slots, at.value, at.map);
  const nestedMiss: NeutralInstr = { op: "br_if", depth: 1 };
  for (const index of keys) {
    out.push(
      { op: "global.get", index },
      { op: "object.as", type: slots.hashedString },
      set(at.key),
      ...liveField(slots, at, at.key),
      tee(at.value),
      { op: "object.is_null" },
      eqz,
      ifEmpty([
        get(at.value),
        { op: "object.is", type: test.boolean },
        eqz,
        nestedMiss,
        get(at.value),
        { op: "object.as", type: test.boolean },
        field(test.boolean, 0),
        nestedMiss,
      ]),
    );
  }
  return out;
}

/** Only exact live own data can bypass the original Get. No observable code runs
 * before a miss. A hit returns the live value or its current truth value. */
function reader(
  s: NativeReceiverSlots,
  test: FieldTest | undefined,
  fused: number,
  typeIdx: number,
): WasmFunction<NeutralInstr> {
  const { propMap, propEntry } = s;
  const { at, locals } = localSlotTable(3, {
    map: { name: "map", type: nullable(propMap) },
    cell: { name: "cell", type: nullable(propEntry) },
  });
  const value = 3 + locals.length;
  if (test) locals.push({ name: "value", type: anyref });
  const convert: NeutralInstr[] = test ? [{ op: "call", funcIdx: test.truth }] : [];
  const convertHit: NeutralInstr[] = test
    ? [
        tee(value),
        { op: "object.is", type: test.boolean },
        ifEmpty([get(value), { op: "object.as", type: test.boolean }, field(test.boolean, 0), ret]),
        get(value),
        { op: "object.is_null" },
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
function savedConsumer(ops: NeutralInstr[], i: number, truth: (op: NeutralInstr | undefined) => boolean): boolean {
  const save = ops[i];
  const set = save?.op === "local.tee" ? i + 1 : i;
  const store = ops[set],
    read = ops[set + 1],
    use = ops[set + 2];
  return (
    store?.op === "local.set" &&
    read?.op === "local.get" &&
    (read.index === store.index || (save?.op === "local.tee" && read.index === save.index)) &&
    (truth(use) || (use?.op === "object.is" && use.type === SMALL_INTEGER))
  );
}

export function fuseFieldTests<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  test: FieldTest,
  fused: number,
  children: (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
): M {
  const extra: WasmFunction<NeutralInstr>[] = [];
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
  const truth = (op: NeutralInstr | undefined) => match(op, test.truth);
  const functions = mod.functions.map((fn) => {
    let hasRead = false;
    walkInstructionDag(fn.body, (op) => {
      if (match(op, fused)) hasRead = true;
    });
    if (!hasRead) return fn;
    let changed = false;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out: NeutralInstr[] = [];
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
            out.push(op, { op: "object.as", type: slots.hashedString }, ops[i + 1]!, { op: "call", funcIdx: target });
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
