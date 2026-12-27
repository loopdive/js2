// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const subject = `
function tag(obj) { return obj.tag; }
Object.defineProperty(Number.prototype, "tag", { get: function() { return 11; } });
Object.defineProperty(String.prototype, "tag", { get: function() { return 12; } });
Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 13; } });
if (tag(3) !== 11 || tag("a") !== 12 || tag(new String("a")) !== 12 || tag(true) !== 13) throw 81;
var Cell = function(n) { this.value = n; this.other = 2; this.mark = 3; };
var methods = Cell.prototype;
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
methods.prime = function() {
  return this.value === this.value && this.other === this.other &&
    this.mark === this.mark && this.put === this.put;
};
methods.put = function(value) { this.value = value; };
methods.assign = function(fn) { this.value = fn(this); };
methods.read = function() { return this.value; };
/** @param {number} mode
 *  @returns {number} */
function witness(mode) {
  var a = new Cell(1), calls = 0;
  if (!a.prime()) throw 77;
  a.put(3);
  a.put(4);
  if (a.read() !== 4) throw 78;
  if (mode === 0) { a.put(5); a.put(6); return +a.read(); }
  if (mode === 1) {
    Object.defineProperty(a, "value", { writable: false });
    try { a.put(7); } catch (e) { return e instanceof TypeError ? 100 + a.read() : -1; }
    return -2;
  }
  if (mode === 2) {
    Object.defineProperty(a, "value", { enumerable: false, configurable: false });
    a.put(8);
    return Object.keys(a).length * 100 + a.read();
  }
  if (mode === 3) {
    delete a.value;
    methods.value = 55;
    if (a.read() !== 55) throw 79;
    a.put(7);
    a.put(8);
    return methods.value * 100 + a.read();
  }
  if (mode === 4) {
    Object.defineProperty(a, "value", {
      configurable: true,
      get: function() { throw 80; },
      set: function(v) {
        if (this !== a) throw 82;
        calls++;
        Object.defineProperty(this, "value", { value: 19, writable: true, configurable: true });
        this.put(v + 1);
      }
    });
    a.put(8);
    return calls * 100 + a.read();
  }
  if (mode === 5) {
    delete a.value;
    Object.defineProperty(methods, "value", { configurable: true, set: function(v) {
      if (this !== a) throw 83;
      calls++;
      this.other = v;
    }});
    a.put(7);
    return calls * 100 + Object.keys(a).length * 10 + a.other;
  }
  if (mode === 6) {
    try {
      a.assign(function(owner) {
        calls++;
        Object.defineProperty(owner, "value", { value: 13, writable: false });
        return 17;
      });
    } catch (e) { return e instanceof TypeError ? calls * 100 + a.read() : -3; }
    return -4;
  }
  if (mode === 7) {
    Object.defineProperty(a, "value", { configurable: true, set: function(v) { calls++; throw v; } });
    try { a.put(9); } catch (e) { return e === 9 ? calls * 100 + 9 : -5; }
    return -6;
  }
  if (mode === 8) {
    for (var i = 0; i < 50; i++) a["added" + i] = i;
    a.put(15);
    delete a.value;
    a.value = 16;
    a.put(17);
    return +a.read();
  }
  if (mode === 10) {
    var count = 0;
    a.assign(function(owner) {
      count++;
      delete owner.value;
      Object.defineProperty(methods, "value", { configurable: true, set: function(v) {
        if (this !== a) throw 84;
        calls++;
        this.other = v;
      } });
      return 23;
    });
    return count * 1000 + calls * 100 + a.other;
  }
  if (mode === 11) {
    Object.freeze(a);
    try { a.put(33); } catch (e) { return e instanceof TypeError ? 200 + a.read() : -7; }
    return -8;
  }
  if (mode === 12) {
    Object.preventExtensions(a);
    a.put(24);
    return +a.read();
  }
  var b = new Cell(20);
  b.put(21);
  return a.read() * 100 + b.read();
}
`;

const rows = Array.from({ length: 13 }, (_, i) => "row" + i);
const entries = rows
  .map((name, i) => `/** @returns {number} */ export function ${name}() { return +witness(${i}); }`)
  .join("\n");
const driver =
  `import { ${rows.join(", ")} } from "./subject.mjs";\n` +
  rows.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");

function instrument(original: WasmModule, wrongKey = false) {
  const mod = structuredClone(original);
  const shared = mod.functions.find((fn) => fn.name === "__set_layout_own");
  if (!shared) throw Error("Missing shared own writer");
  const stored = counter(mod, "stored");
  const fallback = counter(mod, "fallback");
  for (const writer of mod.functions) {
    if (writer !== shared && !/^__set_layout_own_slot_\d+$/.test(writer.name)) continue;
    const fast = writer.body[0];
    const slow = writer.body.at(-1);
    if (fast?.op !== "block" || slow?.op !== "call") throw Error("Missing guarded own writer");
    const target = mod.functions[absoluteFuncIndex(mod, slow.funcIdx)]!;
    // A slot miss can still refill and store through the shared writer. Only
    // the shared writer's slow arm executes the ordinary Set.
    if (writer === shared) {
      expect(target.name).toMatch(/js\.object\.set$/);
      writer.body.splice(1, 0, ...fallback);
    } else {
      expect(target).toBe(shared);
    }
    const store = fast.body.findIndex((op) => op.op === "struct.set" && op.fieldIdx === PROP_ENTRY_FIELD.value);
    expect(store).toBeGreaterThan(0);
    fast.body.splice(store + 1, 0, ...stored);
    if (wrongKey) {
      const sig = indexPhysicalTypes(mod.types).entries[writer.typeIdx]!.definition;
      if (sig.kind !== "func" || sig.params[4]?.kind !== "ref_null") throw Error("Missing literal key parameter");
      writer.body.unshift({ op: "ref.null", typeIdx: sig.params[4].typeIdx }, { op: "local.set", index: 4 });
    }
  }
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

function run(binary: WebAssembly.Module, mode: number, expected: number) {
  const { exports } = new WebAssembly.Instance(binary);
  (exports.__module_init as () => void)();
  expect((exports["run" + mode] as () => number)(), "mode " + mode).toBe(expected);
  return {
    stored: (exports.stored as WebAssembly.Global)?.value,
    fallback: (exports.fallback as WebAssembly.Global)?.value,
  };
}

it("stores live own data and resumes ordinary Set once on mutation, reentry or key mismatch", async () => {
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileMultiAfterRpc({ "subject.mjs": subject + entries, "driver.ts": driver }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      optimize: false,
      sourceMap: false,
      allowJs: true,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = lastEmitted(emission);
    if (!mod) throw Error("No captured standalone module");
    const plain = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(plain)).toEqual([]);
    const measured = instrument(mod);
    const mismatch = instrument(mod, true);
    const expected = rows.map((_, mode) => runInNewContext('"use strict";\n' + subject + "\nwitness(" + mode + ")"));
    expect(expected).toEqual([6, 104, 208, 5508, 109, 127, 113, 109, 17, 421, 1123, 204, 24]);
    const counts = expected.map((value, mode) => {
      run(plain, mode, value);
      return run(measured, mode, value);
    });
    const control = counts[0]!;
    expect(control).toEqual({ stored: 4, fallback: 0 });
    for (const mode of [1, 3, 4, 5, 6, 7, 10, 11, 12]) {
      expect(counts[mode]!.fallback - control.fallback, "additional Set calls in mode " + mode).toBe(1);
    }
    const refused = run(mismatch, 0, expected[0]);
    expect(refused).toEqual({ stored: 0, fallback: control.fallback + control.stored });
  } finally {
    emission.mockRestore();
  }
}, 120_000);
