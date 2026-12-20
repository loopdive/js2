// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7831 — on the Prepared path an owned top-level `let`/`const` whose value the resolver does not type (an object, a
// RegExp, a function, `null`, a union of them) gets the IR-owned dynamic home instead of refusing the whole program
// with "module binding <x> has no exact typed storage: unsupported". A binding with a number, boolean or string part
// keeps the resolver's typed storage, or its refusal.
import { afterEach, expect, it, vi } from "vitest";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

it.each([
  [
    "a RegExp const (test262's temporalHelpers.js)",
    'const re = /^[$_a-z]+$/u; var out = re.test("abc") + ":" + re.test("A");',
  ],
  ["an object const written through", "const o = { a: 1 }; o.a = 2; var out = String(o.a);"],
  ["an array let written through", "let a = [2, 4]; a[1] = 9; var out = String(a[1]);"],
  ["an array let reassigned", "let a = [2, 4]; a = [3]; var out = String(a[0]);"],
  ["a function alias const", "function f(x) { return x + 1; } const g = f; var out = String(g(1));"],
  [
    "an object-or-undefined const",
    'const d = Object.getOwnPropertyDescriptor({ a: 1 }, "a"); var out = String(d.value);',
  ],
  ["a null const", "const n = null; var out = String(n === null);"],
])(
  "stores %s in the dynamic home and agrees with node",
  async (_, body) => {
    await agreesWithNode(body);
  },
  SLOW,
);

it(
  "owns a module's array let from its initializer through a write (moved from prepared-module-literal-storage)",
  async () => {
    const run = async (expected: number) => {
      const result = await compile(
        `let entries = [2, 4]; entries[1] = 9; if (entries[1] !== ${expected}) throw 11; export {};`,
        { ...runnerOptions(), fileName: "entry.mjs", scriptGoal: false },
      );
      expect(requiredPreparedEmission(result), result.errors.map(({ message }) => message).join("\n")).toBeDefined();
      return instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
    };
    (await run(9))();
    expect(await run(4)).toThrow(WebAssembly.Exception);
  },
  SLOW,
);

it(
  "a function observes the temporal dead zone and then the initialized object",
  async () => {
    await agreesWithNode(
      `
      function r() { return n.a; }
      var out = "";
      try { out += r(); } catch (e) { out += e instanceof ReferenceError; }
      let n = { a: 4 };
      out += "|" + r();
    `,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);

it(
  "an annotated binding with a number part keeps the resolver's refusal",
  async () => {
    const result = await compile("let x: number | { a: number } = 1; var out = typeof x;", {
      ...preparedOptions(),
      fileName: "test.ts",
    });
    expect(requiredPreparedEmission(result)).toBeUndefined();
    expect(result.errors.map(({ message }) => message).join("\n")).toContain(
      "module binding x has no exact typed storage: unsupported",
    );
  },
  SLOW,
);
