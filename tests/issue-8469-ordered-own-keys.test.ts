// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  var o = {}, calls = 0, first = Symbol("first"), last = Symbol("last");
  o[first] = 1;
  o.z = 2;
  for (var i = 256; i >= 0; i--) o[i * 3] = i;
  o["4294967295"] = true;
  o["4294967294"] = true;
  o["01"] = true;
  Object.defineProperty(o, "hidden", {value: 1});
  Object.defineProperty(o, "getter", {enumerable: true, get: function(){calls++; return 2;}});
  o[last] = 3;
  delete o[12];
  delete o.z;
  o.z = 4;
  var all = Reflect.ownKeys(o);
  var out = [all.length, all[all.length-2] === first, all[all.length-1] === last,
    Object.keys(o).join(","), Object.getOwnPropertyNames(o).join(","), calls].join("|");
  for (var k = 0; k <= 256; k++) delete o[k*3];
  out += "|" + Object.keys(o).join(",") + "|" + calls;
`;

async function comparisons(script: string): Promise<number> {
  const oracle = runInNewContext(script + "\nout;");
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(oracle) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    const measured = structuredClone(captured);
    const order = measured.functions.find((fn) => fn.name?.endsWith(":keyBefore"));
    if (!order) throw new Error("Missing key comparison");
    // A write to the property map type would disable receiver layout analysis for the entire module.
    const readers = measured.functions.filter((fn) => /:builtins:(storedOwnKeys|ownKeys)$/.test(fn.name ?? ""));
    expect(readers.length).toBeGreaterThan(0);
    for (const fn of readers) {
      const map = fn.locals.find((local) => local.name === "map")?.type;
      if (map?.kind !== "ref_null") throw new Error("Missing property map");
      walkInstructionDag(fn.body, (op) => {
        if (op.op === "array.set") expect(op.typeIdx).not.toBe(map.typeIdx);
      });
    }
    order.body.unshift(...counter(measured, "comparisons"));
    const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(measured)));
    const e = new WebAssembly.Instance(wasm).exports;
    (e.__module_init as () => void)();
    return (e.comparisons as WebAssembly.Global).value;
  } finally {
    emission.mockRestore();
  }
}

it("orders large and sparse maps like Node with a subquadratic comparison budget", async () => {
  const count = await comparisons(script);
  // Three full lists require thousands of comparisons, selection alone needs over 65,000 for one.
  expect(count).toBeGreaterThan(1000);
  expect(count).toBeLessThan(16000);
}, 120_000);

it("does not sort index keys when listing absent symbols (#10687)", async () => {
  const object = `
    var o = {}, s = Symbol();
    for (var i = 127; i >= 0; i--) o[3 * i] = i;
    o[s] = 1; delete o[s];
  `;
  expect(await comparisons(object + "var out = Object.getOwnPropertySymbols(o).length;")).toBe(0);
  expect(await comparisons(object + "var out = Reflect.ownKeys(o).length;")).toBeGreaterThan(0);
}, 120_000);
