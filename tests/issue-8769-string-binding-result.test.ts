// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8769 — a top-level string `let`/`const` has a dynamic global on the Prepared path, and every question about the
// binding says so: a function whose result is that value answers a dynamic value too.
import { expect, it } from "vitest";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 120_000;

it.each([
  ["a const", 'const U = "abc"; function f() { return U; } var out = f();'],
  ["a let written later", 'let U = "abc"; function f() { return U; } U += "d"; var out = f() + f().length;'],
  ["a sum", 'const U = "abc"; function f() { return U + "d"; } var out = f();'],
  ["one arm of a conditional", 'const U = "abc"; function f(c) { return c ? U : "q"; } var out = f(1) + f(0);'],
  ["a local that takes it", 'const U = "abc"; function f() { let s = U; return s; } var out = f();'],
  ["a const of another const", 'const U = "abc"; const V = U; function f() { return V; } var out = f();'],
])("a function returns %s", async (_, body) => agreesWithNode(body), SLOW);

it.each([
  ["a module's own", {}, `const U = "abc"; export function f() { return U + 1; }`, "f()", "abc1"],
  ["another startup script's", { "a.js": `const U = "abc";` }, `import "./a.js";`, `U + "d"`, "abcd"],
  ["two scripts' own", { "a.js": `const U = "abc"; U + 1;` }, `const V = "v";`, `V + "d"`, "vd"],
  [
    "a function's of another script",
    { "a.js": `let U = "abc"; function f() { return U; } if (f() !== "abc") throw 12;` },
    `import "./a.js";`,
    `"ran"`,
    "ran",
  ],
  [
    "an imported",
    { "a.js": `export let U = "abc"; export function add() { U += "d"; }` },
    `import { U, add } from "./a.js"; add();`,
    "U",
    "abcd",
  ],
])(
  "%s string binding is read across sources",
  async (_, others, entry, read, expected) => {
    const run = async (out: string) => {
      const result = await compileMulti(
        { ...others, "main.js": `${entry} if (${read} !== "${out}") throw 11;` },
        "main.js",
        { ...runnerOptions(), scriptGoal: undefined, inferModuleStrictArguments: undefined, fileName: undefined },
      );
      expect(requiredPreparedEmission(result), result.errors.map(({ message }) => message).join("\n")).toBeDefined();
      return instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
    };
    (await run(expected))();
    expect(await run("wrong")).toThrow(WebAssembly.Exception);
  },
  SLOW,
);
