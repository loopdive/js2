// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8855) A source without top-level code has an initializer where it makes function values or installs the realm's
// built-in caller. Each program is modules of functions alone, behind a typed entry that only calls `run`.
import { expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

async function compiled(files: Readonly<Record<string, string>>) {
  const typed = typedEntryProgram(files["m.js"]!, [{ name: "run", arity: 0 }], "m.js");
  const options = { ...preparedOptions(), fileName: typed.entry, skipSemanticDiagnostics: true };
  const result = await compileMulti({ ...files, ...typed.files }, typed.entry, options);
  expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  return result;
}

const run = async (files: Readonly<Record<string, string>>): Promise<number> =>
  (instantiatePreparedArtifact(await compiled(files)).instance.exports.run as () => number)();

it.each([
  ["a function replacement", "return 'banana'.replace(/a/g, function (c) { return c + 'xy'; }).length;"],
  [
    "a replacement with captures",
    "var g = function (m, a, n) { return n + a; }; return 'banana'.replace(/(a)(n)/, g).charCodeAt(1);",
  ],
  ["RegExp.prototype[Symbol.replace]", "return /a/g[Symbol.replace]('banana', function () { return 'xy'; }).length;"],
  ["a spread method call", "var o = { g(a, b) { return arguments.length; } }; return o.g(...[1, 2]);"],
  [
    "apply with arguments",
    "var g = function () { return arguments.length; }; return (function () { return g.apply(this, arguments); })(1, 2, 3);",
  ],
  ["call", "var g = function (a, b) { return b; }; return g.call(null, 1, 2);"],
  ["bind", "var g = function (a, b) { return a - b; }; return g.bind(null, 9)(2);"],
  ["Reflect.apply", "return Reflect.apply(function (a, b) { return a - b; }, null, [9, 2]);"],
  ["Reflect.construct", "return Reflect.construct(function (a, b) { this.n = a - b; }, [9, 2]).n;"],
  ["a built-in as a callback", "return [1, 23].map(String).join('').length;"],
  ["JSON.parse", `return JSON.parse('{"a":7}').a;`],
])(
  "%s in a module of one function",
  async (_label, body) => {
    expect(await run({ "m.js": `export function run() { ${body} }` })).toBe(new Function(body)());
  },
  SLOW,
);

const REPLACED = "'banana'.replace(/a/g, g).length";

it.each<[string, Readonly<Record<string, string>>, number]>([
  [
    "a declaration of its own",
    { "m.js": `function g() { return 'xy'; } export function run() { return ${REPLACED}; }` },
    9,
  ],
  // The home was read before anything stored the function: each match gave way to "null".
  [
    "a declaration beside a bare var",
    { "m.js": `var x; function g() { return 'xy'; } export function run() { x = 1; return ${REPLACED}; }` },
    9,
  ],
  [
    "the caller beside a bare var",
    {
      "m.js":
        "var x; export function run() { x = 1; return 'banana'.replace(/a/g, function () { return 'xy'; }).length; }",
    },
    9,
  ],
  [
    "a written declaration",
    {
      "m.js": `function g() { return 'xy'; } export function run() { g = function () { return 'z'; }; return ${REPLACED}; }`,
    },
    6,
  ],
  [
    "a constructor and its prototype",
    {
      "m.js":
        "function P() { this.a = 1; } export function run() { P.prototype.b = function () { return 2; }; var p = new P(); return p.a + p.b() + (p.constructor === P ? 10 : 0); }",
    },
    13,
  ],
  [
    "another module's declaration",
    {
      "a.js": "export function g() { return 'xy'; }",
      "m.js": `import { g } from './a.js'; export function run() { return ${REPLACED}; }`,
    },
    9,
  ],
  [
    "another module's, beside one that runs code",
    {
      "a.js": "export function g() { return 'xy'; }",
      "b.js": "export var n = [1, 2];",
      "m.js": `import { g } from './a.js'; import { n } from './b.js'; export function run() { return ${REPLACED} + n.length; }`,
    },
    11,
  ],
])("%s", async (_label, files, answer) => expect(await run(files)).toBe(answer), SLOW);

it("a program that needs neither has no initializer", async () => {
  const { binary } = await compiled({ "m.js": "export function run() { return 2; }" });
  expect(binary.length).toBeLessThan(1000);
});
