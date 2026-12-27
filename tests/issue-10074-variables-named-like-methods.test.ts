// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10074) A variable named `keys` reads no `Array.prototype.keys`: the program does not hold the method for it, unless
 * the name can reach an object as a key. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
  seen,
} from "./helpers/number-programs.js";

const NAMES = ["at", "keys", "values", "map", "fill", "sort", "from", "shift", "push", "slice", "find", "exec"];
/** Each use of a variable that is no member of anything. */
const USES: Readonly<Record<string, (name: string) => NumberProgram>> = {
  "a constant of a function": (name) => ["", `const ${name} = 3; return ${name} * 2;`],
  "a parameter": (name) => [`function f(${name}, b = ${name}) { return ${name} + b; }`, "return f(4);"],
  "a variable of the module that is written": (name) => [
    `let ${name} = 1;`,
    `${name} += 2; ${name}++; return ${name};`,
  ],
  "a counter": (name) => ["", `let s = 0; for (let ${name} = 0; ${name} < 5; ${name}++) s += ${name}; return s;`],
  "a typed array": (name) => [
    `const ${name} = new Int32Array(4);`,
    `for (let i = 0; i < 4; i++) ${name}[i] = i * 3; return ${name}[2] + ${name}.length;`,
  ],
  "a function that is called": (name) => [`function ${name}(a) { return a + 1; }`, `return ${name}(4);`],
};

/** The name reaches an object as a key, and the method must be there. */
const REACHED: Readonly<Record<string, NumberProgram>> = {
  "a key of a literal": seen("", "const at = 1; for (const k in { at }) out.push([5, 6][k](1));"),
  "a key of a pattern": seen(
    "",
    "const { at, map: other } = [5, 6]; out.push(at.call([7, 8], 1), other.call([1], (x) => x + 1));",
  ),
  "a key of a parameter's pattern": seen("function f({ at }) { return at.call([7, 8], 1); }", "out.push(f([1]));"),
  "a key with a function as default": seen(
    "function f({ at = () => 1 }) { return at.call([7, 8], 1); }",
    'const { split = () => 1 } = "x"; out.push(f([1]), split.call("a-b", "-").length);',
  ),
  "a key of an assignment's pattern": seen("let at;", "({ at } = [5, 6]); out.push(at.call([7, 8], 1));"),
  "the name of a function": seen("function at() {}", "out.push([5, 6][at.name](1));"),
  "the name an arrow gets": seen("const at = () => 1;", "out.push([5, 6][at.name](1));"),
  "the name an assigned function gets": seen("let at; at = function () {};", "out.push([5, 6][at.name](1));"),
  "the name a default gets": seen("function f(at = () => 1) { return at.name; }", "out.push([5, 6][f()](1));"),
  "the name a default in an array pattern gets": seen("const [at = () => 1] = [];", "out.push([5, 6][at.name](1));"),
  "the name of a class": seen("class at {}", "out.push([5, 6][at.name](1));"),
  "the name a class gets": seen("const at = class {};", "out.push([5, 6][at.name](1));"),
  "a key of a string beside the variable": seen("const at = 1;", 'const k = "at"; out.push(at, [5, 6][k](1));'),
  "a member beside the variable": seen("const at = 1;", "out.push(at, [5, 6].at(at));"),
  "an own member of the same name": seen(
    "const at = 1;",
    "const o = { at: 7 }; out.push(o.at + at, o[Object.keys(o)[0]]);",
  ),
  "a variable named `Reflect`": seen("const Reflect = { ownKeys: 3 };", "out.push(Reflect.ownKeys, [5].at(0));"),
};

describe.each(["wasmgc", "linear"] as const)("variables named like methods on %s", (backend) => {
  it.each(Object.entries(USES))("%s is as small as under another name", async (_name, use) => {
    const source = (name: string) => numberProgramSource(use(name));
    const plain = await buildNumberProgram(source("total"), backend);
    for (const name of NAMES) {
      const { bytes, value } = await buildNumberProgram(source(name), backend);
      expect([name, value, Math.abs(bytes - plain.bytes) < 64]).toEqual([name, plain.value, true]);
    }
    expect(plain.value).toBe(expectedNumber(source("at")));
  });
  it.each(Object.entries(REACHED))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});

/** Each module exports a variable `at` whose name is a key of the module's namespace object. */
const EXPORTS: Readonly<Record<string, string>> = {
  "a constant": "export const at = 1;",
  "a variable": "export let at = 1;",
  "a name in a pattern": "export const { x: at } = { x: 1 };",
  "a name in a list": "const at = 1; export { at };",
};

describe("exported variables", () => {
  it.each(Object.entries(EXPORTS))("%s", async (_name, exporting) => {
    const reading =
      'import * as ns from "./a.mjs"; let r = 0; for (const k of Object.keys(ns)) r += [5, 6][k](1); if (r !== 6) throw r;';
    const result = await compileMultiAfterRpc({ "entry.mjs": reading, "a.mjs": exporting }, "entry.mjs", {
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      target: "standalone",
      optimize: false,
      fileName: "entry.mjs",
      allowJs: true,
      skipSemanticDiagnostics: true,
      moduleGoal: true,
    });
    expect(result.errors).toEqual([]);
    expect(() => instantiatePreparedArtifact(result)).not.toThrow();
  });
});
