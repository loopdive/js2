// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../src/ir/types.js";
import { buildArrayTail } from "../../src/runtime/wasmgc/values/array-tail-read-body.js";
import { BUILTIN_REALM_INITIALIZED } from "../../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./neutral-programs.js";

const i32 = { kind: "i32" } as const;
const ext = { kind: "externref" } as const;
const val = (type: ValType) => ({ kind: "val", type }) as const;
const num = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const mode = (value: number): NeutralInstr[] => [global(1), num(value), { op: "i32.eq" }];
const ref = (typeIdx: number) => ({ kind: "ref", typeIdx }) as const;
const nullable = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
const toExternal = { op: "value.from_object" } as const;
const fromExternal = { op: "value.to_object" } as const;
const externalNull = { op: "value.null" } as const;

/** The real scan loop receives live data, accessor, hole and dirty-array
 * answers from minimal checked probes. This isolates it from frontend limits. */
export function defineArrayScanWitness(): (mode: number) => number {
  const object = 0,
    entry = 1;
  const mod = neutralModule();
  mod.types.push(
    {
      kind: "struct",
      fields: ["id", "unused1", "unused2", "unused3", "flags"].map((name) => ({ name, type: i32, mutable: false })),
    },
    {
      kind: "struct",
      fields: [
        { name: "key", type: { kind: "eqref" }, mutable: false },
        { name: "value", type: { kind: "anyref" }, mutable: false },
        { name: "flags", type: i32, mutable: false },
      ],
    },
    { kind: "func", params: [ext, ext, ext, i32, ext], results: [ext] },
    { kind: "func", params: [ref(object), ext], results: [nullable(entry)] },
    { kind: "func", params: [ext, { kind: "f64" }], results: [ext] },
    { kind: "func", params: [ext, ext], results: [ext] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push(
    { name: "state", type: i32, mutable: false, init: [num(BUILTIN_REALM_INITIALIZED)] },
    { name: "mode", type: i32, mutable: true, init: [num(0)] },
  );
  for (const [id, flag] of [
    [0, 0],
    [1, flags.arrayExotic],
    [2, 0],
    [3, 0],
    [1, flags.arrayExotic | flags.nonExtensible],
  ]) {
    mod.globals.push({
      name: "object" + mod.globals.length,
      type: ref(object),
      mutable: false,
      init: [num(id!), num(0), num(0), num(0), num(flag!), { op: "record.new", type: object }],
    });
  }
  const iff = (type: ValType, yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr => ({
    op: "if",
    blockType: val(type),
    then: yes,
    else: no,
  });
  const valI31 = (value: number): NeutralInstr[] => [num(value), { op: "integer.box" }];
  const objectId = { op: "record.get", type: object, field: 0 } as const;
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: false,
  });

  mod.functions.push(
    {
      name: "scan",
      typeIdx: 2,
      exported: false,
      ...buildArrayTail(
        {
          state: 0,
          objectTypeIdx: object,
          entryTypeIdx: entry,
          mapTypeIdx: 0,
          findOrdinary: 1,
          lengthKey: [externalNull],
        },
        2,
        { kind: "scan", indexRead: 2, fieldRead: 3 },
      ),
    },
    fn("find", 3, [
      { op: "object.null", type: COMPARABLE_OBJECT },
      get(0),
      objectId,
      { op: "i32.eqz" },
      iff(
        { kind: "anyref" },
        [...mode(11), iff(ref(object), [global(6)], [global(3)])],
        [...mode(3), iff({ kind: "anyref" }, [global(3)], [...mode(7), iff({ kind: "eqref" }, valI31(0), valI31(2))])],
      ),
      ...mode(1),
      num(flags.accessor),
      { op: "i32.mul" },
      { op: "record.new", type: entry },
    ]),
    fn("index", 4, [
      get(1),
      { op: "f64.const", value: 0 },
      { op: "f64.eq" },
      iff(ext, [global(4), toExternal], [...mode(2), iff(ext, [externalNull], [global(5), toExternal])]),
    ]),
    fn("field", 5, [
      ...mode(4),
      iff(
        ext,
        [externalNull],
        [
          ...mode(5),
          iff(
            ext,
            [global(4), toExternal],
            [
              get(0),
              fromExternal,
              { op: "object.as", type: object },
              objectId,
              num(2),
              { op: "i32.eq" },
              ...mode(6),
              { op: "i32.or" },
              num(8),
              { op: "i32.mul" },
              { op: "integer.box" },
              toExternal,
            ],
          ),
        ],
      ),
    ]),
    {
      name: "run",
      typeIdx: 6,
      exported: true,
      locals: [{ name: "result", type: ext }],
      body: [
        get(0),
        { op: "global.set", index: 1 },
        global(2),
        toExternal,
        externalNull,
        externalNull,
        ...mode(9),
        iff(i32, [num(0)], [num(8)]),
        ...mode(9),
        iff(ext, [...valI31(8), toExternal], [...mode(10), iff(ext, [global(4), toExternal], [externalNull])]),
        { op: "call", funcIdx: 0 },
        { op: "local.tee", index: 1 },
        { op: "object.is_null" },
        iff(i32, [num(0)], [get(1), fromExternal, { op: "object.as", type: object }, objectId]),
      ],
    },
  );
  mod.exports.push({ name: "run", desc: { kind: "func", index: 4 } });
  const { run } = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod))).exports;
  return run as (mode: number) => number;
}
