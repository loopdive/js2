// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  localGet as get,
  localTee as tee,
  localSlotTable,
  i32Const as n,
  ifEmpty,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { buildObjectHintedIndex, buildExactObjectKeyMatch } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
const miss: Instr = { op: "br_if", depth: 0 };
const eqz: Instr = { op: "i32.eqz" };
const ret: Instr = { op: "return" };
type FieldTest = NonNullable<NativeReceiverSlots["fieldTest"]>;

/** Only exact live own data can bypass the original Get. No observable code runs
 * before a miss. A hit converts the value we just read, even if its kind changed. */
function reader(s: NativeReceiverSlots, test: FieldTest, fused: number, typeIdx: number): WasmFunction {
  const { object, propMap, propEntry, hashedString } = s;
  const { at, locals } = localSlotTable(3, {
    map: { name: "map", type: nullable(propMap) },
    cell: { name: "cell", type: nullable(propEntry) },
    value: { name: "value", type: anyref },
  });
  return {
    name: "__test_literal_field",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(0),
          { op: "ref.test", typeIdx: object },
          eqz,
          miss,
          { op: "global.get", index: s.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(0),
          { op: "ref.cast", typeIdx: object },
          field(object, OBJECT_FIELD.flags),
          n(BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          miss,
          // Lazy records have no ordinary map yet. Let the original reader handle them.
          get(0),
          { op: "ref.cast", typeIdx: object },
          field(object, OBJECT_FIELD.props),
          tee(at.map),
          { op: "ref.is_null" },
          miss,
          get(at.map),
          ...buildObjectHintedIndex(hashedString, 1, [get(at.map), { op: "array.len" }, n(1), { op: "i32.sub" }]),
          { op: "array.get", typeIdx: propMap },
          tee(at.cell),
          { op: "ref.is_null" },
          miss,
          ...buildExactObjectKeyMatch(propEntry, at.cell, 1),
          eqz,
          miss,
          ...maskOwnDataEntryFlags(propEntry, at.cell),
          miss,
          get(at.cell),
          field(propEntry, PROP_ENTRY_FIELD.value),
          tee(at.value),
          { op: "ref.test", typeIdx: test.boolean },
          ifEmpty([get(at.value), { op: "ref.cast", typeIdx: test.boolean }, field(test.boolean, 0), ret]),
          get(at.value),
          { op: "ref.is_null" },
          ifEmpty([n(0), ret]),
          get(at.value),
          { op: "call", funcIdx: test.truth },
          ret,
        ],
      },
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: fused },
      { op: "call", funcIdx: test.truth },
    ],
  };
}

/** Specialize only the adjacent Get and native ToBoolean pair. The private key
 * is a real hashed literal. Its mutable slot hint predicts a bucket, never a hit. */
export function fuseFieldTests<M extends PhysicalModuleStorage>(
  mod: M,
  slots: NativeReceiverSlots,
  test: FieldTest,
  fused: number,
  children: (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr,
): M {
  const target = mod.functions.length;
  const match = (op: Instr | undefined, index: number) =>
    op?.op === "call" && physicalFunctionIndex(mod, op.funcIdx) === index;
  let used = false;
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
          match(ops[i + 3], test.truth) &&
          literalPropertyKey(mod.globals[op.index], slots.hashedString)
        ) {
          out.push(op, { op: "ref.cast", typeIdx: slots.hashedString }, ops[i + 1]!, { op: "call", funcIdx: target });
          i += 3;
          changed = true;
        } else out.push(children(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    used ||= changed;
    return changed ? { ...fn, body } : fn;
  });
  if (!used) return mod;
  const sig = indexPhysicalTypes(mod.types).entries.length;
  functions.push(reader(slots, test, fused, sig));
  return {
    ...mod,
    functions,
    types: [...mod.types, { kind: "func", params: [anyref, nullable(slots.hashedString), i32], results: [i32] }],
  };
}
