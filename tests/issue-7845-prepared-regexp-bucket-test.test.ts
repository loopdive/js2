// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import * as emitter from "../src/emit/binary.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { i32Const as n, localGet as get, ifEmpty } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { NAME_HASH } from "../src/shared/contracts/ordinary-record-layout.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { expect, it, vi } from "vitest";
import { REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER } from "../src/runtime/contracts/regexp-bytecode.js";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const indexed = (size: number) => "^(?:" + Array.from({ length: size }, (_, i) => "w" + i + "z").join("|") + ")$";
// (#10082) A text that is no argument of its own is compiled by the constructor when it runs.
const pattern = (source: string, flags = "") =>
  "new RegExp((0, " + JSON.stringify(source) + ")," + JSON.stringify(flags) + ")";
const boundaryPattern = pattern(
  "^(?:" + "a".repeat(255) + "|" + "b".repeat(256) + "|" + "c".repeat(258) + "|d|e|f|g|h)$",
);
const cases = {
  packedLimit: "return +" + boundaryPattern + '.test("' + "a".repeat(255) + '");',
  unpackedLimit: "return +" + boundaryPattern + '.test("' + "b".repeat(256) + '");',
  longAlias: "return +" + boundaryPattern + '.test("cc");',
  below: "return +" + pattern(indexed(7)) + '.test("w0z");',
  minimum: "return +" + pattern(indexed(8)) + '.test("w0z");',
  maximum: "return +" + pattern(indexed(128)) + '.test("w0z");',
  above: "return +" + pattern(indexed(129)) + '.test("w0z");',
  emptyAndDuplicate: "return +" + pattern("^(?:|a|a|b|c|d|e|)$") + '.test("");',
  laterCollision: "return +" + pattern(indexed(8)) + '.test("w7z");',
  lastOrdinal: "return +" + pattern(indexed(128)) + '.test("w127z");',
  oneUnit: "return +" + pattern("^(?:a|bb|cc|dd|ee|ff|gg|hh)$") + '.test("_a_".slice(1, 2));',
  twoUnits: "return +" + pattern("^(?:a|bb|cc|dd|ee|ff|gg|hh)$") + '.test("_hh_".slice(1, 3));',
  // The low bytes still spell w7z. Every UTF-16 unit must match in full.
  highFirst: "return +" + pattern(indexed(8)) + '.test("_ŷ7z_".slice(1, 4));',
  highLast: "return +" + pattern(indexed(8)) + '.test("_w7ź_".slice(1, 4));',
  highMiddle: "return +" + pattern(indexed(8)) + '.test("_wķz_".slice(1, 4));',
  // Same packed bucket and length, mismatching at opposite ends of a UTF-16 view.
  initialCollision: "return +" + pattern(indexed(8)) + '.test("_;0z_".slice(1, 4));',
  finalCollision: "return +" + pattern(indexed(8)) + '.test("_w0C_".slice(1, 4));',
  offsetHit: "return +" + pattern(indexed(8)) + '.test("_w7z_".slice(1, 4));',
  absentCollision: "return +" + pattern(indexed(8)) + '.test("w9z");',
  nonAscii: "return +" + pattern("^(?:a|é)$") + '.test("é");',
  longerSubject: "return +" + pattern(indexed(8)) + '.test("w0z💡");',
  flags: "return +" + pattern(indexed(8), "i") + '.test("W0Z");',
  exec: "var m = " + pattern(indexed(8)) + '.exec("w0z"); return (m[0] === "w0z" ? 100 : 0) + +m.index + +m.length;',
  exact: "return " + pattern("(a)".repeat(15)) + '.exec("aaaaaaaaaaaaaaa").length;',
  larger: "return " + pattern("(a)".repeat(16)) + '.exec("aaaaaaaaaaaaaaaa").length;',
  group: "var m = " + pattern("^(?:(w)|z)$") + '.exec("w"); return (m[1] === "w" ? 100 : 0) + +m.index + +m.length;',
  split: 'var result = "w0z".split(' + pattern(indexed(8)) + "); return +result.length;",
  replace: 'return +("w0z".replace(' + pattern(indexed(8)) + ', "x") === "x");',
  coerces:
    "var r = " +
    pattern(indexed(8)) +
    `;
    var calls = 0;
    Object.defineProperty(r, "lastIndex", { value: { valueOf: function () { calls++; return 99; } } });
    var matched = r.test("w0z");
    return calls * 10 + +matched;`,
  coercionThrows:
    "var r = " +
    pattern(indexed(8)) +
    `;
    Object.defineProperty(r, "lastIndex", { value: { valueOf: function () { throw 37; } } });
    try { r.test("w0z"); return 0; } catch (e) { return +e; }`,
  custom:
    "var r = " +
    pattern(indexed(8)) +
    `;
    var calls = 0;
    Object.defineProperty(r, "lastIndex", { value: { valueOf: function () { calls += 100; return 0; } } });
    r.exec = function (subject) { calls += subject === "w0z" ? 1 : 10; return null; };
    var matched = r.test("w0z");
    return calls * 10 + +matched;`,
};

