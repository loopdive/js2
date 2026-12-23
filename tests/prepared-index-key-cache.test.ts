// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { buildOrdinaryObjectHashDefinition } from "../src/runtime/wasmgc/values/ordinary-object-key-definitions.js";
import {
  createAnyStringType,
  createHashedStringType,
  createNativeStringType,
  createStringDataType,
  HASHED_STRING_HASH_FIELD,
} from "../src/runtime/wasmgc/values/string-layouts.js";
import {
  buildStringIndexKeyDefinition,
  CACHED_INDEX_KEY_LIMIT,
  SMALL_INDEX_KEY_COUNT,
} from "../src/runtime/wasmgc/values/string-index-key-body.js";
import {
  buildNativeWtf16LiteralInitializer,
  nativeStringLiteralHash,
} from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

it("reuses bounded unsigned index strings and lazily caches their canonical hash", () => {
  const layout = {
    nativeStrDataTypeIdx: 0,
    anyStrTypeIdx: 1,
    nativeStrTypeIdx: 2,
    hashedStrTypeIdx: 3,
    consStrTypeIdx: -1,
    utf8StrDataTypeIdx: -1,
    utf8StrTypeIdx: -1,
  };
  const mod = neutralModule();
  const i32 = { kind: "i32" } as const;
  const extern = { kind: "externref" } as const;
  const ref = (typeIdx: number) => ({ kind: "ref", typeIdx }) as const;
  const nullable = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
  const flat = layout.nativeStrTypeIdx,
    hashed = layout.hashedStrTypeIdx,
    data = layout.nativeStrDataTypeIdx;
  const n = (value: number): PlainInstr => ({ op: "i32.const", value });
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const read = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
    op: "record.get",
    type: typeIdx,
    field: fieldIdx,
  });
  const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
  const fromExt: NeutralInstr = { op: "value.to_object" };
  mod.types.push(
    createStringDataType(),
    createAnyStringType(),
    createNativeStringType(layout),
    createHashedStringType(layout),
    { kind: "array", element: ref(flat), mutable: false },
    { kind: "array", element: nullable(flat), mutable: true },
    { kind: "func", params: [i32], results: [extern] },
    { kind: "func", params: [ref(layout.anyStrTypeIdx)], results: [ref(flat)] },
    { kind: "func", params: [extern], results: [i32] },
    { kind: "func", params: [extern, i32], results: [i32] },
  );
  mod.globals.push(
    {
      name: "small",
      type: ref(4),
      mutable: false,
      init: [
        ...Array.from({ length: SMALL_INDEX_KEY_COUNT }, (_, i) =>
          buildNativeWtf16LiteralInitializer(layout, String(i)),
        ).flat(),
        { op: "sequence.new_fixed", type: 4, length: SMALL_INDEX_KEY_COUNT },
      ],
    },
    {
      name: "lazy",
      type: ref(5),
      mutable: false,
      init: [n(CACHED_INDEX_KEY_LIMIT), { op: "sequence.new_default", type: 5 }],
    },
  );
  const fn = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
    name,
    typeIdx,
    body,
    locals: [],
    exported: true,
  });
  mod.functions.push(
    {
      name: "key",
      typeIdx: 6,
      exported: true,
      ...buildStringIndexKeyDefinition(flat, data, {
        arrayType: 4,
        global: 0,
        lazy: { arrayType: 5, global: 1, hashedType: hashed },
      }),
    },
    { ...fn("flatten", 7, [get(0), cast(flat)]), exported: false },
    {
      name: "hash",
      typeIdx: 8,
      exported: true,
      ...buildOrdinaryObjectHashDefinition({
        ...layout,
        nativeStrRef: ref(flat),
        strDataTypeIdx: data,
        symbolTypeIdx: -1,
        symbolKeysEnabled: false,
        nativeFirst: true,
        strFlattenIdx: 1,
      }),
    },
    fn("length", 8, [get(0), fromExt, cast(flat), read(flat, 0)]),
    fn("unit", 9, [get(0), fromExt, cast(flat), read(flat, 2), get(1), { op: "sequence.get_unsigned", type: data }]),
    fn("hashField", 8, [
      get(0),
      fromExt,
      { op: "object.is", type: hashed },
      {
        op: "if",
        blockType: { kind: "val", type: i32 },
        then: [get(0), fromExt, cast(hashed), read(hashed, HASHED_STRING_HASH_FIELD)],
        else: [n(1)],
      },
    ]),
  );
  mod.functions.forEach((f, index) => {
    if (f.exported) mod.exports.push({ name: f.name, desc: { kind: "func", index } });
  });
  const instance = new WebAssembly.Instance(new WebAssembly.Module(emitGc(mod) as BufferSource));
  const { key, hash, length, unit, hashField } = instance.exports as unknown as {
    key(index: number): unknown;
    hash(key: unknown): number;
    length(key: unknown): number;
    unit(key: unknown, offset: number): number;
    hashField(key: unknown): number;
  };
  for (const index of [0, 15, 16, 17, 99, 100, 510, 511, 512, 1024, 0x80000000, 0xfffffffe, 0xffffffff]) {
    const value = key(index);
    const again = key(index);
    const expected = String(index);
    const cached = index < CACHED_INDEX_KEY_LIMIT;
    const canonical = nativeStringLiteralHash(expected);
    expect(String.fromCharCode(...Array.from({ length: length(value) }, (_, i) => unit(value, i)))).toBe(expected);
    expect(Object.is(value, again)).toBe(cached);
    expect(hashField(value)).toBe(index < SMALL_INDEX_KEY_COUNT ? canonical : cached ? 0 : 1);
    expect(hash(value)).toBe(canonical & 0x7fffffff);
    expect(hashField(again)).toBe(cached ? canonical : 1);
    expect(hash(again)).toBe(canonical & 0x7fffffff);
  }
  // Compare identity without asking the assertion formatter to inspect opaque WasmGC references.
  expect(Object.is(key(16), key(17))).toBe(false);
});

