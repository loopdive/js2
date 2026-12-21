// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import binaryen from "binaryen";
import { expect, it } from "vitest";
import { REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER } from "../src/runtime/contracts/regexp-bytecode.js";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { readBinaryAllFeatures } from "./helpers/binaryen-read.js";

const indexed = (size: number) => "^(?:" + Array.from({ length: size }, (_, i) => "w" + i + "z").join("|") + ")$";
const pattern = (source: string, flags = "") =>
  "new RegExp(" + JSON.stringify(source) + "," + JSON.stringify(flags) + ")";
const cases = {
  below: "return +" + pattern(indexed(7)) + '.test("w0z");',
  minimum: "return +" + pattern(indexed(8)) + '.test("w0z");',
  maximum: "return +" + pattern(indexed(128)) + '.test("w0z");',
  above: "return +" + pattern(indexed(129)) + '.test("w0z");',
  emptyAndDuplicate: "return +" + pattern("^(?:|a|a|b|c|d|e|)$") + '.test("");',
  laterCollision: "return +" + pattern(indexed(8)) + '.test("w7z");',
  absentCollision: "return +" + pattern(indexed(8)) + '.test("w9z");',
  nonAscii: "return +" + pattern("^(?:a|é)$") + '.test("é");',
  longerSubject: "return +" + pattern(indexed(8)) + '.test("w0z💡");',
  flags: "return +" + pattern(indexed(8), "i") + '.test("W0Z");',
  exec: "var m = " + pattern(indexed(8)) + '.exec("w0z"); return (m[0] === "w0z" ? 100 : 0) + +m.index + +m.length;',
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

function emptyCaptureGlobal(wasm: binaryen.Module, capturesType: binaryen.Type): string {
  const match = binaryen.getFunctionInfo(wasm.getFunction("__realm_regexp_match"));
  const body = binaryen.getExpressionInfo(match.body) as binaryen.BlockInfo;
  for (const expression of body.children) {
    const local = binaryen.getExpressionInfo(expression) as binaryen.LocalSetInfo;
    if (local.id !== binaryen.LocalSetId) continue;
    const branch = binaryen.getExpressionInfo(local.value) as binaryen.IfInfo;
    if (branch.id !== binaryen.IfId || branch.type !== capturesType) continue;
    const load = binaryen.getExpressionInfo(branch.ifTrue) as binaryen.GlobalGetInfo;
    if (load.id === binaryen.GlobalGetId) return load.name;
  }
  throw new Error("Missing indexed Boolean capture selection");
}

function observeSearch(binary: Uint8Array): Uint8Array {
  const wasm = readBinaryAllFeatures(binary);
  try {
    const search = wasm.getFunction("__regex_search");
    const { params, body } = binaryen.getFunctionInfo(search);
    const [programType, , , , , , , , capturesType] = binaryen.expandType(params);
    // Binaryen 132 exposes Function on the package, although its declarations place it on Module.
    const functionApi = (binaryen as typeof binaryen & Pick<binaryen.Module, "Function">).Function;
    const i32 = (n: number) => wasm.i32.const(n);
    const program = () => wasm.local.get(0, programType!);
    const captures = () => wasm.local.get(8, capturesType!);
    const emptyCaptures = emptyCaptureGlobal(wasm, capturesType!);
    const word = (slot: number) => wasm.array.get(program(), i32(slot), binaryen.i32, false);
    const recordEnd = () => wasm.i32.add(wasm.i32.add(i32(3), word(1)), wasm.i32.mul(word(2), i32(3)));
    const globals = ["trailer", "captureCount", "reusedEmptyCaptures", "clearBuckets", "indexedVisits"];
    for (const name of globals) {
      wasm.addGlobal(name, binaryen.i32, true, i32(name === "clearBuckets" ? 0 : -1));
      wasm.addGlobalExport(name, name);
    }
    // The Boolean matcher is shared by search (with captures) and a direct
    // test (without a capture parameter). Observe search's actual captures
    // separately so an allocated array can never pass as a direct test.
    const indexed = wasm.getFunction("__regexp_indexed_test");
    const matcher = binaryen.getFunctionInfo(indexed);
    expect(binaryen.expandType(matcher.params)).toHaveLength(4);
    expect(binaryen.expandType(matcher.params)[0]).toBe(programType);
    const indexedTrailer = wasm.if(
      wasm.i32.ge_u(wasm.array.len(program()), i32(3)),
      wasm.if(
        wasm.i32.eq(word(0), i32(REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER)),
        wasm.i32.sub(wasm.array.len(program()), recordEnd()),
        i32(-1),
      ),
      i32(-1),
    );
    functionApi.setBody(
      search,
      wasm.block(
        null,
        [
          wasm.global.set("captureCount", wasm.array.len(captures())),
          wasm.global.set(
            "reusedEmptyCaptures",
            wasm.ref.eq(captures(), wasm.global.get(emptyCaptures, capturesType!)),
          ),
          body,
        ],
        binaryen.i32,
      ),
    );
    functionApi.setBody(
      indexed,
      wasm.block(
        null,
        [
          wasm.global.set("indexedVisits", wasm.i32.add(wasm.global.get("indexedVisits", binaryen.i32), i32(1))),
          wasm.global.set("trailer", indexedTrailer),
          // Removing the actual heads must make an indexed hit miss while leaving the FNV records intact.
          wasm.if(
            wasm.i32.and(
              wasm.i32.gt_s(wasm.global.get("trailer", binaryen.i32), i32(0)),
              wasm.global.get("clearBuckets", binaryen.i32),
            ),
            wasm.array.fill(program(), recordEnd(), i32(0), i32(64)),
          ),
          matcher.body,
        ],
        binaryen.i32,
      ),
    );
    return wasm.emitBinary();
  } finally {
    wasm.dispose();
  }
}

it("uses the bounded buckets and reuses captures only for the built-in indexed Boolean test", async () => {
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
  const exports = instantiate(observeSearch(result.binary));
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
    const fallback = name === "nonAscii" || name === "flags" || name === "group";
    const usesCaptures = fallback || name === "exec" || name === "split" || name === "replace";
    expect(observation("indexedVisits"), name).toBe(fallback ? 0 : 1);
    if (!usesCaptures && observation("captureCount") === -1) {
      expect(observation("reusedEmptyCaptures"), name).toBe(-1);
      continue;
    }
    expect(observation("reusedEmptyCaptures"), name).toBe(Number(!usesCaptures));
    if (usesCaptures) expect(observation("captureCount"), name).toBeGreaterThanOrEqual(2);
    else expect(observation("captureCount"), name).toBe(0);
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
