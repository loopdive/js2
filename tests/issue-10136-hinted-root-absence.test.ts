// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("rechecks colliding keys on Object.prototype before reporting a missing property", async () => {
  await agreesWithNode(
    `
      function read(o) { return o.added5; }
      var root = Object.prototype, receiver = { tag: 19, added32: 7, added87: 8 }, hits = 0;
      var out = String(read(receiver));
      root.added32 = 55;
      root.added87 = 66;
      root.added5 = 41;
      out += ":" + read(receiver);
      Object.defineProperty(root, "added5", {configurable: true, get: function () { hits++; return this.tag; }});
      out += ":" + read(receiver) + ":" + hits;
      Object.defineProperty(receiver, "added5", {value: undefined, configurable: true});
      out += ":" + read(receiver) + ":" + hits;
      delete receiver.added5;
      out += ":" + read(receiver) + ":" + hits;
      delete root.added5;
      out += ":" + read(receiver);
      var parent = {added5: 31};
      out += ":" + read(Object.create(Object.create(parent)));
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("validates the object comparison with an imported clock and external value carriers", async () => {
  const result = await compile(
    `
    function marker(o: any, key:string) { return o[key]; }
    export function check(n: number): number {
      const o = { id: n };
      const k = n === 5 ? "isMissing" : "id";
      return marker(o,k) === undefined ? Date.now() + o.id : marker(o,k);
    }
  `,
    { ir: true, target: "standalone", prefer: "quick-build" },
  );
  expect(result.success).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module).length).toBeGreaterThan(0);
  const imports = buildCompiledImports(result, { dateNow: () => 37 });
  const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
  imports.setInstance!(instance);
  const api = wrapCompiledExports(result, instance) as { check(n: number): number };
  expect(api.check(5)).toBe(42);
  expect(api.check(9)).toBe(9);
}, 60_000);
