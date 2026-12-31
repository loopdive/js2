// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  buildInlineNativeStringLiteral,
  buildNativeWtf16LiteralInitializer,
} from "../../src/runtime/wasmgc/values/string-literal-bodies.js";
import {
  createAnyStringShape,
  createHashedStringShape,
  createNativeStringShape,
  createStringDataType,
  type NativeStringLayout,
} from "../../src/runtime/wasmgc/values/string-layouts.js";
import { literalExclusions } from "../../src/backend/wasmgc/program/literal-string-equality.js";
import { buildScopeScanGuard } from "../../src/backend/wasmgc/program/scope-scan-guards.js";
import type { NativeReceiverSlots } from "../../src/backend/wasmgc/program/receiver-layout-bodies.js";
import type { ValType } from "../../src/ir/types.js";
import { BUILTIN_REALM_INITIALIZED } from "../../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./neutral-programs.js";

const i32 = { kind: "i32" } as const;
const any = { kind: "anyref" } as const;
const eq = { kind: "eqref" } as const;
const nullable = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const opI31: NeutralInstr = { op: "integer.box" };
const block = (type: ValType, yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type },
  then: yes,
  else: no,
});
const mode = (value: number): NeutralInstr[] => [{ op: "global.get", index: 1 }, n(value), { op: "i32.eq" }];
const field = (type: ValType) => ({ name: "test", type, mutable: false });
const make = (typeIdx: number): NeutralInstr => ({ op: "record.new", type: typeIdx });

/** Number the native string shapes of these hand-built GC fixtures. */
export function literalFixtureTypes(layout: NativeStringLayout, nullableBacking = false) {
  const data = { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } as const;
  const shapes = [
    createAnyStringShape(-1),
    createNativeStringShape(nullableBacking ? nullable(data.typeIdx) : data, layout.anyStrTypeIdx),
    createHashedStringShape(data, layout.nativeStrTypeIdx),
  ];
  return [createStringDataType(), ...shapes.map(({ parent, ...shape }) => ({ ...shape, superTypeIdx: parent }))];
}

/** Exercise the generated cached guard. The scan stub models its checked
 * nullable result and the field stub returns that element's live bitmask. */
export function defineScopeScanGuardWitness(literals = false, nullableBacking = false): (mode: number) => number {
  const [object, entry, view, receiver, tagged, guardType, scanType, fieldType, equalityType, runType] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
  ] as const;
  const mod = neutralModule();
  const base = [field(any), field(any), field(i32), field(i32), field(i32), field(i32)];
  mod.types.push(
    { kind: "struct", name: "Object", fields: base, final: false, superTypeIdx: -1 },
    { kind: "struct", name: "Entry", fields: [field(eq), field(any), field(i32), field(i32), field(any), field(any)] },
    { kind: "array", name: "View", element: nullable(entry), mutable: true },
    { kind: "struct", name: "Receiver", fields: [...base, field(nullable(view))], final: true, superTypeIdx: object },
    { kind: "struct", name: "Tagged", fields: [field(i32)] },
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
  const layout = {
    nativeStrDataTypeIdx: 10,
    anyStrTypeIdx: 11,
    nativeStrTypeIdx: 12,
    hashedStrTypeIdx: 13,
    consStrTypeIdx: -1,
    utf8StrDataTypeIdx: -1,
    utf8StrTypeIdx: -1,
  };

  mod.globals.push(
    { name: "state", type: i32, mutable: false, init: [n(BUILTIN_REALM_INITIALIZED)] },
    { name: "mode", type: i32, mutable: true, init: [n(0)] },
  );
  const tags = [1, 2, 3, 4, 5].map((tag) => ({ type: tagged, field: 0, tag }));
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: false,
  });
  const carrier = (value: number): NeutralInstr[] => [n(value), opI31];
  const descriptors = tags.flatMap(({ tag }, i): NeutralInstr[] => {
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
    return i ? fields : [...mode(10), block(nullable(entry), [{ op: "object.null", type: entry }], fields)];
  });
  function input(): NeutralInstr[] {
    if (!literals) return [...mode(1), block(i32, [n(1)], [n(0)]), opI31];
    // All values are slices starting one unit into their backing store.
    let result: NeutralInstr[] = [nil];
    for (const [index, word] of ["ad", "ab", "ac", "😀", "😁", "a", "", "abc"].entries()) {
      const slice = buildInlineNativeStringLiteral(layout, "_" + word);
      slice[0] = n(word.length);
      slice[1] = n(1);
      result = [...mode(index + 12), block(any, slice, result)];
    }
    if (nullableBacking) {
      const absent: NeutralInstr[] = [
        n(2),
        n(0),
        { op: "object.null", type: layout.nativeStrDataTypeIdx },
        make(layout.nativeStrTypeIdx),
      ];
      result = [...mode(21), block(any, absent, result)];
    }
    return result;
  }
  const literal = (index: number): NeutralInstr => ({ op: "global.get", index: index + 1 });
  mod.functions.push(
    fn("probe", guardType, [n(0)]),
    fn("scan", scanType, [...mode(8), block(any, [nil], [...mode(7), block(i32, [n(24)], [n(8)]), opI31])]),
    fn("field", fieldType, [get(0)]),
    fn("equal", equalityType, [
      get(0),
      { op: "object.as", type: -19, nullable: true },
      get(1),
      { op: "object.as", type: -19, nullable: true },
      { op: "object.same" },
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
          [{ op: "object.null", type: view }],
          [...descriptors, { op: "sequence.new_fixed", type: view, length: 5 }],
        ),
        make(receiver),
        ...input(),
        nil,
        nil,
        nil,
        ...(literals ? [literal(1)] : carrier(1)),
        ...(literals ? [literal(2)] : carrier(2)),
        nil,
        nil,
        n(8),
        nil,
        ...mode(5),
        block(any, [n(3), make(tagged)], [nil]),
        nil,
        nil,
        nil,
        ...(literals ? [literal(3)] : carrier(3)),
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
  let names;
  if (literals) {
    const string = nullable(layout.anyStrTypeIdx);
    mod.types.push(...literalFixtureTypes(layout, nullableBacking), {
      kind: "func",
      params: [string, string],
      results: [i32],
    });
    mod.functions.push(fn("sameString", 14, [n(0)]));
    for (const word of ["ab", "ac", "😀", "mutable"]) {
      mod.globals.push({
        name: word,
        mutable: word === "mutable",
        type: string,
        init: buildNativeWtf16LiteralInitializer(layout, word),
      });
    }
    mod.literalStringEquality = {
      strictEq: 3,
      equals: 5,
      string: layout.anyStrTypeIdx,
      hashedString: layout.hashedStrTypeIdx,
    };
    const plan = literalExclusions(mod, 3)!;
    names = plan([2, 3, 4]);
    if (!names || plan([2, 5]) || plan(Array<number>(13).fill(2)) || literalExclusions(mod, 5))
      throw new Error("expected only immutable, bounded literal exclusions at the strict target");
  }
  mod.functions[0] = buildScopeScanGuard(
    guardType,
    { object, propEntry: entry, propMap: view, state: 0 } as NativeReceiverSlots,
    1,
    3,
    tags,
    2,
    { receiverType: receiver, receiverField: 6, entries: [0, 1, 2, 3, 4], scanView: 1 },
    names,
  );
  mod.exports.push({ name: "run", desc: { kind: "func", index: 4 } });
  const module = new WebAssembly.Module(emitGc(mod) as BufferSource);
  return new WebAssembly.Instance(module).exports.run as (mode: number) => number;
}
