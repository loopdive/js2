// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

afterEach(() => vi.restoreAllMocks());

// The constructor crosses the wide record threshold. The method is read at the same site throughout.
const fields = Array.from({ length: 16 }, (_, i) => `this.f${i} = n + ${i};`).join(" ");
const setup = `"use strict";
var out = "", calls = 0;
class Row {
  constructor(n) { ${fields} }
  run() { return this.f0; }
}
function make(C, n) { return new C(n); }
function call(row) { out += row.run() + ";"; }
function read(row) { out += String(row.run) + ";"; }
function plus() { return this.f0 + 1; }
function minus() { return this.f0 - 1; }
function key(i) { return ["r", "f"][i] + "un"; }
var a = make(Row, 10), b = make(Row, 20), p = Row.prototype;
`;

const reads = 100;
const program =
  setup +
  `
for (var i = 0; i < ${reads}; i++) call(i % 2 ? a : b);
p.run = plus; call(a);
var own = make(Row, 5);
own.run = minus; call(own); call(b);
Object.defineProperty(p, "run", {
  configurable: true,
  get() { calls++; throw this.f1; }
});
try { call(b); } catch (e) { out += e + ":" + calls + ";"; }
Object.defineProperty(p, "run", {configurable: true, writable: true, value: plus});
for (var i = 1; i >= 0; i--) {
  a[key(i)] = minus;
  call(a); call(b);
}
delete a.run; call(a);
delete p.run; read(b);
Object.setPrototypeOf(p, {run: minus}); call(b);
p[key(0)] = plus; call(b);
Object.defineProperty(p, "run", {
  configurable: true,
  get() { calls++; out += this.f1 + ":"; return minus; }
});
call(b); out += calls + ";";
Object.defineProperty(p, "run", {configurable: true, value: null});
read(b);
Object.setPrototypeOf(b, {run: plus}); call(b);
Object.setPrototypeOf(b, null); read(b);
var c = make(Row, 30), parent = make(Row, 40);
parent.extra = 71;
Object.setPrototypeOf(c, parent);
out += c.extra;`;

it("reads live inherited data and keeps the receiver on misses", async () => {
  const expected = freshRealmOut(program);
  const emission = vi.spyOn(emitter, "emitBinary");
  const result = await compileAfterRpc(
    `${program}\nif (out !== ${JSON.stringify(expected)}) throw 1;`,
    runnerOptions(),
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const { instance } = instantiatePreparedArtifact(result);
  (instance.exports.__module_init as () => void)();

  // Count both literal readers and both copies of Get on a separate module.
  const mod = structuredClone(lastEmitted(emission)!);
  for (const suffix of ["__read_wide_key", ":js.object.get"]) {
    const increment = counter(mod, suffix);
    const targets = mod.functions.filter((fn) => fn.name.endsWith(suffix));
    expect(targets.length).toBeGreaterThan(0);
    for (const fn of targets) fn.body.unshift(...increment);
  }
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
  (exports.__module_init as () => void)();
  const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
  expect(count("__read_wide_key")).toBeGreaterThanOrEqual(reads);
  expect(count(":js.object.get")).toBeGreaterThan(0);
  expect(count(":js.object.get")).toBeLessThan(reads);
}, 180_000);

it("runs a proxy prototype trap once with the original receiver", async () => {
  const body =
    setup +
    `
call(a);
Object.setPrototypeOf(a, new Proxy({run: minus}, {
  get(target, name, receiver) {
    calls++; out += name + ":" + (receiver === a) + ":";
    return plus;
  }
}));
call(a); out += calls;`;
  await agreesWithNode(body, false, runnerOptions(), freshRealmOut);
}, 180_000);
