// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const mutations = [
  "compact numeric data",
  "index getter replaces its element before two inherited field reads",
  "valueOf changes the field through an alias",
  "first read deletes itself and exposes a prototype getter",
  "second getter throws",
  "hole inherits an index",
  "null element throws",
  "undefined element throws",
  "null field short circuits",
  "boxed number",
];

const records = `
function Item(n) { this.label = "item"; this.f = n; this.done = false; }
function make(n) { return new Item(n); }
function read(o) { return o.f; }
// Use a mixed receiver profile and a grouped initializer to enable compact layouts.
Number.prototype.f = 1; String.prototype.f = 2; Boolean.prototype.f = 3;
if (read(1) !== 1 || read("a") !== 2 || read(true) !== 3) throw 68;
function initialize(o) { o.a = 1; o.b = 2; o.c = 3; }
var probe = make(7);
initialize(probe);
if (read(probe) !== 7 || read(new String("probe")) !== 2) throw 70;
function pick(a) {
  for (var i = a.length - 1; i >= 0; i--) {
    var e = a[i];
    if ((e.f & 1) && !(e.f & 2)) return e;
  }
  return null;
}
function witness(row) {
  var first = make(1), last = make(3), alias = last, trace = 0;
  /** @type {any} */ var a = [first, last];
  if (pick(a) !== first) throw 71;
  if (row === 1) {
    delete last.f;
    Object.defineProperty(Item.prototype, "f", { get: function() {
      if (this !== last) throw 72;
      trace = trace * 10 + 2;
      return 1;
    }});
    Object.defineProperty(a, "1", { configurable: true, get: function() {
      if (this !== a) throw 73;
      trace = trace * 10 + 1;
      Object.defineProperty(a, "1", { value: first });
      return last;
    }});
  }
  if (row === 2) last.f = { valueOf: function() { trace++; alias.f = 2; return 1; } };
  if (row === 3) {
    Object.defineProperty(Item.prototype, "f", { get: function() {
      if (this !== last) throw 74;
      trace = trace * 10 + 2;
      return 2;
    }});
    Object.defineProperty(last, "f", { configurable: true, get: function() {
      trace = trace * 10 + 1;
      delete alias.f;
      return 1;
    }});
  }
  if (row === 4) Object.defineProperty(last, "f", { get: function() {
    if (++trace === 2) throw 42;
    return 1;
  }});
  if (row === 5) {
    delete a[1];
    last.f = 1;
    Object.defineProperty(Array.prototype, "1", { configurable: true, get: function() {
      if (this !== a) throw 75;
      trace++;
      return last;
    }});
  }
  if (row === 6) a[1] = null;
  if (row === 7) a[1] = undefined;
  if (row === 8) last.f = null;
  if (row === 9) last.f = new Number(1);
  try {
    var selected = pick(a);
    return trace * 10 + (selected === first ? 1 : selected === last ? 2 : 3);
  } catch (e) {
    if (e === 42) return trace * 10 + 4;
    if (e instanceof TypeError) return 5;
    throw e;
  }
}
`;

// Every key exists. An out-of-range key must miss even when the ordinary
// property has its own data descriptor. Distinct values expose truncation.
const indices = [
  ["0", true],
  ["-0", true],
  ["1", true],
  ["0.5", false],
  ["-1", false],
  ["NaN", false],
  ["4294967294", true],
  ["4294967295", false],
] as const;

const numbers = `
function pick(a, start, count) {
  var result = 0;
  for (var i = +start; count > 0; i--) {
    var item = a[i];
    result = item.f & 63;
    count--;
  }
  return result;
}
function entry(n) { var obj = Object.create(null); obj.f = n; return obj; }
function witness(start) {
  /** @type {any} */ var a = [entry(65), entry(66.5)];
  a["0.5"] = entry(67);
  a["-1"] = entry(68);
  a["NaN"] = entry(69);
  a["4294967294"] = entry(70);
  a["4294967295"] = entry(71);
  return pick(a, start, 1);
}
`;

