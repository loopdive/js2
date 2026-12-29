// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { instrumentEntries } from "../scripts/wasm-census/instrument.mjs";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

// As in #9448, enough named keys for receiver layouts and a runtime choice of constructor.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const program = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "", a = Symbol("same"), b = Symbol("same"), c = Symbol.for("same");
function put(v) { out += String(v) + ";"; }
function Base() {}
function Entry(k, v) { this.name = v; this[k] = v + 1; this.end = v + 2; this[b] = v + 3; }
Entry.prototype = Object.create(Base.prototype);
var makers = { entry: function () { return Entry; } };
function make(k, v) { return new (makers.entry())(k, v); }
function show(o) { put(o.name); put(o[a]); put(o[b]); put(o[c]); put(o.end); }
`;

describe("#10387 wide records with symbol keys", () => {
  it("appends both symbols and subsequent strings without materializing the property table", async () => {
    const source = `${program}
for (var i = 0; i < 10; i++) {
  var o = make(a, i);
  o[a] += o[b]; o.end += o[a];
  if (o.name !== i || o[a] !== 2 * i + 4 || o[b] !== i + 3 || o.end !== 3 * i + 6) throw 1;
}`;
    const result = await compileAfterRpc(source, { ...runnerOptions(), preserveDebugNames: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    const { binary, functions } = instrumentEntries(result.binary);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary));
    (exports.__module_init as () => void)();
    const counts = new BigUint64Array((exports.__census_memory as WebAssembly.Memory).buffer);
    const calls = (name: string) => counts[functions.findIndex((fn: { name: string }) => fn.name === name)];
    expect(calls("__wide_append")).toBeGreaterThanOrEqual(40n);
    expect(calls("__materialize_wide_record")).toBe(0n);
    expect(calls("__record_absent_on_parents")).toBeLessThan(10n);
  }, 300_000);

  it("preserves identity and key order across deletion, attributes and dictionary growth", async () => {
    const source = `${program}
function keys(o) {
  var names = Reflect.ownKeys(o);
  for (var i = 0; i < names.length; i++) {
    var k = names[i]; put(k === a ? "a" : k === b ? "b" : k === c ? "c" : k);
  }
}
var o = make(a, 2), p = make(c, 9);
o[c] = 12; o.same = "text"; p[Symbol.for("same")]++;
show(o); show(p); put(o.same); keys(o);
delete o[a]; o[a] = 52; keys(o); show(o);
var x = make(a, 5);
Object.defineProperty(x, a, { get: function () { return this[b] + 1; } });
show(x); x[b]++; show(x);
var q = make(a, 7);
${Array.from({ length: 70 }, (_, i) => `q.extra${i} = ${i};`).join(" ")}
show(q); q[b] += 5; put(q[b]); put(q.extra69); keys(q);`;
    await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
  }, 300_000);

  it("revalidates the third prototype, including replacement and a longer chain", async () => {
    const source = `${program}
var tail = Object.create(null);
Object.setPrototypeOf(Base.prototype, tail);
show(make(a, 1)); show(make(a, 2));
var access = { set: function (v) { this.name += v; }, get: function () { return this.name; }, configurable: true };
Object.defineProperty(tail, a, access); show(make(a, 3));
var other = Object.create(null);
Object.setPrototypeOf(Base.prototype, other); show(make(a, 4));
Object.setPrototypeOf(Base.prototype, tail); show(make(a, 5));
Object.setPrototypeOf(Base.prototype, other);
Object.setPrototypeOf(other, tail); show(make(a, 6));
Object.setPrototypeOf(other, null); show(make(a, 7));
Object.setPrototypeOf(Base.prototype, null); show(make(a, 8));
Object.setPrototypeOf(Base.prototype, tail); show(make(a, 9));`;
    await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
  }, 300_000);

  it("rechecks inherited setters and read-only symbols after a prototype change", async () => {
    const source = `${program}
show(make(a, 1)); show(make(a, 2));
Object.defineProperty(Base.prototype, a, {
  get: function () { return this.name + 6; },
  set: function (v) { put(v); this.name += 9; },
  configurable: true
});
var o = make(a, 3); show(o); put(Object.getOwnPropertySymbols(o).length);
Object.defineProperty(Base.prototype, a, { value: 1, writable: false, configurable: true });
try { make(a, 4); put("unexpected"); } catch (e) { put(e.name); }
Object.defineProperty(Base.prototype, a, { value: 1, writable: true });
show(make(a, 5));`;
    await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
  }, 300_000);
});
