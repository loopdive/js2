// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

afterEach(() => vi.restoreAllMocks());

const access = `
  function read(o, key) { return o[key]; }
  function write(o, key, value) { o[key] = value; }
`;

// Count the two arms of the storage decision itself, not unrelated ordinary searches.
function observe(mod: WasmModule) {
  const calls = (op: Instr | undefined, suffix: string) =>
    op?.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)]?.name?.endsWith(suffix);
  const names: string[] = [];
  for (const [site, suffix] of [
    ["read", ":builtins:lookup"],
    ["write", ":source-objects:js.object.set"],
  ] as const) {
    const fn = mod.functions.find((f) => f.name?.endsWith(suffix));
    if (!fn) throw new Error("Missing " + suffix);
    const kernel = "kernel_" + site;
    names.push(site, kernel);
    const direct = counter(mod, site);
    const checked = counter(mod, kernel);
    walkInstructionDag(fn.body, (op) => {
      if (
        op.op !== "if" ||
        !calls(op.then.at(-1), ":builtins:findOwn") ||
        !calls(op.else?.at(-1), "__ordinary_object_findOwn")
      )
        return;
      op.else!.unshift(...direct);
      op.then.unshift(...checked);
    });
  }
  const exports = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)))).exports;
  (exports.__module_init as () => void)();
  for (const name of names) expect((exports[name] as WebAssembly.Global).value, name).toBeGreaterThan(0);
}

it("reuses ordinary storage while preserving virtual indices, closure properties and setter receivers", async () => {
  const emission = vi.spyOn(emitter, "emitBinary");
  await agreesWithNode(
    access +
      `
    var s = new String("xyz"), o = {}, out = "", calls = 0;
    function fun() {}
    String.prototype[0] = "shadow";
    write(o, "0", 48); write(s, "0", "wrong"); write(s, "extra", 3);
    out += read(o, "0") + "/" + read(s, "0") + "/" + read(s, "extra");
    delete o[0]; out += "/" + read(o, "0") + "/" + read(s, "length");
    write(fun, "a", 9); write(o, "a", 5); out += "/" + read(fun, "a") + "/" + read(o, "a");
    delete fun.a;
    Object.defineProperty(Object.prototype, "a", {configurable:true, set:function(v){calls++; this.b = v;}});
    write(fun, "a", 7); write(o, "a", 4);
    out += "/" + read(fun, "b") + "/" + read(o, "a") + "/" + calls;
  `,
    false,
    runnerOptions(),
    freshRealmOut,
  );
  const mod = lastEmitted(emission);
  if (!mod) throw new Error("Missing Wasm emission");
  expect(mod.imports).toEqual([]);
  observe(structuredClone(mod));
}, 180_000);

it(
  "reads the RegExp method behind a changed Object.prototype",
  () =>
    agreesWithNode(
      access +
        'Object.prototype.compile = 9; var s = new String("x"); var out = typeof read(/a/, "compile") + read(s, "compile");',
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180_000,
);

it("keeps an own getter returning undefined distinct from a miss on the next read", async () => {
  await agreesWithNode(
    access +
      `
    var key = Symbol.hasInstance, calls = 0;
    Object.defineProperty(Promise, key, {
      configurable: true,
      get: function() {
        calls += this === Promise ? 1 : 10;
        delete Promise[key];
        return undefined;
      }
    });
    var out = [typeof read(Promise, key), typeof read(Promise, key), calls, read(new String("ab"), "1")].join("|");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);
