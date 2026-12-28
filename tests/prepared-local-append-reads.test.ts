// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { codeOf, lastEmitted } from "./helpers/emitted-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const source = `
"use strict";
${ORDINARY_INSTANCES}
var out = "";
function note(x) { out += "|" + x; }
function Row(n) { this.label = "row"; this.code = n; this.active = true; }
function fresh(n) { return new Row(n); }
function read(o) { return o.label; }
note(read(new String("probe")));
// Use the receiver layout path, which selects compact slots after the other reads.
var wide = {};
${Array.from({ length: 132 }, (_, i) => `wide.k${i} = ${i};`).join("\n")}
Row.prototype.readLayout = function () {
  return this.label + this.a + this.b + this.c + this.d + this.e + this.f + this.g + this.h;
};
function place(row, n, callback) {
  row.payload = n;
  callback(row);
  return row.payload;
}
function longer(n) {
  var row = fresh(n);
  row.before = 44;
  row.payload = n;
  return row;
}
function elsewhere(row, again) { return again ? elsewhere(row) : row.payload; }
function alone(row, again) { return again ? alone(row) : row.code; }
function nothing() {}
var current = fresh(7), alias = current, other = longer(23);
note(alone(current));
note(place(current, 11, nothing));
note(place(current, 12, function() { alias.payload = 13; }));
note(elsewhere(other));
note(place(other, 24, nothing));
note(place(current, 15, function(o) {
  Object.defineProperty(o, "payload", { configurable: true, get: function() {
    note(this === alias); note(elsewhere(other)); return 31;
  }});
}));
delete current.payload;
Object.defineProperty(Row.prototype, "payload", {
  get: function() { note(this === alias); return 42; },
  set: function(n) { note(n); }
});
note(place(current, 29, nothing));
note(place(other, 33, function(o) { delete o.payload; }));
`;

it("predicts a local append with a competing layout and rechecks every reader after callbacks", async () => {
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const expected = freshRealmOut(source);
    const result = await compileAfterRpc(
      `${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`,
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const plain = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
    (plain.exports.__module_init as () => void)();
    const mod = structuredClone(lastEmitted(emission));
    if (!mod) throw new Error("Missing Wasm emission");
    const shape = indexPhysicalTypes(mod.types).entries.find((e) => e.definition.name === "$RecordShape");
    if (!shape) throw new Error("Missing record shape");
    const fused = mod.functions.findIndex((f) => f.name === "__get_with_property_read_base");
    for (const [name, position] of [
      ["place", 3],
      ["elsewhere", 4],
      ["alone", 1],
    ] as const) {
      const fn = codeOf(mod, name);
      if (!fn) throw new Error("Missing " + name);
      const hits = counter(mod, name + "Hits"),
        misses = counter(mod, name + "Misses");
      let guards = 0;
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "block") return;
        const fast = op.body[0],
          slow = op.body.at(-1);
        if (
          fast?.op !== "block" ||
          fast.body.at(-1)?.op !== "br" ||
          (slow?.op !== "call" && slow?.op !== "return_call") ||
          absoluteFuncIndex(mod, slow.funcIdx) !== fused
        )
          return;
        expect(
          fast.body.some((i) => i.op === "struct.get" && i.typeIdx === shape.typeIndex && i.fieldIdx === 3 + position),
          name,
        ).toBe(true);
        fast.body.splice(-1, 0, ...hits);
        op.body.splice(1, 0, ...misses);
        guards++;
      });
      expect(guards, name).toBe(1);
    }
    const counted = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (counted.exports.__module_init as () => void)();
    const count = (name: string) => (counted.exports[name] as WebAssembly.Global).value;
    expect([count("placeHits"), count("placeMisses")]).toEqual([2, 4]);
    expect(count("elsewhereHits")).toBe(2);
    expect(count("aloneHits")).toBe(1);
  } finally {
    emission.mockRestore();
  }
}, 180_000);
