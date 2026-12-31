// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as bodies from "../src/runtime/wasmgc/values/object-key-bodies.js";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { emitBinary } from "../src/emit/binary.js";
import {
  reserveNativeStringLiteralResources,
  fillNativeStringLiteralResources,
  requireNativeStringLiteral,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import {
  reserveNativeStringFlattenResources,
  fillNativeStringFlattenResources,
} from "../src/backend/wasmgc/resources/native-string-flatten.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

function resources(symbols: boolean, cached: boolean, nativeFirst: boolean) {
  return {
    anyStrTypeIdx: 10,
    nativeStrTypeIdx: 11,
    nativeStrRef: { kind: "ref", typeIdx: 11 } as ValType,
    strDataTypeIdx: 12,
    hashedStrTypeIdx: cached ? 13 : -1,
    symbolTypeIdx: symbols ? 14 : -1,
    symbolKeysEnabled: symbols,
    nativeFirst,
    strFlattenIdx: 20,
    strEqualsIdx: 21,
    objectTypeIdx: 30,
    propMapTypeIdx: 31,
    propEntryTypeIdx: 32,
    keyEqualsIdx: 22,
    objHashIdx: 23,
    tombstoneFlag: 0x80,
  };
}
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("object key bodies", () => {
  it("shares no emitted instructions across independent builds", () => {
    const instructions = (value: unknown, found = new Set<object>()): Set<object> => {
      if (value && typeof value === "object") {
        if ("op" in value) {
          expect(found.has(value)).toBe(false);
          found.add(value);
        }
        for (const child of Object.values(value)) instructions(child, found);
      }
      return found;
    };
    const r = resources(true, true, true);
    const first = instructions(bodies.buildObjectFindBody(r));
    const second = instructions(bodies.buildObjectFindBody(r));
    expect(first.size).toBeGreaterThan(60);
    expect([...second].some((row) => first.has(row))).toBe(false);
  });
});

const cases = [
  {
    name: "numeric and string key coercion",
    body: `
    const o: any = {}; const a = -0; const b = -1.5;
    o[a] = 2; o[b] = 3; o[true as any] = 4; o[null as any] = 5;
    return o["0"] * 1000 + o["-1.5"] * 100 + o["true"] * 10 + o["null"];
  `,
  },
  {
    name: "distinct Symbol identities and a same-description string",
    body: `
    const a = Symbol("same"); const b = Symbol("same"); const o: any = {};
    o[a] = 3; o[b] = 7; o["same"] = 11; delete o[a];
    if (a in o) return -1; o[a] = 5;
    return o[a] * 1000 + o[b] * 100 + o["same"];
  `,
  },
  {
    name: "collision probing past tombstones and reinsertion",
    body: `
    const keys = ["a", "A", "!"]; const o: any = {};
    for (let i = 0; i < keys.length; i++) o[keys[i]] = i + 1;
    delete o[keys[0]]; if (keys[0] in o) return -1;
    const after = o[keys[1]]; o[keys[0]] = 7; o[keys[2]] = 9;
    return o[keys[0]] * 100 + o[keys[2]] * 10 + after;
  `,
  },
  {
    name: "well-known and fresh Symbols survive a deleted name, growth and reinsertion",
    body: `
    const tag = Symbol.toStringTag, other = Symbol("Symbol.toStringTag");
    const o: any = {};
    o.b = 1; o[tag] = 2; o[other] = 3;
    delete o.b;
    if (o[tag] !== 2 || o[other] !== 3) return -1;
    for (let i = 0; i < 64; i++) o["field" + i] = i;
    if (o[tag] !== 2 || o[other] !== 3) return -2;
    delete o[tag]; o.b = 4;
    if (tag in o) return -3;
    o[tag] = 5;
    const keys = Object.getOwnPropertySymbols(o);
    if (keys.length !== 2 || keys[0] !== other || keys[1] !== tag) return -4;
    return o[tag] * 100 + o[other] * 10 + o.b;
  `,
  },
  {
    name: "effectful object key preserves a returned Symbol",
    body: `
    const s = Symbol("key"); const state = { calls: 0 }; const o: any = {};
    const key: any = { toString() { state.calls++; return s; } };
    o[key] = 13; return state.calls * 100 + o[s];
  `,
  },
];
describe("programs whose keys need the coercion", () => {
  itAnswersAsNode([
    ...cases.map(({ name, body }) => [name, `export function test(): number { ${body} }`, { test: [] }] as const),
    [
      "a key found behind a deleted one with the same hash slot",
      `const key = (n: number): string => (n === 0 ? "a" : n === 1 ? "A" : "!");
       export function test(): number {
         const o: any = {}; o[key(0)] = 1; o[key(1)] = 2; o[key(2)] = 3;
         delete o[key(0)]; return (key(0) in o ? 100 : 0) + o[key(1)] * 10 + o[key(2)];
       }`,
      { test: [] },
    ],
  ]);
});

it("executes hash-cache write-back and its cached fast path on real reserved string resources", () => {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "keys",
    utf8Storage: false,
    literals: [{ value: "" }, { value: "ab" }],
  });
  const flatten = reserveNativeStringFlattenResources(tx, "flatten", strings),
    l = strings.layout;
  const hash = tx.reserveFunction("hash", "hash", { params: [{ kind: "externref" }], results: [{ kind: "i32" }] });
  const probe = tx.reserveFunction("probe", "probe", {
    params: [],
    results: [{ kind: "i32" }, { kind: "i32" }, { kind: "i32" }, { kind: "i32" }],
  });
  tx.freezeReservations();
  fillNativeStringLiteralResources(tx, strings);
  fillNativeStringFlattenResources(tx, flatten);
  const literal = requireNativeStringLiteral(tx, strings, "ab", "wtf16");
  if (literal.kind !== "global") throw Error("missing issued literal");
  const r: bodies.ObjectHashResources = {
    anyStrTypeIdx: l.anyStrTypeIdx,
    nativeStrTypeIdx: l.nativeStrTypeIdx,
    nativeStrRef: { kind: "ref", typeIdx: l.nativeStrTypeIdx },
    strDataTypeIdx: l.nativeStrDataTypeIdx,
    hashedStrTypeIdx: l.hashedStrTypeIdx,
    symbolTypeIdx: -1,
    symbolKeysEnabled: false,
    nativeFirst: true,
    strFlattenIdx: flatten.flatten.handle,
  };
  tx.fillFunction(hash, {
    locals: [
      { name: "str", type: r.nativeStrRef },
      { name: "data", type: { kind: "ref", typeIdx: r.strDataTypeIdx } },
      ...["len", "off", "i", "h"].map((name) => ({ name, type: { kind: "i32" as const } })),
      { name: "keyAny", type: { kind: "anyref" } },
      { name: "keyStr", type: { kind: "ref", typeIdx: r.anyStrTypeIdx } },
    ],
    body: bodies.buildObjectHashBody(r),
  });
  const load = (): Instr[] => [{ op: "local.get", index: 0 }, { op: "ref.as_non_null" }];
  tx.fillFunction(probe, {
    locals: [{ name: "key", type: { kind: "ref_null", typeIdx: l.hashedStrTypeIdx } }],
    body: [
      { op: "i32.const", value: 2 },
      { op: "i32.const", value: 0 },
      { op: "global.get", index: tx.physicalIndex(literal.global) },
      { op: "struct.get", typeIdx: l.nativeStrTypeIdx, fieldIdx: 2 },
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: 0 },
      { op: "ref.null", typeIdx: -18 },
      { op: "ref.null", typeIdx: -18 },
      { op: "ref.null", typeIdx: -18 },
      { op: "struct.new", typeIdx: l.hashedStrTypeIdx },
      { op: "local.set", index: 0 },
      ...load(),
      { op: "struct.get", typeIdx: l.hashedStrTypeIdx, fieldIdx: 3 },
      ...load(),
      { op: "extern.convert_any" },
      { op: "call", funcIdx: hash.handle },
      ...load(),
      { op: "struct.get", typeIdx: l.hashedStrTypeIdx, fieldIdx: 3 },
      ...load(),
      { op: "i32.const", value: -2147483525 },
      { op: "struct.set", typeIdx: l.hashedStrTypeIdx, fieldIdx: 3 },
      ...load(),
      { op: "extern.convert_any" },
      { op: "call", funcIdx: hash.handle },
    ],
  });
  tx.defineExport("probe-export", "probe", probe);
  tx.seal();
  const compiled = new WebAssembly.Module(Uint8Array.from(emitBinary(module)));
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  const instance = new WebAssembly.Instance(compiled);
  let expected = 0x811c9dc5 | 0;
  for (const unit of [97, 98]) expected = Math.imul(expected ^ unit, 0x01000193);
  expected &= 0x7fffffff;
  expect((instance.exports.probe as () => number[])()).toEqual([0, expected, expected | -0x80000000, 123]);
});
