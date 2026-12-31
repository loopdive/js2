// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren } from "../src/wasm/model/instruction-walk.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// A site sets an ordinary object's property itself and leaves a closure and every primitive to the
// program's shared write (#9768). A closure cannot fall through to the last primitive arm there.
const source = `
  "use strict";
  function mark(target) { target.extra = 17; }
  function make() {}
  function readOnly(target) {
    Object.defineProperty(target, "extra", { value: 2, configurable: true, writable: false });
    try { mark(target); } catch (e) {
      if (e.name === "TypeError" && target.extra === 2) return e.message;
    }
    return "";
  }
  function rejected(target) {
    try { mark(target); } catch (e) { return +(e.name === "TypeError"); }
    return 0;
  }
  var score = 0, plain = {}, events = 0;
  mark(make); if (make.extra === 17) score++;
  mark(plain); if (plain.extra === 17) score++;
  var functionMessage = readOnly(make), objectMessage = readOnly(plain);
  if (functionMessage) score++;
  if (objectMessage) score++;
  score += rejected(null);
  score += rejected(undefined);
  score += rejected("xx");
  score += rejected(1);
  score += rejected(false);

  var alias = make;
  Object.defineProperty(make, "extra", {
    set: function(n) { if (this === alias && n === 17) events++; }, configurable: true
  });
  mark(alias); if (events === 1) score++;
  var item = {};
  Object.defineProperty(item, "extra", { set: function() { events++; throw 31; } });
  try { mark(item); } catch (e) { if (e === 31 && events === 2) score++; }

  function store(target, value) { target[0] = value; }
  var calls = 0, bytes = new Uint8Array(1);
  var rhs = { valueOf: function() { calls++; return 263; } };
  store(plain, rhs); store(make, rhs);
  if (calls === 0 && plain[0] === rhs && make[0] === rhs) score++;
  store(bytes, rhs);
  if (calls === 1 && bytes[0] === 7) score++;
  try { store(bytes, { valueOf: function() { calls++; throw 37; } }); }
  catch (e) { if (e === 37 && calls === 2 && bytes[0] === 7) score++; }

  function writeArguments(target) { target.arguments = 23; }
  var fallback = 0;
  writeArguments(plain);
  if (plain.arguments === 23) fallback++;
  try { writeArguments(make); } catch (e) { if (e.name === "TypeError") fallback++; }
`;

// One counter per call site. Counting inside the realm helper would include unrelated
// writes and could not distinguish a single shared site from two disjoint arms.
function instrument(mod: WasmModule, owner: string) {
  const fn = mod.functions.find((f) => f.name === owner);
  if (!fn) throw new Error("Missing " + owner);
  const counters: Record<string, string[]> = {};
  const seen = new WeakSet<Instr[]>();
  function visit(body: Instr[]) {
    if (seen.has(body)) return;
    seen.add(body);
    for (let i = body.length - 1; i >= 0; i--) {
      const op = body[i]!;
      walkChildren(op, visit);
      if (op.op !== "call") continue;
      const name = mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name.split(":").at(-1)!;
      if (!["js.object.set", "js.object.is-ordinary-carrier", "__typeof_function", "js.object.has-own"].includes(name))
        continue;
      const index = mod.globals.length;
      const id = "probe" + index;
      (counters[name] ??= []).push(id);
      mod.globals.push({ name: id, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
      mod.exports.push({ name: id, desc: { kind: "global", index } });
      body.splice(
        i,
        0,
        { op: "global.get", index },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "global.set", index },
      );
    }
  }
  visit(fn.body);
  return (exports: WebAssembly.Exports) =>
    Object.fromEntries(
      Object.entries(counters).map(([name, ids]) => [name, ids.map((id) => (exports[id] as WebAssembly.Global).value)]),
    );
}

function run(binary: Uint8Array) {
  const wasm = new WebAssembly.Module(Uint8Array.from(binary));
  expect(WebAssembly.Module.imports(wasm)).toEqual([]);
  const { exports } = new WebAssembly.Instance(wasm);
  (exports.__module_init as () => void)();
  expect((exports.score as () => number)()).toBe(14);
  expect((exports.fallback as () => number)()).toBe(2);
  // Prepared diagnostics intentionally identify the carrier category. Node's
  // descriptions of the particular receiver vary across versions.
  expect((exports.functionError as () => number)(), "read-only function").toBe(1);
  expect((exports.objectError as () => number)(), "read-only object").toBe(1);
  return exports;
}

it("sets an ordinary object in place, leaves other receivers to the shared write and keeps the arguments check", async () => {
  expect(runInNewContext(source + "\n[score, fallback]")).toEqual([14, 2]);
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileMultiAfterRpc(
      {
        "writes.mjs":
          source +
          `
          export function total() { return score; }
          export function special() { return fallback; }
          export function onFunction() { return +(functionMessage === "Cannot assign to read only property 'extra' of function"); }
          export function onObject() { return +(objectMessage === "Cannot assign to read only property 'extra' of object"); }
        `,
        "driver.ts": `
          import { total, special, onFunction, onObject } from "./writes.mjs";
          export function score(): number { return +total(); }
          export function fallback(): number { return +special(); }
          export function functionError(): number { return +onFunction(); }
          export function objectError(): number { return +onObject(); }
        `,
      },
      "driver.ts",
      {
        backend: "wasmgc",
        target: "standalone",
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        allowJs: true,
        skipSemanticDiagnostics: true,
        sourceMap: false,
        optimize: false,
        emitWat: false,
        deferTopLevelInit: true,
      },
    );
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    run(result.binary);
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing prepared Wasm emission");
    const mod = structuredClone(captured);
    const writes = instrument(mod, "mark");
    const special = instrument(mod, "writeArguments");
    const exports = run(binaryEmitter.emitBinary(mod));
    expect(special(exports)).toEqual({
      // `caller`, then (#9735) `prototype`.
      "js.object.has-own": [1, 1],
      "js.object.is-ordinary-carrier": [2],
      "js.object.set": [1, 1],
    });
    // The three ordinary receivers reach the Set, the other eight none.
    expect(writes(exports)).toEqual({
      "js.object.is-ordinary-carrier": [11],
      "js.object.set": [3],
    });
  } finally {
    emission.mockRestore();
  }
}, 180_000);
