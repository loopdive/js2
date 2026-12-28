// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { codeOf, lastEmitted } from "./helpers/emitted-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const script = `
"use strict";
${ORDINARY_INSTANCES}
var out = "";
function note(x) { out += "|" + typeof x + ":" + x; }
function Stamp() { this.left = -1; this.right = -1; this.edge = -1; }
function fresh() { return new Stamp(); }
function read(o) { return o.left; }
note(read(new String("probe")));

// The first number (id) travels on the stack at the join. The three
// field values then each have a reference, a number flag and an f64 local.
function snapshot(row, label) {
  var id = -1, a = -1, b = -1, c = -1;
  if (row) {
    id = label;
    a = row.left;
    b = row.right;
    c = row.edge;
    row.left = row.right = -1;
  } else row = new Stamp();
  if (id > -1) note(id);
  if (a >= -1073741825) note(a); else note("low");
  if (b > -1) note(b); else note("low");
  if (c > -1) note(c); else note("low");
  if (c === 0) note(1 / c);
}
// Without id, a's number travels on the stack. Only its number flag is
// computed here, before the two complete number projections.
function snapshotFlags(row) {
  var a = -1, b = -1, c = -1;
  if (row) {
    a = row.left;
    b = row.right;
    c = row.edge;
    row.left = row.right = -1;
  } else row = new Stamp();
  if (a >= -1073741825) note(a); else note("low");
  if (b > -1) note(b); else note("low");
  if (c > -1) note(c); else note("low");
  if (c === 0) note(1 / c);
}
var second = fresh();
snapshotFlags(second);
second.left = 1; second.right = 2; second.edge = 3;
snapshotFlags(second);
second.left = -1073741824; second.right = 1073741823;
snapshotFlags(second);
second.left = "4"; snapshotFlags(second);
second.edge = -0; snapshotFlags(second);

var s = fresh(), alias = s;
snapshot(s, 1);
s.left = 1; alias.right = 2; s.edge = 3;
snapshot(s);
note(alias.left); note(alias.right);
alias.left = -1073741824; alias.right = 1073741823;
snapshot(s);
s.edge = 1.25; snapshot(s);
s.edge = -0; snapshot(s);
s.edge = NaN; snapshot(s);
s.left = -1073741825; s.right = 1073741824; s.edge = -0;
snapshot(s);
s.left = "4"; s.right = null; s.edge = false;
snapshot(s);
snapshot(null);

// Even a late setter failure observes the earlier successful assignment.
var locked = fresh();
locked.left = 47; locked.right = 48;
Object.defineProperty(locked, "left", { writable: false });
try { snapshotFlags(locked); } catch (e) { note("refused"); }
note(locked.left); note(locked.right);

// A reassignment loses the original receiver, and a callback can change
// the descriptor without changing the identity of that receiver.
function move(row, target) {
  var a = row.left, b = row.right, c = row.edge;
  row = target;
  row.left = row.right = -1;
  note(a); note(b); note(c);
}
function change(row, callback) {
  var a = row.left, b = row.right, c = row.edge;
  callback(row);
  row.left = row.right = -1;
  note(a); note(b); note(c);
}
var source = fresh(), destination = fresh();
source.left = 9; source.right = 10;
destination.left = 81; destination.right = 82;
move(source, destination);
note(source.left); note(source.right); note(destination.left); note(destination.right);
change(source, function(alias) {
  Object.defineProperty(alias, "right", {
    set: function(value) { note("setter"); note(value); note(alias.left); }
  });
});
note(source.left);

var other = fresh();
other.left = 22;
Object.defineProperty(s, "left", {
  configurable: true,
  get: function() {
    note("left");
    alias.right = 9;
    snapshot(other);
    return 17;
  },
  set: function(x) { note("set"); note(x); }
});
Object.defineProperty(s, "edge", { get: function() { note("edge"); return this.right + 1; } });
snapshot(s);
Object.defineProperty(s, "right", { get: function() { note("throw"); throw 42; } });
delete s.left;
try { snapshot(s); } catch (e) { note(e); }
try { snapshotFlags(s); } catch (e) { note(e); }
function Reordered() { this.left = 10; this.edge = 20; this.right = 30; }
snapshot(new Reordered());
var inherited = fresh();
delete inherited.right;
Object.defineProperty(Stamp.prototype, "right", {
  get: function() { note("inherited"); this.edge = 99; return 18; },
  set: function(x) { note("inherited set"); note(x); }
});
snapshot(inherited);
`;

it("keeps grouped numeric field reads in source order across alias writes, getter reentry and non-i31 values", async () => {
  const expected = freshRealmOut(script);
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      `${script}\nif (out !== ${JSON.stringify(expected)}) throw 1;`,
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(emission));
    if (!mod) throw new Error("Missing Wasm emission");
    const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
    (instance.exports.__module_init as () => void)();
    for (const [name, conversions, hitName] of [
      ["snapshot", 3, "groupHits"],
      ["snapshotFlags", 2, "flagHits"],
    ] as const) {
      const fn = codeOf(mod, name);
      if (!fn) throw new Error("Missing " + name);
      expect(fn.locals.some((local) => local.name === "readGroupOwner")).toBe(true);
      // Count only completed hits in a diagnostic copy, after every miss edge.
      const hits = counter(mod, hitName);
      let groups = 0;
      walkInstructionDag(fn.body, (op) => {
        if (op.op !== "block" || op.body.at(-1)?.op !== "br" || !op.body.some((o) => o.op === "i31.get_s")) return;
        const guards = op.body.filter((o) => o.op === "ref.test" && o.typeIdx === SMALL_INTEGER);
        expect(guards).toHaveLength(3);
        expect(op.body.filter((o) => o.op === "ref.eq")).toHaveLength(3);
        expect(op.body.filter((o) => o.op === "i31.get_s")).toHaveLength(conversions);
        expect(op.body.filter((o) => o.op === "f64.convert_i32_s")).toHaveLength(conversions);
        expect(op.body.filter((o) => o.op === "struct.set")).toHaveLength(2);
        expect(op.body.some((o) => o.op === "call")).toBe(false);
        // A failure even at the third field must leave source locals untouched.
        const lastMiss = op.body.map((o) => o.op).lastIndexOf("br_if");
        expect(lastMiss).toBeGreaterThan(op.body.indexOf(guards[2]!));
        expect(op.body.findIndex((o) => o.op === "local.set")).toBeGreaterThan(lastMiss);
        expect(op.body.findIndex((o) => o.op === "i31.get_s")).toBeGreaterThan(lastMiss);
        expect(op.body.findIndex((o) => o.op === "struct.set")).toBeGreaterThan(lastMiss);
        groups++;
        op.body.splice(-1, 0, ...hits);
      });
      expect(groups).toBe(1);
    }
    const counted = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (counted.exports.__module_init as () => void)();
    // Both reach defaults, overwritten fields and signed i31 boundaries. Only snapshot reenters.
    expect((counted.exports.groupHits as WebAssembly.Global).value).toBe(4);
    expect((counted.exports.flagHits as WebAssembly.Global).value).toBe(3);
  } finally {
    emission.mockRestore();
  }
}, 180_000);