it("reuses private earlier WTF-16 literals in the small index-key cache", async () => {
  const subject = `
    var a = [11], b = [23, 29];
    var out = String(a["0"]) + ":" + String(b["0"]);
    for (var i = 0; i < 10; i++) b.push(i + 100);
    out += ":" + String(b["0"]) + ":" + String(a.pop()) + ":" + String(a.length);
    Object.defineProperty(Array.prototype, "0", {
      get: function () { return 73; }, configurable: true
    });
    try { out += ":" + String(a["0"]); }
    finally { delete Array.prototype["0"]; }
  `;
  const expected = freshRealmOut(subject);
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      `${subject}
if (out !== ${JSON.stringify(expected)}) throw 1;`,
      runnerOptions(),
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = spy.mock.calls.at(-1)?.[0];
    if (!mod) throw new Error("Missing Prepared emission");
    const cache = mod.globals.findIndex(({ name }) => name === "__array_index_keys");
    const init = mod.globals[cache]?.init;
    const zero = init?.[0];
    if (zero?.op !== "global.get") throw new Error("Missing shared zero literal");
    expect(zero.index).toBeLessThan(cache);
    expect(mod.globals[zero.index]?.mutable).toBe(false);
    expect(mod.exports.some(({ desc }) => desc.kind === "global" && desc.index === zero.index)).toBe(false);
    expect(init?.some((op) => op.op === "struct.new")).toBe(true);
    expect(init?.at(-1)).toMatchObject({ op: "array.new_fixed", length: SMALL_INDEX_KEY_COUNT });
    const wasm = new WebAssembly.Module(Uint8Array.from(result.binary));
    (new WebAssembly.Instance(wasm).exports.__module_init as () => void)();
  } finally {
    spy.mockRestore();
  }
}, 60_000);
