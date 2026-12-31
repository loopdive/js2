// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

// Each row runs in a fresh realm. Keep the read polymorphic, then switch the
// live descriptor between calls at the same site. The trace records receiver
// identity, argument evaluation and the selected method, in that order.
const source = `
"use strict";
function tag(v) { return v.tag; }
Object.defineProperty(Number.prototype, "tag", { get: function() { return 1; } });
Object.defineProperty(String.prototype, "tag", { get: function() { return 2; } });
Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 3; } });
if (tag(1) !== 1 || tag("x") !== 2 || tag(true) !== 3 || tag(new String("x")) !== 2) throw 71;
var s = "ab", trace = 0, change = false;
function event(n) { trace = 10 * trace + n; }
function alt(i) { event(this === s ? 3 : 9); return 60 + i; }
function arg() { event(2); if (change) String.prototype.charCodeAt = alt; return 1; }
function read(v) { return v.charCodeAt; }
function use(v) { return v.charCodeAt(arg()); }
function witness(n) {
  var p = String.prototype, saved = p.charCodeAt;
  if (n === 0) {
    change = true;
    return +(use(s) === 98 && read(s) === alt && trace === 2);
  }
  if (n === 1) {
    Object.defineProperty(p, "charCodeAt", { configurable: true, get: function() {
      event(this === s ? 1 : 9);
      Object.defineProperty(p, "charCodeAt", { value: alt, configurable: true, writable: true });
      return saved;
    }});
    return +(use(s) === 98 && use(s) === 61 && trace === 1223);
  }
  if (n === 2) {
    Object.defineProperty(p, "charCodeAt", { get: function() { event(this === s ? 1 : 9); throw 73; } });
    try { use(s); } catch (e) { return +(e === 73 && trace === 1); }
    return 0;
  }
  Object.prototype.charCodeAt = alt;
  delete p.charCodeAt;
  var inherited = use(s);
  p.charCodeAt = saved;
  return +(inherited === 61 && trace === 23 && read(s) === saved);
}
`;
const cases = ["capture before argument", "getter replaces itself", "throw before argument", "delete and shadow"];

async function compileReads() {
  const names = cases.map((_, i) => "row" + i);
  const rows = names.map((name, i) => `export function ${name}() { return +witness(${i}); }`);
  const driver =
    `import { ${names.join(", ")} } from "./input.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileMultiAfterRpc(
      { "input.mjs": source + rows.join("\n"), "driver.ts": driver },
      "driver.ts",
      {
        backend: "wasmgc",
        target: "standalone",
        deferTopLevelInit: true,
        optimize: false,
        allowJs: true,
        sourceMap: false,
        skipSemanticDiagnostics: true,
        wholeProgram: { kind: "prepared-program-required", version: 1 },
      },
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = lastEmitted(spy);
    if (!mod) throw new Error("Missing Wasm emission");
    return { binary: new WebAssembly.Module(result.binary as BufferSource), mod };
  } finally {
    spy.mockRestore();
  }
}

// Observe the shared reader even when its callers are inlined. The general
// continuation can probe the prototype again after a miss.
function observed(captured: WasmModule) {
  const mod = structuredClone(captured);
  const hits = counter(mod, "hits");
  const reader = mod.functions.find((fn) => fn.name === "__read_string_method");
  const guard = reader?.body[0];
  const fallback = reader?.body.at(-1);
  const live = mod.functions.findIndex((fn) => fn.name?.endsWith("js.object.try-read-string-prototype-data"));
  if (
    !reader ||
    guard?.op !== "block" ||
    guard.body.at(-1)?.op !== "return" ||
    fallback?.op !== "call" ||
    absoluteFuncIndex(mod, fallback.funcIdx) !== live
  )
    throw new Error("Missing live string data probe");
  const [base, primitive] = guard.body;
  if (base?.op !== "local.get" || base.index !== 0 || primitive?.op !== "ref.test")
    throw new Error("Missing receiver test");
  // Both exits leave the result on the stack and no longer use the key
  // parameter. Exclude the setup read on String.prototype itself.
  const count: Instr[] = [
    { op: "local.tee", index: 1 },
    base,
    primitive,
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 1 },
        { op: "ref.is_null" },
        { op: "if", blockType: { kind: "empty" }, then: counter(mod, "misses"), else: hits },
      ],
    },
  ];
  guard.body.splice(-1, 0, ...count);
  reader.body.push(...count);
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("reads live prototype data and continues once with the primitive receiver on a miss", async () => {
  const { binary, mod } = await compileReads();
  expect(WebAssembly.Module.imports(binary)).toEqual([]);
  const instrumented = observed(mod);
  for (const [i, name] of cases.entries()) {
    expect(runInNewContext(source + "\nwitness(" + i + ");"), name).toBe(1);
    for (const module of [binary, instrumented]) {
      const { exports } = new WebAssembly.Instance(module);
      (exports.__module_init as () => void)();
      const hits = exports.hits as WebAssembly.Global,
        misses = exports.misses as WebAssembly.Global;
      if (module === instrumented) hits.value = misses.value = 0;
      expect((exports["run" + i] as () => number)(), name).toBe(1);
      if (module === instrumented) {
        expect([hits.value, misses.value], name).toEqual(
          [
            [2, 0],
            [1, 1],
            [0, 1],
            [1, 1],
          ][i],
        );
      }
    }
  }
}, 120_000);
