// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { OBJECT_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

// Dynamic constructors and 128 named writes select wide records. Five elements keep the
// dense literal on ArrayCreate, outside the separate short-literal factories.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const turns = 128,
  named = 16;
const source = `"use strict";
(function(o) { ${names} delete o.wide0; })({});
var out = "", sum = 0;
function note(v) { out += String(v) + ";"; }
function One() { this.pos = 7; this.end = 8; }
function Two() { this.end = 9; this.pos = 10; }
var makers = [One, Two];
function make(i) { return new (makers[i])(); }
function put(a, x) { a.pos = x; return a.pos; }
note(put(make(0), 11)); note(make(1).pos);
// Warm both named write receivers before counting the steady loop as a lower bound.
note(put([], 1)); note(put([0, 1, 2, 3, 4], 2));
for (var i = 0; i < ${turns}; i++) {
  var a = [], b = [i, 1, 2, 3, 4];
  sum += a.push(i) + a[0] + b.length + b[0];
  if (i < ${named}) {
    sum += put(a, i) + put(b, i + 1);
    if (i === 0) {
      note(Object.getOwnPropertyDescriptor(a, "length").value);
      note(Reflect.ownKeys(a).join()); note(a.push(123)); note(a.pos);
    }
    sum += put(a, i + 2) + put(b, i + 3);
  }
}
note(sum);
var row = [], alias = row, other = [], short = [4, 5];
row.push(10); row.push(20);
note(Object.create(row).length);
var key = Symbol("key");
alias[key] = 77; note(row[key]); note(Reflect.ownKeys(row).pop() === key); delete row[key];
alias.pos = 30;
note(Object.getOwnPropertyDescriptor(row, "length").value);
note(Reflect.ownKeys(row).join()); note(other.pos); note(other.length);
row.length = 1; note(1 in alias); note(alias.push(40)); note(row[1]);
delete alias.pos; note(row.pos); note(Reflect.deleteProperty(row, "length"));
Object.defineProperty(alias, "length", {writable: false});
try { row.push(50); } catch (e) { note(e.name); }
note(row.length); note(Object.getOwnPropertyDescriptor(row, "length").writable);
var base = Object.create(Array.prototype);
Object.defineProperty(base, "pos", {set: function(v) { note(this === other); this.push(v); }});
Object.setPrototypeOf(other, base);
note(put(other, 60)); note(other[0]); note(other.length);
Object.defineProperty(short, "pos", {get: function() { this.length = 1; return 70; }});
note(short.pos); note(short.length); note(short[1]);
`;

it.each(["wasmgc", "linear"] as const)(
  "defers array property tables alongside wide records (%s)",
  async (backend) => {
    const spy = vi.spyOn(emitter, "emitBinary");
    try {
      await agreesWithNode(source, false, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
      const mod = structuredClone(lastEmitted(spy));
      if (!mod) throw new Error("Missing emitted program");
      const functions = mod.functions.map((fn) => fn.name);
      expect(functions).toContain("__create_wide_record");
      expect(functions).not.toContain("__create_compact_record");
      expect(functions).toContain("__write_array_key");
      expect(functions).toContain("__materialize_array_table");
      if (backend !== "wasmgc") return;

      const types = indexPhysicalTypes(mod.types).entries;
      const map = types.findIndex(({ definition }) => definition.name === "$PropMap");
      const object = types.findIndex(({ definition }) => definition.name === "$Object");
      expect(object).toBeGreaterThanOrEqual(0);
      expect(map).toBeGreaterThanOrEqual(0);
      for (const [name, suffix] of [
        ["empty", "__create_empty_array"],
        ["dense", ":array-create"],
      ] as const) {
        const factory = mod.functions.find((fn) => fn.name.endsWith(suffix));
        if (!factory) throw new Error("Missing array factory " + suffix);
        expect(factory.body.some((op) => op.op === "ref.null" && op.typeIdx === map)).toBe(true);
        factory.body.unshift(...counter(mod, name));
      }
      // Count successful publications only. Entering a guard can leave the table absent.
      for (const [fn, name] of [
        ["__materialize_array_table", "ordinary"],
        ["__write_array_key", "named"],
      ] as const) {
        const increment = counter(mod, name);
        walkInstructionDag(mod.functions[functions.indexOf(fn)]!.body, (op) => {
          if (op.op !== "if") return;
          const store = op.then.findIndex(
            (i) => i.op === "struct.set" && i.typeIdx === object && i.fieldIdx === OBJECT_FIELD.props,
          );
          if (store >= 0) op.then.splice(store + 1, 0, ...increment);
        });
      }
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
      (exports.__module_init as () => void)();
      const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
      expect(count("empty")).toBeGreaterThanOrEqual(turns);
      expect(count("dense")).toBeGreaterThanOrEqual(turns);
      // Publish on the first assignment without replaying it in the ordinary setter.
      expect(count("named")).toBeGreaterThanOrEqual(2 * named);
      expect(count("ordinary")).toBeGreaterThan(0);
      expect(count("named") + count("ordinary")).toBeLessThan(4 * named);
    } finally {
      spy.mockRestore();
    }
  },
  180_000,
);
