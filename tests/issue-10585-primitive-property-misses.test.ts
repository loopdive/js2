// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import * as emitter from "../src/emit/binary.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const reads = 120;
const source = `"use strict";
var out = "", calls = 0;
function read(v) { return v.extra; }
function show(v) { out += String(read(v)) + ";"; }
function Box(note) { this.extra = note; }
Box.prototype.show = function() { show(this); };
new Box(7).show();
for (var i = 0; i < ${reads}; i++) if (read(i) !== undefined) throw 1;
Number.prototype.field242 = "collision";
show(5);
Object.prototype.extra = "root";
show(5); show("t"); show(true);
Number.prototype.extra = "shadow";
show(5);
delete Number.prototype.extra;
delete Number.prototype.field242;
show(5);
Object.defineProperty(Object.prototype, "extra", {
  configurable: true, get: function() { calls++; return typeof this + ":" + String(this) + ":" + read({extra: calls}); }
});
show(5); show("t"); show(true);
delete Object.prototype.extra;
show(5); show(5);
Object.defineProperty(Number.prototype, "extra", {
  get: function() { calls++; throw this; }
});
try { show(17); } catch (e) { out += typeof e + ":" + e + ";"; }
try { show(null); } catch (e) { out += e.name + ";"; }
out += calls;`;

it("proves primitive misses on the live chain and preserves the receiver on fallback", async () => {
  expect(nativeStringLiteralHash("extra") & 255).toBe(nativeStringLiteralHash("field242") & 255);
  const expected = freshRealmOut(source);
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      `${source}\nif (out !== ${JSON.stringify(expected)}) throw 2;`,
      runnerOptions(),
    );
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    const { instance } = instantiatePreparedArtifact(result);
    (instance.exports.__module_init as () => void)();

    // Instrument a copy only. The same normalizations must still run, including the null throw.
    const mod = structuredClone(lastEmitted(spy)!);
    const normalized = counter(mod, "normalized");
    const lookup = counter(mod, "lookup");
    const early = counter(mod, "early");
    for (const fn of mod.functions) {
      if (fn.name === "__get_with_property_read_base") {
        const normalize = fn.body.find((op) => op.op === "if");
        // Count only returns inside the normalization arm. A later hinted miss
        // can also avoid the lookup and would otherwise mask a lost proof.
        const proof = normalize?.then.find((op) => op.op === "block");
        if (proof?.body.at(-1)?.op === "return") proof.body.splice(-1, 0, ...early);
      }
      if (fn.name === "__property_read_base") fn.body.unshift(...normalized);
      if (fn.name === "native-realm:builtins:lookup") fn.body.unshift(...lookup);
    }
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod))));
    (exports.__module_init as () => void)();
    const count = (name: string) => (exports[name] as WebAssembly.Global).value as number;
    expect(count("normalized")).toBeGreaterThanOrEqual(reads);
    expect(count("normalized")).toBeLessThan(2 * reads);
    expect(count("early")).toBeGreaterThanOrEqual(reads);
    expect(count("lookup")).toBeGreaterThan(0);
    expect(count("lookup")).toBeLessThan(reads);
  } finally {
    spy.mockRestore();
  }
}, 120_000);

it("keeps the same live primitive reads in linear memory", async () => {
  await agreesWithNode(source, true, { ...runnerOptions(), target: "linear", backend: "linear" }, freshRealmOut);
}, 120_000);
