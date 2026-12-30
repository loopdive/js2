// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8855) A source without top-level code has an initializer where it makes function values or installs the realm's
// built-in caller. Each program is modules of functions alone, behind a typed entry that only calls `run`.
import { expect, it } from "vitest";
import { idleInitializers } from "../src/ir/prepared-program/startup-prologues.js";
import { ts } from "../src/ts-api.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import type { CompileResult } from "../src/index.js";
import { compile, compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

async function compileFiles(files: Readonly<Record<string, string>>): Promise<CompileResult> {
  const typed = typedEntryProgram(files["m.js"]!, [{ name: "run", arity: 0 }], "m.js");
  const options = { ...preparedOptions(), fileName: typed.entry, skipSemanticDiagnostics: true };
  const result = await compileMulti({ ...files, ...typed.files }, typed.entry, options);
  expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
  return result;
}

const compiled = async (files: Readonly<Record<string, string>>) => complete(await compileFiles(files));

function complete(result: CompileResult): CompileResult {
  expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  return result;
}

const answerOf = (result: CompileResult): number =>
  (instantiatePreparedArtifact(result).instance.exports.run as () => number)();

const run = async (files: Readonly<Record<string, string>>): Promise<number> => answerOf(await compiled(files));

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
  [
    "(#9123) a module's tagged template, beside one that runs code",
    {
      "a.js": "export function g(tag) { return tag`x`; }",
      "b.js": "export var n = [1, 2];",
      "m.js": `import { g } from './a.js'; import { n } from './b.js'; function h(tag) { return tag\`x\`; }
        export function run() {
          var same = function (s) { return s; };
          return (g(same) === g(same) ? 1 : 0) + (h(same) === h(same) ? 2 : 0) + (g(same) === h(same) ? 4 : 0) + n.length * 8;
        }`,
    },
    19,
  ],
])("%s", async (_label, files, answer) => expect(await run(files)).toBe(answer), SLOW);

const LIBRARY = `const realm = globalThis;
class Box { constructor(n) { this.n = n; } }
const Tools = { box: (n) => new Box(n), add(a, b) { return a + b; } };
Object.defineProperty(realm, "Tools", { value: Tools, writable: true, enumerable: false, configurable: true });
export {};`;

// (#8373) The library runs code before the module of functions alone, and is analysed as a program of its own.
it.each([
  ["needs no initializer", "export function run(): number { return Tools.box(4).n; }", 4],
  ["calls its method with a spread", "export function run(): number { return Tools.add(...[1, 2]); }", 3],
  [
    "makes its own function value",
    "function g() { return 'xy'; } export function run(): number { return Tools.add('banana'.replace(/a/g, g).length, 1); }",
    10,
  ],
])(
  "a module of functions alone behind a realm library %s",
  async (_label, source, answer) => {
    const library = { name: "tools", globals: ["Tools"], members: [] };
    const realmLibraries = [{ library, kind: "source" as const, text: LIBRARY }];
    const options = { ...preparedOptions(), fileName: "m.ts", skipSemanticDiagnostics: true, realmLibraries };
    expect(answerOf(complete(await compile(source, options)))).toBe(answer);
  },
  SLOW,
);

it("a module of a class and a function", async () => {
  const source = "class C { m() { return 1; } } export function run() { return new C().m(); }";
  expect(await run({ "m.js": source })).toBe(1);
});

// With the realm's built-in caller functions are values, so a call by name installs the receiver that `k` reads.
const CALLER = "export function each(s) { return s.map(Math.abs); }";

it.each<[string, Readonly<Record<string, string>>]>([
  [
    "that reads `this`",
    {
      "m.js": `function k() { return this; } ${CALLER} export function run() { return k() === undefined ? each([-2])[0] : 0; }`,
    },
  ],
  [
    "whose arrow reads `this`",
    {
      "m.js": `function k() { return (() => this)(); } ${CALLER} export function run() { return k() === undefined ? 2 : 0; }`,
    },
  ],
  [
    "of another module, beside top-level code",
    {
      "k.js": "export function k() { return this; }",
      "m.js": `import { k } from './k.js'; var q = [2]; ${CALLER} export function run() { return k() === undefined ? q[0] : 0; }`,
    },
  ],
])("a function %s, called by name", async (_label, files) => expect(await run(files)).toBe(2), SLOW);

it(
  "a module of functions alone that only `import()` loads makes its function values",
  () =>
    modulesPrintAsNode({
      "deferred.mjs": `import { twice } from "./leaf.mjs";
        function double(x) { return x * 2; }
        export function all(list) { return list.map(double).map(Math.abs).map(twice).join(); }`,
      "leaf.mjs": `export function twice(x) { return x + "" + x; }`,
      "entry.mjs": `import("./deferred.mjs").then((ns) => console.log(ns.all([1, -2]), ns.all === ns.all, Object.keys(ns).join()));`,
    }),
  SLOW,
);

it("a program that needs neither has no initializer", async () => {
  const { binary } = await compiled({ "m.js": "export function run() { return 2; }" });
  expect(binary.length).toBeLessThan(1000);
});

it("drops only provisional initializers with no homes and leaves an undecided entry to the full survey", () => {
  const file = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const entry = file("entry.js", "run();");
  const direct = file("direct.js", "export function run() { return 1; }");
  const namespace = file("space.js", "export function held() { return 2; }");
  const tagged = file("tag.js", "export function read() { return tag`text`; }");
  const declaration = tagged.statements.find(ts.isFunctionDeclaration)!;
  const site = declaration.body!.statements.find(ts.isReturnStatement)!.expression!;
  if (!ts.isTaggedTemplateExpression(site)) throw new Error("missing template site");
  const initializedWithoutCode = new Set([direct, namespace, tagged]);
  const check = idleInitializers(entry, { initializedWithoutCode })!;
  expect(check({ declarationValues: [namespace], homeSites: [site] })).toEqual({
    kind: "idle-initializers",
    sources: [direct],
  });
  expect(check({ declarationValues: [namespace, direct], homeSites: [site] })).toBeUndefined();
  expect(idleInitializers(direct, { initializedWithoutCode })).toBeUndefined();
  expect(idleInitializers(entry, { initializedWithoutCode: new Set() })).toBeUndefined();
});

it(
  "keeps a template site and a captured declaration beside a module with only direct calls",
  async () => {
    await modulesPrintAsNode({
      "direct.mjs": "export function add(x) { return x + 1; }",
      "captured.mjs": "function twice(x) { return 2 * x; } export function get() { return twice; }",
      "tagged.mjs": "function id(strings) { return strings; } export function site() { return id`ok`; }",
      "entry.mjs": `import { add } from "./direct.mjs";
      import { get } from "./captured.mjs";
      import { site } from "./tagged.mjs";
      console.log(get() === get(), get()(add(3)), site() === site(), site()[0]);`,
    });
  },
  SLOW,
);
