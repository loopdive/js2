// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7198 — a script's top-level `var f = function () {}`, handed on, read, called and replaced.

import { expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

const OPTIONS = {
  target: "standalone",
  allowJs: true,
  fileName: "test.js",
  skipSemanticDiagnostics: true,
  deferTopLevelInit: true,
} as const;

const HARNESS = `/** @returns {void} */ function assert(mustBeTrue, message) { if (mustBeTrue === true) return; throw message; }
assert.throws = function (expected, func, message) { try { func(); } catch (thrown) { if (thrown !== expected) throw "wrong"; return; } throw "no throw"; };
`;

async function observe(result: CompileResult): Promise<"ok" | "threw"> {
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  try {
    (instance.exports.__module_init as () => void)();
    return "ok";
  } catch (error) {
    // A trap is a miscompile, never a JS throw.
    expect(error).toBeInstanceOf(WebAssembly.Exception);
    return "threw";
  }
}

function node(source: string): "ok" | "threw" {
  try {
    new Function(source)();
    return "ok";
  } catch {
    return "threw";
  }
}

const AS_ARGUMENT: readonly [name: string, body: string][] = [
  ["the closure passed as a callback", `var f = function () { throw "x"; };\nassert.throws("x", f);`],
  [
    "a read of the hoisted binding before its store",
    `assert(typeof f === "undefined", "u");\nvar f = function () { throw "x"; };\nassert.throws("x", f);`,
  ],
  ["a callback that does not throw", `var f = function () { void 0; };\nassert.throws("x", f);`],
];

const OTHER_USES: readonly [name: string, body: string][] = [
  ["a `name` read on the binding", `var f = function () { throw "x"; };\nassert(f.name === "f", "name");`],
  ["a property write on the binding", `var f = function () { throw "x"; };\nf.p = 1;\nassert(f.p === 1, "p");`],
  [
    "a direct call from a nested closure",
    `var f = function () { throw "x"; };\nassert.throws("x", function () { f(); });`,
  ],
  ["a top-level direct call", `var f = function () { throw "x"; };\nf();`],
  [
    "a reassigned binding",
    `var f = function () { throw "x"; };\nf = function () { throw "y"; };\nassert.throws("y", f);`,
  ],
];

it.each([...AS_ARGUMENT, ...OTHER_USES])(
  "%s",
  async (_name, body) => {
    const source = HARNESS + body + "\n";
    expect(await observe(await compile(source, OPTIONS))).toBe(node(source));
  },
  60_000,
);