function instrument(captured: WasmModule, compact: boolean) {
  const mod = structuredClone(captured);
  const index = mod.functions.find((fn) => fn.name.endsWith("js.object.try-array-index-read"));
  const field = mod.functions.find((fn) => fn.name.endsWith("js.object.try-element-field-read"));
  if (!index || !field) throw new Error("Missing indexed or element field probe");
  const success = index.body.find((op) => op.op === "block" && op.body.at(-1)?.op === "return");
  if (success?.op !== "block" || index.body.at(-1)?.op !== "ref.null.eq") throw new Error("Missing probe exits");

  success.body.splice(-1, 0, ...counter(mod, "hit"));
  index.body.splice(-1, 0, ...counter(mod, "miss"));
  if (compact) {
    // All-fallback execution agrees with Node too. Require actual reads of compact value slots.
    const record = indexPhysicalTypes(mod.types).entries.find((t) => t.definition.name === "$CompactRecord");
    if (!record) throw new Error("Missing compact record type");
    const layout = record.definition.kind === "sub" ? record.definition.type : record.definition;
    if (layout.kind !== "struct") throw new Error("Expected a compact struct");
    const loads = counter(mod, "loads");
    walkInstructionDag(field.body, (op) => {
      if (op.op !== "if" || op.then.at(-1)?.op !== "return") return;
      const value = op.then.at(-2);
      if (value?.op !== "struct.get" || value.typeIdx !== record.typeIndex) return;
      if (layout.fields[value.fieldIdx]!.name.startsWith("value")) op.then.splice(-1, 0, ...loads);
    });
  } else {
    // The only property converted to a number in the probe caller is item.f.
    // Count both inline representations independently of the ordinary unboxer.
    const small = counter(mod, "small");
    const boxed = counter(mod, "boxed");
    for (const fn of mod.functions) {
      let readsField = false;
      walkInstructionDag(fn.body, (op) => {
        if (op.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)] === field) readsField = true;
      });
      if (!readsField) continue;
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "if" || op.then[2]?.op !== "i31.get_s") return;
        const double = op.else?.[2];
        if (double?.op !== "if" || double.then[2]?.op !== "struct.get") return;
        op.then.unshift(...small);
        double.then.unshift(...boxed);
      });
    }
  }
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

async function checkRows(subject: string, cases: readonly string[], compact: boolean) {
  const calls = cases.map((key, i) => "witness(" + (compact ? i : key) + ")");
  const names = cases.map((_, i) => "row" + i);
  const rows = names.map((name, i) => `export function ${name}() { return +${calls[i]}; }`);
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(subject + rows.join("\n"), driver);
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const binary = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(binary)).toEqual([]);
    const captured = spy.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");

    const observed = instrument(captured, compact);
    const counters = compact ? ["hit", "loads"] : ["hit", "miss", "small", "boxed"];
    for (const [i, key] of cases.entries()) {
      const expected = runInNewContext('"use strict";\n' + subject + "\n" + calls[i] + ";");
      for (const wasm of [binary, observed]) {
        const { exports } = new WebAssembly.Instance(wasm);
        (exports.__module_init as (() => void) | undefined)?.();
        const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;

        const before = wasm === observed ? counters.map(count) : [];
        expect((exports["run" + i] as () => number)(), key).toBe(expected);
        if (wasm !== observed) continue;
        const delta = counters.map((name, j) => count(name) - before[j]!);
        if (compact) {
          if (i === 0) for (const value of delta) expect(value, key).toBeGreaterThan(0);
        } else {
          const valid = indices[i]![1];
          expect(delta, key).toEqual([Number(valid), Number(!valid), Number(key !== "1"), Number(key === "1")]);
        }
      }
    }
  } finally {
    spy.mockRestore();
  }
}

it(
  "resumes each indexed or element field read on the evaluated receiver",
  () => checkRows(records, mutations, true),
  120_000,
);
it(
  "checks exact array indices and keeps numeric field reads unboxed without a constructor",
  () =>
    checkRows(
      numbers,
      indices.map(([key]) => key),
      false,
    ),
  120_000,
);
