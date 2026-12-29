// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compileMulti } from "../src/index.js";
import { instantiateProject } from "./helpers/instantiate-project.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { runProgram } from "./helpers/prepared-program-answers.js";

// Like Zod's string checks, forward a rest array to a namespace member re-exported under another name.
const driver = typedEntryProgram(
  `import * as checks from "./checks.mjs";
   import { pair } from "./api.mjs";
   const schema = { min(...args) { return checks.minLength(...args); } };
   export function run() {
     const xs = [7, 8];
     checks.save(...xs);
     return schema.min(2) + schema.min(3, 4) + checks.saved + pair(...xs) + checks.other(...[4]);
   }`,
  [{ name: "run", arity: 0 }],
);
const files = {
  ...driver.files,
  "checks.mjs": `export { _minLength as minLength } from "./api.mjs";
    export { other } from "./typed.ts";
    export let saved = 0;
    export function save(a, b) { saved = 10 * a + b; }`,
  "typed.ts": "type i32 = number; export function other(n: i32): i32 { return n; }",
  "api.mjs": `import { scale } from "./scale.mjs";
    export function _minLength(a, b = 2) { return scale(a) + b; }
    export function pair(a, b) { return scale(a) + b; }`,
  "scale.mjs": "export function scale(n) { return n * 10; }",
};

describe("#8620 spread through module bindings", { timeout: 240_000 }, () => {
  it.each(["standalone", "linear"] as const)("executes the same module graph on both entries (%s)", async (target) => {
    const expected = 22 + 34 + 78 + 78 + 4;
    const program = { entry: driver.entry, files };
    expect((await runProgram(program, ["run"], { target })).values).toEqual([expected]);
    const result = await compileMulti({ ...files }, driver.entry, { target, allowJs: true, ir: true });
    const { instance } = await instantiateProject(result);
    expect((instance.exports.run as () => number)()).toBe(expected);
  });

  it("calls an anonymous default with and without a namespace reference", async () => {
    await modulesAgreeWithNode({
      "api.mjs": "export default function(a, b) { return a * 10 + b; }",
      "entry.mjs": `import f, * as ns from "./api.mjs";
        function run(xs) { return f(...xs) + ":" + ns.default(...xs) + ":" + ns.default(...[3, 4]); }
        var out = run([1, 2]);`,
    });
  });

  it("preserves argument order, abrupt completion and the receiver of a rewritten function", async () => {
    await modulesAgreeWithNode({
      "api.mjs": `export let count = 0; export function sum(x, y, z) { count++; return x + y + z; }`,
      "lib.mjs": `export function read(receiver, n) { return this === receiver ? n + 1 : 0; }
        export function replace() { read = function(receiver, n) { return this === receiver ? n - 1 : 0; }; }`,
      "entry.mjs": `import * as api from "./api.mjs"; import * as lib from "./lib.mjs";
        const log = [], xs = [2];
        function mark(x) { log.push(String(x)); return x; }
        var out = api.sum(mark(1), ...mark(xs), mark(3)) + ":" + log.join();
        try { api.sum(...null); } catch (e) { out += e.name; }
        out += api.count + ":" + lib.read(lib, ...xs);
        lib.replace(); out += ":" + lib.read(lib, ...xs);`,
    });
  });
});