// Instrument a copy of the exact emitted module. A Binaryen round-trip can reorder
// the recursive type group and put a subtype before its supertype.
function observeSearch(original: WasmModule): Uint8Array {
  const mod = structuredClone(original);
  const search = mod.functions.find((fn) => fn.name === "__regex_search");
  const indexed = mod.functions.find((fn) => fn.name === "__regexp_indexed_test");
  const empty = mod.globals.findIndex((g) => g.name === "__re_caps_dummy");
  const scratch = mod.globals.findIndex((g) => g.name === "__re_capture_scratch");
  if (!search || !indexed || empty < 0 || scratch < 0) throw Error("Missing indexed RegExp resources");
  const types = indexPhysicalTypes(mod.types).entries;
  const matcher = types[indexed.typeIdx]!.definition;
  const signature = types[search.typeIdx]!.definition;
  if (matcher.kind !== "func" || signature.kind !== "func") throw Error("Missing RegExp signatures");
  expect(matcher.params).toHaveLength(4);
  const program = signature.params[0];
  expect(matcher.params[0]).toEqual(program);
  if (program?.kind !== "ref" && program?.kind !== "ref_null") throw Error("Missing RegExp program array");
  // A direct Boolean test may bypass search entirely. Its fallback must still
  // select the shared array instead of allocating fresh captures.
  const match = mod.functions.find((fn) => fn.name === "__realm_regexp_match");
  const selection = match?.body.find(
    (op, i, body) =>
      op.op === "if" &&
      op.then[0]?.op === "global.get" &&
      op.then[0].index === empty &&
      body[i + 1]?.op === "local.set",
  );
  expect(selection).toMatchObject({
    blockType: { kind: "val", type: signature.params[8] },
    else: [
      { op: "local.get" },
      n(32),
      { op: "i32.le_u" },
      {
        op: "if",
        then: [{ op: "global.get", index: scratch }],
        else: [{ op: "local.get" }, { op: "array.new_default", typeIdx: program.typeIdx }],
      },
    ],
  });
  const typeIdx = program.typeIdx;
  const word = (slot: number): Instr[] => [get(0), n(slot), { op: "array.get", typeIdx }];
  const recordEnd = (): Instr[] => [
    n(3),
    ...word(1),
    { op: "i32.add" },
    ...word(2),
    n(3),
    { op: "i32.mul" },
    { op: "i32.add" },
  ];
  const gauge = (name: string, initial = -1) => {
    const index = mod.globals.length;
    mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [n(initial)] });
    mod.exports.push({ name, desc: { kind: "global", index } });
    return index;
  };
  const captures = gauge("captureCount");
  const reused = gauge("reusedEmptyCaptures");
  const shared = gauge("sharedBounds");
  const trailer = gauge("trailer");
  const clear = gauge("clearBuckets", 0);
  search.body.unshift(
    get(8),
    { op: "array.len" },
    { op: "global.set", index: captures },
    get(8),
    { op: "global.get", index: empty },
    { op: "ref.eq" },
    { op: "global.set", index: reused },
    get(8),
    { op: "global.get", index: scratch },
    { op: "ref.eq" },
    { op: "global.set", index: shared },
  );
  indexed.body.unshift(
    ...counter(mod, "indexedVisits"),
    n(-1),
    { op: "global.set", index: trailer },
    get(0),
    { op: "array.len" },
    n(3),
    { op: "i32.ge_u" },
    ifEmpty([
      ...word(0),
      n(REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER),
      { op: "i32.eq" },
      ifEmpty([
        get(0),
        { op: "array.len" },
        ...recordEnd(),
        { op: "i32.sub" },
        { op: "global.set", index: trailer },
        // Clearing only the bucket heads leaves the FNV records intact.
        { op: "global.get", index: trailer },
        n(0),
        { op: "i32.gt_s" },
        { op: "global.get", index: clear },
        { op: "i32.and" },
        ifEmpty([get(0), ...recordEnd(), n(0), n(64), { op: "array.fill", typeIdx }]),
      ]),
    ]),
  );
  return emitter.emitBinary(mod);
}

