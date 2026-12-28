// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 180_000;

it(
  "reuses only the matcher across conversions, failures and recompilation",
  async () => {
    await agreesWithNode(
      `
var source = "a/b", out = "";
var pattern = { toString() { out += "p"; return source; } };
var flags = { toString() { out += "f"; return "g"; } };
function make(p, f) { return new RegExp(p, f); }
var a = make(pattern, flags);
a.mark = 1;
a.test("a/b");
Object.defineProperty(a, "lastIndex", { writable: false });
var b = make(pattern, flags);
out += [a === b, a.lastIndex, b.lastIndex, b.mark, b.source, b.test("a/b")].join(",");
b.compile("x", "i");
var c = make(pattern, flags);
out += [b.test("X"), c.test("a/b"), a.source, c.source].join(",");
out += make(source, "i").test("A/B");
out += make(source, "g").test("A/B");
out += make("x", "g").test("x");
for (var i = 0; i < 2; i++) {
  try { make(pattern, "gg"); } catch (e) { out += e.name; }
  try { make("[", flags); } catch (e) { out += e.name; }
  out += make(pattern, flags).test("a/b");
}`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);

it.each([
  ["new RegExp(s, 'g')", true],
  ["/a/g", false],
])(
  "reserves the matcher slot only for dynamic construction in %s",
  async (expression, dynamic) => {
    const result = await compileAfterRpc(`function test(s) { return ${expression}.test(s); } var out = test("a");`, {
      ...runnerOptions(),
      emitWat: true,
    });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(result.wat).toContain("__realm_regexp");
    expect(result.wat.includes("__regexp_last_matcher")).toBe(dynamic);
  },
  SLOW,
);

it(
  "scans only on a miss and keeps the previous matcher on a syntax error",
  async () => {
    const spy = vi.spyOn(emitter, "emitBinary");
    try {
      const result = await compileAfterRpc(
        `
      function make(s, f) { return new RegExp(s, f); }
      var s = "a/b";
      var a = make(s, "g"), b = make(s, "g");
      try { make("[", "g"); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
      var c = make(s, "g"), d = make(s, "i");
      if (a === b || b === c || !c.global || !d.ignoreCase) throw 1;
    `,
        runnerOptions(),
      );
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const mod = structuredClone(lastEmitted(spy));
      if (!mod) throw new Error("Missing Wasm emission");
      for (const name of ["__regex_compile_dynamic_full", "__rx_scanGroups"]) {
        const fn = mod.functions.find((fn) => fn.name === name);
        if (!fn) throw new Error("Missing " + name);
        fn.body.unshift(...counter(mod, name));
      }
      const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
      const { exports } = new WebAssembly.Instance(wasm);
      (exports.__module_init as () => void)();
      expect((exports.__regex_compile_dynamic_full as WebAssembly.Global).value).toBe(5);
      expect((exports.__rx_scanGroups as WebAssembly.Global).value).toBe(3);
    } finally {
      spy.mockRestore();
    }
  },
  SLOW,
);
