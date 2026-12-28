// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const fields = Array.from({ length: 16 }, (_, index) => `this.f${index} = n + ${index};`);

function program(writes: string[], initializers = "") {
  return `"use strict";
var out = "", calls = 0;
var Row = class Row {
  ${initializers}
  constructor(n) { ${writes.join("\n")} }
  summary() { return this.f0 + ":" + this.f7 + ":" + this.f15; }
};
function make(C, n) { return new C(n); }
for (var i = 0; i < 10; i++) out += make(Row, i).summary() + ";";
Object.defineProperty(Row.prototype, "f7", {
  configurable: true,
  set(v) { calls++; this.saved = v; },
  get() { return this.saved * 2; }
});
var a = make(Row, 21);
out += a.summary() + ":" + calls + ":" + Object.keys(a).join();
delete Row.prototype.f7;
var b = make(Row, 31);
out += "|" + b.summary() + ":" + calls + ":" + Object.keys(b).join();
delete b.f0;
out += "|" + b.summary();
Object.defineProperty(Row.prototype, "f7", { writable: false, value: -1 });
try { make(Row, 41); } catch (e) { out += "|" + e.name; }`;
}

async function recordFactories(body: string) {
  const expected = freshRealmOut(body);
  const source = `${body}\nif (out !== ${JSON.stringify(expected)}) throw 1;`;
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const { instance } = instantiatePreparedArtifact(result);
  (instance.exports.__module_init as () => void)();
  return watFunctionNames(result.wat!).filter(
    (name) => name === "__create_wide_record" || name === "__create_compact_record",
  );
}

it("keeps wide receiver writes correct across a setter, deletion and a read-only prototype", async () => {
  expect(await recordFactories(program(fields))).toEqual(["__create_wide_record"]);
}, 180_000);

it("counts distinct receiver keys above the compact limit, not the number of stores", async () => {
  const repeated = fields.map((_, i) => fields[i % 15]!);
  expect(await recordFactories(program(repeated))).toEqual([]);
}, 180_000);

it("keeps writes to a second object out of the receiver count", async () => {
  const split = ["var other = {};", ...fields.slice(0, 15), "other.f15 = n;"];
  expect(await recordFactories(program(split))).toEqual([]);
}, 180_000);

it("preserves class field initialization before the constructor writes", async () => {
  const initialized = program(fields, 'a = 1; b = "b"; c = null; d = false;');
  expect(await recordFactories(initialized + "\nout += JSON.stringify([a.a, a.b, a.c, a.d]);")).toEqual([
    "__create_wide_record",
  ]);
}, 180_000);