it("reserves empty captures for indexed Boolean tests and shares bounded scratch for ordinary searches", async ({
  onTestFinished,
}) => {
  const emission = vi.spyOn(emitter, "emitBinary");
  onTestFinished(() => {
    emission.mockRestore();
  });
  const names = Object.keys(cases) as (keyof typeof cases)[];
  const subject = names
    .map((name) => "/** @returns {number} */ export function " + name + "() {" + cases[name] + "}")
    .join("\n");
  const driver =
    "import {" +
    names.join(",") +
    '} from "./subject.mjs";' +
    names.map((name) => "export function run_" + name + "(): number { return +" + name + "(); }").join("\n");
  const result = await compileMulti({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  const instantiate = (bytes: Uint8Array) => {
    const wasm = new WebAssembly.Module(bytes as BufferSource);
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as (() => void) | undefined)?.();
    return exports;
  };
  const ordinary = instantiate(result.binary);
  const captured = lastEmitted(emission);
  if (!captured) throw Error("Missing Prepared module");
  const exports = instantiate(observeSearch(captured));
  const run = (name: keyof typeof cases, instrumented = true) => {
    const target = instrumented ? exports : ordinary;
    try {
      return (target["run_" + name] as () => number)();
    } catch (cause) {
      throw new Error((instrumented ? "Instrumented" : "Original") + " Prepared case " + name, { cause });
    }
  };
  const global = (name: string) => exports[name] as WebAssembly.Global;
  const observation = (name: string) => global(name).value;

  for (const name of names) {
    global("captureCount").value = -1;
    global("sharedBounds").value = -1;
    global("reusedEmptyCaptures").value = -1;
    global("indexedVisits").value = 0;
    const expected = Number(new Function(cases[name])());
    expect(run(name, false), name).toBe(expected);
    expect(run(name), name).toBe(expected);
    if (name === "custom" || name === "coercionThrows") {
      expect(observation("captureCount"), name).toBe(-1);
      expect(observation("indexedVisits"), name).toBe(0);
      continue;
    }
    const fallback = ["nonAscii", "flags", "group", "exact", "larger"].includes(name);
    const usesCaptures = fallback || name === "exec" || name === "split" || name === "replace";
    expect(observation("indexedVisits"), name).toBe(fallback ? 0 : 1);
    if (!usesCaptures && observation("captureCount") === -1) {
      expect(observation("reusedEmptyCaptures"), name).toBe(-1);
      continue;
    }
    expect(observation("reusedEmptyCaptures"), name).toBe(Number(!usesCaptures));
    const shares = usesCaptures && name !== "split" && name !== "larger";
    expect(observation("sharedBounds"), name).toBe(Number(shares));
    if (name === "split") expect(observation("captureCount"), name).toBeGreaterThanOrEqual(2);
    else expect(observation("captureCount"), name).toBe(shares ? 32 : name === "larger" ? 34 : 0);
  }
  for (const [name, trailer] of [
    ["below", 0],
    ["minimum", 72],
    ["maximum", 192],
    ["above", 0],
  ] as const) {
    expect(run(name)).toBe(1);
    expect(observation("trailer"), name).toBe(trailer);
    const clear = global("clearBuckets");
    clear.value = 1;
    expect(run(name), name).toBe(trailer ? 0 : 1);
    clear.value = 0;
  }
}, 180_000);

it("rejects an oversized exec-only input before hashing and matches long alternatives exactly", async ({
  onTestFinished,
}) => {
  const emission = vi.spyOn(emitter, "emitBinary");
  onTestFinished(() => {
    emission.mockRestore();
  });
  const long = "b".repeat(256);
  const driver = `
    export function run(hit: number): number {
      const match = ${boundaryPattern}.exec(hit ? "${long}" : "${long.repeat(4)}");
      return match === null ? -1 : match[0].length + match.index;
    }`;
  const result = await compileMulti({ "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    allowJs: true,
    optimize: false,
    sourceMap: false,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  const captured = lastEmitted(emission);
  if (!captured) throw Error("Missing Prepared module");
  const mod = structuredClone(captured);
  expect(mod.functions.some((fn) => fn.name === "__regexp_indexed_test")).toBe(false);
  const search = mod.functions.find((fn) => fn.name === "__regex_search");
  if (!search) throw Error("Missing RegExp search");
  const increment = counter(mod, "hashedUnits");
  walkInstructionDag(search.body, (op) => {
    if (op.op !== "loop") return;
    const multiply = op.body.findIndex((item) => item.op === "i32.const" && item.value === NAME_HASH.prime);
    if (multiply >= 0) op.body.splice(multiply, 0, ...increment);
  });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  (exports.__module_init as (() => void) | undefined)?.();
  const run = exports.run as (hit: number) => number;
  const hashed = exports.hashedUnits as WebAssembly.Global;
  expect(run(0)).toBe(-1);
  expect(hashed.value).toBe(0);
  expect(run(1)).toBe(long.length);
  expect(hashed.value).toBe(long.length);
}, 180_000);
