// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import binaryen from "binaryen";
import { expect, it } from "vitest";
import { realmIntrinsicSelector } from "../src/ir/program/builtin-prototype-keys.js";
import { REGEXP_PROTOTYPE_OWN_STRING_KEYS } from "../src/runtime/contracts/native-realm-catalog.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { readBinaryAllFeatures } from "./helpers/binaryen-read.js";
import { runInNewContext } from "node:vm";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("matches every initial string own name, including the legacy compile method", () => {
  expect([...REGEXP_PROTOTYPE_OWN_STRING_KEYS].sort()).toEqual(Object.getOwnPropertyNames(RegExp.prototype).sort());
  expect(REGEXP_PROTOTYPE_OWN_STRING_KEYS).toContain("compile");
});

it("observes additions and inherited getters through the actual prototype", async () => {
  await agreesWithNode(
    `var p = RegExp.prototype;
var r = /x/i;
var out = String(Object.getOwnPropertyDescriptor(p, "marker") === undefined);
r.marker = 7;
out += ":" + r.marker + ":" + Object.prototype.hasOwnProperty.call(r, "marker");
Object.defineProperty(Object.prototype, "probe", {configurable: true, get: function () {return this === p ? 13 : 17;}});
out += ":" + p.probe + ":" + r.probe;
out += ":" + r.source;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("a define or delete on RegExp.prototype ends at the named abort of its row (#7826 fixed storage)", async () => {
  // Since #7826 the realm answers RegExp's protocol without reading the prototype, so it is fixed storage: a write
  // to it aborts until fixed keys are checked one by one.
  for (const write of ['Object.defineProperty(p, "probe", {configurable: true, value: 1});', "delete p.source;"]) {
    const frame = await abortsAtRunTime(`var p = RegExp.prototype; ${write}`, runnerOptions(), undefined, (body) =>
      runInNewContext(body, {}),
    );
    expect(frame).toContain("builtins:unmodelled:%RegExp.prototype%");
  }
}, 180_000);

it("does not use a string inventory for a real boxed symbol", async () => {
  // The predecessor cannot pass a JS Symbol as a source value. Export the existing Wasm roles from
  // this test instance to exercise the exact native carrier and lookup, with zero host imports.
  const result = await compile(
    'var p=RegExp.prototype; var o=Object.prototype; Object.getOwnPropertyDescriptor(p,"marker");',
    runnerOptions(),
  );
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const module = readBinaryAllFeatures(result.binary!);
  module.setFeatures(binaryen.Features.All);
  const debug = binaryen.getDebugInfo();
  try {
    const names = Array.from(
      { length: module.getNumFunctions() },
      (_, i) => binaryen.getFunctionInfo(module.getFunctionByIndex(i)).name,
    );
    for (const [suffix, name] of [
      [":builtins:findOwn", "find"],
      [":source-objects:js.object.intrinsic", "intrinsic"],
      ["__box_symbol", "symbol"],
    ] as const) {
      const matches = names.filter((candidate) => candidate.endsWith(suffix));
      expect(matches).toHaveLength(1);
      module.addFunctionExport(matches[0]!, name);
    }
    binaryen.setDebugInfo(true);
    const wasm = new WebAssembly.Module(module.emitBinary());
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    const api = new WebAssembly.Instance(wasm).exports as unknown as {
      __module_init(): void;
      intrinsic(selector: number): unknown;
      symbol(id: number): unknown;
      find(receiver: unknown, key: unknown): unknown;
    };
    api.__module_init();
    const key = api.symbol(1);
    expect(api.find(api.intrinsic(realmIntrinsicSelector("%Object.prototype%")), key)).toBeNull();
    expect(() => api.find(api.intrinsic(realmIntrinsicSelector("%RegExp.prototype%")), key)).toThrow(
      expect.objectContaining({
        name: "RuntimeError",
        stack: expect.stringContaining("builtins:unmodelled:%RegExp.prototype%"),
      }),
    );
  } finally {
    binaryen.setDebugInfo(debug);
    module.dispose();
  }
}, 180_000);
