// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildScopeScanGuard } from "../../src/backend/wasmgc/program/scope-scan-guards.js";
import type { NativeReceiverSlots } from "../../src/backend/wasmgc/program/receiver-layout-bodies.js";
import { emitBinary } from "../../src/emit/binary.js";
import { createEmptyModule, type Instr, type ValType } from "../../src/ir/types.js";
import { BUILTIN_REALM_INITIALIZED } from "../../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";

const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const eq = { kind: "eqref" } as const;
const nullable = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
const n = (value: number): Instr => ({ op: "i32.const", value });
const get = (index: number): Instr => ({ op: "local.get", index });
const nil: Instr = { op: "ref.null.eq" };
const opI31: Instr = { op: "ref.i31" };
const block = (type: ValType, yes: Instr[], no: Instr[]): Instr => ({
  op: "if",
  blockType: { kind: "val", type },
  then: yes,
  else: no,
});
const mode = (value: number): Instr[] => [{ op: "global.get", index: 1 }, n(value), { op: "i32.eq" }];
const field = (type: ValType) => ({ name: "test", type, mutable: false });
const make = (typeIdx: number): Instr => ({ op: "struct.new", typeIdx });

/** Exercise the generated cached guard. The scan stub models its checked
 * nullable result and the field stub returns that element's live bitmask. */
export function defineScopeScanGuardWitness(): (mode: number) => number {
  const [object, entry, view, receiver, tagged, guardType, scanType, fieldType, equalityType, runType] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
  ] as const;
  const mod = createEmptyModule();
  const base = [field(any), field(any), field(i32), field(i32), field(i32), field(i32)];
  mod.types.push(
    { kind: "struct", fields: base, final: false, superTypeIdx: -1 },
    { kind: "struct", fields: [field(eq), field(any), field(i32), field(i32), field(any), field(any)] },
    { kind: "array", element: nullable(entry), mutable: true },
    { kind: "struct", fields: [...base, field(nullable(view))], final: true, superTypeIdx: object },
    { kind: "struct", fields: [field(i32)] },
    {
      kind: "func",
      params: [...Array<ValType>(9).fill(any), i32, ...Array<ValType>(6).fill(any), i32, any, any, any],
      results: [i32],
    },
    { kind: "func", params: [any, any, any, i32, any, nullable(view)], results: [any] },
    { kind: "func", params: [any, any], results: [any] },
    { kind: "func", params: [any, any], results: [i32] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push(
    { name: "state", type: i32, mutable: false, init: [n(BUILTIN_REALM_INITIALIZED)] },
    { name: "mode", type: i32, mutable: true, init: [n(0)] },
  );
  const tags = [1, 2, 3, 4, 5].map((tag) => ({ type: tagged, field: 0, tag }));
  const probe = buildScopeScanGuard(
    guardType,
    { object, propEntry: entry, propMap: view, state: 0 } as NativeReceiverSlots,
    1,
    3,
    tags,
    2,
    { receiverType: receiver, receiverField: 6, entries: [0, 1, 2, 3, 4], scanView: 1 },
  );
  const fn = (name: string, typeIdx: number, body: Instr[]) => ({ name, typeIdx, body, locals: [], exported: false });
  const carrier = (value: number): Instr[] => [n(value), opI31];
  const descriptors = tags.flatMap(({ tag }, i): Instr[] => {
    const accessor = i < 2 || i === 4;
    const closure = i === 0 ? [...mode(3), block(i32, [n(9)], [n(tag)]), make(tagged)] : [n(tag), make(tagged)];
    const kind = n(accessor ? flags.accessor : 0);
    const bits =
      i === 0 ? [...mode(2), block(i32, [n(flags.tombstone)], [...mode(4), block(i32, [n(0)], [kind])])] : [kind];
    const fields = [
      nil,
      ...(accessor ? [nil] : closure),
      ...bits,
      n(0),
      ...(accessor ? closure : [nil]),
      nil,
      make(entry),
    ];
    return i ? fields : [...mode(10), block(nullable(entry), [{ op: "ref.null", typeIdx: entry }], fields)];
  });
  mod.functions.push(
    probe,
    fn("scan", scanType, [...mode(8), block(any, [nil], [...mode(7), block(i32, [n(24)], [n(8)]), opI31])]),
    fn("field", fieldType, [get(0)]),
    fn("equal", equalityType, [
      get(0),
      { op: "ref.cast_null", typeIdx: -19 },
      get(1),
      { op: "ref.cast_null", typeIdx: -19 },
      { op: "ref.eq" },
    ]),
    {
      ...fn("run", runType, [
        get(0),
        { op: "global.set", index: 1 },
        nil,
        nil,
        n(0),
        n(0),
        ...mode(9),
        n(flags.nonExtensible),
        { op: "i32.mul" },
        n(0),
        ...mode(11),
        block(
          nullable(view),
          [{ op: "ref.null", typeIdx: view }],
          [...descriptors, { op: "array.new_fixed", typeIdx: view, length: 5 }],
        ),
        make(receiver),
        ...mode(1),
        block(i32, [n(1)], [n(0)]),
        opI31,
        nil,
        nil,
        nil,
        ...carrier(1),
        ...carrier(2),
        nil,
        nil,
        n(8),
        nil,
        ...mode(5),
        block(any, [n(3), make(tagged)], [nil]),
        nil,
        nil,
        nil,
        ...carrier(3),
        n(16),
        ...mode(6),
        block(any, [n(4), make(tagged)], [nil]),
        nil,
        nil,
        { op: "call", funcIdx: 0 },
      ]),
      exported: true,
    },
  );
  mod.exports.push({ name: "run", desc: { kind: "func", index: 4 } });
  const module = new WebAssembly.Module(emitBinary(mod) as BufferSource);
  return new WebAssembly.Instance(module).exports.run as (mode: number) => number;
}
