// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7682, #8039) `typeof` of a proxy answers what its target does. Narrowing a value by `typeof` keeps the proxies.
import { expect, it } from "vitest";

import { compile } from "../src/test262/test262-prepared-entry.js";
import { typeofCanAnswer } from "../src/ir/program/dynamic-value-kinds.js";

async function run(source: string) {
  const result = await compile(source, {
    fileName: "proxy.js",
    allowJs: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    skipSemanticDiagnostics: true,
  });
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join("; "));
  new WebAssembly.Instance(new WebAssembly.Module(result.binary), {});
}

it("keeps a proxy in both arms of a typeof test it can take", () => {
  for (const answer of ["function", "object"])
    for (const equal of [true, false]) expect(typeofCanAnswer("proxy", answer, equal)).toBe(true);
  expect(typeofCanAnswer("proxy", "string", true)).toBe(false);
  expect(typeofCanAnswer("proxy", "string", false)).toBe(true);
  expect(typeofCanAnswer("object", "function", true)).toBe(false);
  expect(typeofCanAnswer("null", "object", true)).toBe(true);
});

it("calls a proxy of a function that a joined typeof test let through", async () => {
  await run(`
    function call(v) {
      var cb = typeof v === "function" ? v : null;
      return cb !== null && typeof cb === "function" ? cb(1) : "not callable";
    }
    function name(v) {
      var o = typeof v === "object" ? null : v;
      return typeof o === "function" ? "fn" : "other";
    }
    var p = new Proxy(function (x) { return x + 1; }, {});
    if (call(p) !== 2) throw new Error("call: " + call(p));
    if (name(p) !== "fn") throw new Error("name: " + name(p));
    if (call({}) !== "not callable") throw new Error("object");
    if (name(new Proxy({}, {})) !== "other") throw new Error("proxy of an object");
  `);
});

it("reads a property of a proxy behind a joined typeof test through its handler", async () => {
  await run(`
    function read(v) {
      const o = typeof v === "function" ? v : function () { return 9; };
      return String(o.a);
    }
    var p = new Proxy(function () {}, { get: function () { return "trap"; } });
    if (read(p) !== "trap") throw new Error(read(p));
  `);
});
