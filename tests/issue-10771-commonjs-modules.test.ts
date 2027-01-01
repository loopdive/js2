// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10771: the classes of a module that a bundler puts into a function are known as those at the top of a file are. */
import { build } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";
import { agrees, compiled, engineAnswerOf, programOf, run } from "./helpers/sealed-programs.js";
import { watFunctionNames, watFunction, watInstructionCount } from "./helpers/wat-functions.js";

const TIMEOUT = { timeout: 120_000 };

const FILES: Readonly<Record<string, string>> = {
  "./vec.js":
    "class Vec { constructor(x) { this.x = x; } plus(o) { return new Vec(this.x + o.x); } } exports.Vec = Vec;",
  "./big.js": `const { Vec } = require("./vec.js");
    class Big extends Vec { twice() { return new Pair(this, this).sum(); } }
    class Pair { constructor(a, b) { this.a = a; this.b = b; } sum() { return this.a.plus(this.b).x; } }
    module.exports = { make(n) { return new Big(n); } };`,
  "./count.js": `export class Step { constructor(by) { this.by = by; } get() { return this.by; } }
    export let total = 3;
    export function add(n) { total += n; return new Step(total); }`,
};

async function bundled(main: string, options: object): Promise<string> {
  const files = {
    name: "files",
    setup(builder: import("esbuild").PluginBuild): void {
      builder.onResolve({ filter: /^\.\// }, ({ path }) => ({ path, namespace: "files" }));
      builder.onLoad({ filter: /.*/, namespace: "files" }, ({ path }) => ({ contents: FILES[path]!, loader: "js" }));
    },
  };
  const { outputFiles } = await build({
    stdin: { contents: main },
    bundle: true,
    write: false,
    format: "iife",
    plugins: [files],
    ...options,
  });
  return outputFiles![0]!.text;
}

const BUNDLES: readonly (readonly [what: string, main: string, structs: number])[] = [
  ["a class", 'const { Vec } = require("./vec.js"); see(new Vec(2).plus(new Vec(3)).x);', 1],
  ["classes that use each other", 'const { make } = require("./big.js"); see(make(3).twice());', 3],
  ["an ECMAScript module", 'const { add } = require("./count.js"); see(add(3).get()); see(add(4).get());', 1],
  [
    "both kinds",
    'import { add, total } from "./count.js"; import { Vec } from "./vec.js"; see(add(3).get() + total); see(new Vec(2).plus(new Vec(3)).x);',
    2,
  ],
];

describe("#10771 a bundle of esbuild", TIMEOUT, () => {
  it.each(BUNDLES)("has structs for %s", async (_, main, structs) => {
    for (const options of [{}, { minify: true }, { format: "esm" }]) {
      const source = programOf(await bundled(main, options));
      for (const target of ["standalone", "linear"]) {
        const { answer, sealed } = await run(source, "real", { target });
        expect(answer).toBe(engineAnswerOf(source));
        expect(sealed).toHaveLength(structs);
      }
    }
  });
});

/** The helpers that esbuild has had: a module that throws runs once, or again when it is asked for again. */
const NAMES = "var names = Object.getOwnPropertyNames;";
const ONCE = `${NAMES} var cjs = (cb, mod) => function __require() { return mod || (0, cb[names(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports; };`;
const AGAIN = `${NAMES} var cjs = (cb, mod) => function __require() { try { return mod || (0, cb[names(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports; } catch (e) { throw mod = 0, e; } };`;
const SHORT = "var cjs = (run, mod) => () => (mod || run((mod = { exports: {} }).exports, mod), mod.exports);";
const INIT = "var init = (fn, res) => () => (fn && (res = fn(fn = 0)), res);";

/** A module that counts its runs in a variable and in the fields of a class. */
const COUNTED = `var n = 0; var Item = class { constructor() { this.n = ++n; } next() { return new Item(); } };
  runs += 1; exports.next = function () { return new Item().next().n; };`;

const PROGRAMS: readonly (readonly [what: string, code: string])[] = [
  ["is asked for twice", `var load = cjs({ "a"(exports) { ${COUNTED} } }); see(load().next()); see(load().next());`],
  [
    "throws at first",
    `var load = cjs({ "a"(exports) { ${COUNTED} if (runs < 3) { kept = exports.next; throw runs; } } }); var kept;
     for (var i = 0; i < 3; i++) try { see(load().next()); if (kept) see(kept()); } catch (e) { see("caught " + e); if (kept) see(kept()); }
     see(load().next());`,
  ],
  [
    "is in a literal for two modules",
    `var code = { "a"(exports) { ${COUNTED} } }; var one = cjs(code), two = cjs(code); see(one().next()); see(two().next()); see(one().next());`,
  ],
  [
    "is loaded in a loop",
    `var all = []; for (var i = 0; i < 3; i++) all.push(cjs({ "a"(exports) { ${COUNTED} } })); all.forEach(function (load) { see(load().next()); see(load().next()); });`,
  ],
  [
    "is wrapped by a function that runs twice",
    `function wrap() { return cjs({ "a"(exports) { ${COUNTED} } }); } var one = wrap(), two = wrap(); see(one().next()); see(two().next()); see(one().next());`,
  ],
  [
    "is called by other code too",
    `var code = { "a"(exports) { ${COUNTED} } }; var load = cjs(code); see(load().next()); var own = {}; code.a(own); see(own.next()); see(load().next());`,
  ],
  [
    "is taken out of its literal",
    `var code = { "a"(exports) { ${COUNTED} } }; var load = cjs(code); var taken = code[Object.keys(code)[0]]; var own = {}; taken(own); see(own.next()); see(load().next());`,
  ],
  [
    "is replaced before it runs",
    `var code = { "a"(exports) { ${COUNTED} } }; var load = cjs(code); code.a = function (exports) { exports.next = function () { return "other"; }; }; see(load().next());`,
  ],
  [
    "comes from a getter",
    `var load = cjs({ get "a"() { runs += 10; return function (exports) { ${COUNTED} }; } }); see(load().next()); see(load().next());`,
  ],
  [
    "comes from a getter that asks for it",
    `var load, depth = 0; var body = function (exports) { ${COUNTED} }; load = cjs({ get "a"() { if (depth++ < 2) see(typeof load()); return body; } }); see(load().next()); see(load().next());`,
  ],
  [
    "asks for itself",
    `var load = cjs({ "a"(exports) { see(typeof load().next); ${COUNTED} see(load().next()); } }); see(load().next());`,
  ],
  [
    "asks for one that asks for it",
    `var a = cjs({ "a"(exports) { var other = b(); var A = class { constructor() { this.v = 1; } }; exports.make = function () { return new A(); }; exports.other = other; } });
     var b = cjs({ "b"(exports) { var first = a(); var B = class { constructor() { this.v = typeof first.make; } }; exports.make = function () { return new B(); }; exports.late = function () { return first.make().v; }; see(new B().v); } });
     see(a().make().v); see(a().other.make().v); see(b().late());`,
  ],
  [
    "hands a function out before its class is there",
    `var early; var load = cjs({ "a"(exports) { early = function () { return new Late().v; }; try { early(); } catch (e) { see(e instanceof TypeError); } var Late = class { constructor() { this.v = 5; } }; exports.next = early; ${"runs += 1;"} } });
     see(load().next()); see(early());`,
  ],
  [
    "has code in a text",
    `var load = cjs({ "a"(exports) { ${COUNTED} exports.next = eval("(function () { return new Item().n + n; })"); } }); see(load().next()); see(load().next());`,
  ],
  [
    "gets its state from the caller",
    `var load = cjs({ "a"(exports) { ${COUNTED} } }, { exports: { next() { return "given"; } } }); see(load().next());`,
  ],
  [
    "counts with what its first run found",
    `var load = cjs({ "a"(exports) { var words = "a b c".split(" "); var size = words.length, seen = 0; var Item = class { constructor(v) { this.v = v; } };
       exports.add = function (list) { seen += list.length; return new Item(seen + size).v; }; } });
     see(load().add([1, 2])); see(load().add("x y".split(" ")));`,
  ],
  ["is a generator", `var load = cjs({ *"a"(exports) { ${COUNTED} yield 1; } }); see(typeof load().next); see(runs);`],
];

/** What the program prints until an exception ends it. */
async function printedBy(source: string): Promise<readonly string[]> {
  const { success, binary } = await compile(source, {
    fileName: "module.js",
    allowJs: true,
    target: "wasi",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(success).toBe(true);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const { instance } = await instantiateOnWasi(binary as BufferSource);
    expect(() => (instance.exports._start as () => void)()).toThrow();
    return log.mock.calls.map(([line]) => String(line));
  } finally {
    log.mockRestore();
  }
}

const RUN = "run((mod = { exports: {} }).exports, mod)";

/** Helpers that run other code after they have looked at their state, and before they change it. */
const BETWEEN: readonly (readonly [what: string, helper: string])[] = [
  ["calls a function first", `mod || (before(), ${RUN})`],
  ["passes the call on", `mod || two(before(), ${RUN})`],
  ["puts it into an array", `mod || [before(), ${RUN}]`],
  ["puts it into a text", `mod || \`\${box}\${${RUN}}\``],
  ["asks for more", `mod || (box.go && ${RUN})`],
];

describe("#10771 the code of a module that", TIMEOUT, () => {
  it.each(PROGRAMS)("%s", async (_, code) => {
    for (const helper of [ONCE, AGAIN]) await agrees(programOf(`${helper} var runs = 0; ${code} see(runs);`));
  });
  it("runs with the helper of a minifier", async () => {
    await agrees(
      programOf(`${SHORT} var runs = 0; var load = cjs((exports) => { ${COUNTED} }); see(load().next()); see(load().next()); see(runs);
        var again = (exports) => { ${COUNTED} }; var one = cjs(again), two = cjs(again); see(one().next()); see(two().next()); see(one().next()); see(runs);`),
    );
  });
  it.each(BETWEEN)("runs twice, since the helper %s", async (_, helper) => {
    await agrees(
      programOf(`var runs = 0, kept, depth = 0; function before() { if (depth++ < 1) kept = load(); return ""; } function two(a, b) { return b; }
        var box = { get go() { before(); return true; }, toString: before };
        var cjs = (run, mod) => () => (${helper}, mod.exports);
        var load = cjs((exports) => { see(typeof n); ${COUNTED} });
        var last = load(); see(last.next()); see(kept.next()); see(last.next()); see(kept.next()); see(runs);`),
    );
  });
  it("runs again while its exception ends the program", async () => {
    const MODULE = `{ "a"(exports) { console.log("run " + typeof n); var n = 0; var Item = class { constructor() { this.n = ++n; } };
      exports.next = function () { return new Item().n; }; if (runs++ < 1) throw new Error("first"); } }`;
    const REPORTS = AGAIN.replace("throw mod = 0, e", "throw mod = 0, report(e)");
    for (const ends of [
      `${AGAIN} var load = cjs(${MODULE}); try { load(); } catch (e) { throw new Error("item " + load().next() + load().next()); }`,
      `${REPORTS} function report(e) { return new Error(e.message + load().next()); } var load = cjs(${MODULE}); load();`,
    ])
      expect(await printedBy(`var runs = 0; ${ends}`)).toEqual(["run undefined", "run undefined"]);
  });
  it("is an ECMAScript module", async () => {
    await agrees(
      programOf(`${INIT} var runs = 0; var Item, n; var load = init(() => { n = 0; Item = class { constructor() { this.n = ++n; } }; runs += 1; });
        load(); see(new Item().n); load(); see(new Item().n); see(runs);
        var twice = () => { runs += 1; var own = class { constructor() { this.n = runs; } }; return new own().n; }; var a = init(twice), b = init(twice); see(a()); see(b()); see(a());`),
    );
  });
});

describe("#10771 a class that only its parents give code", TIMEOUT, () => {
  const PARENTS = `class Vec { constructor(x, y = 7) { this.x = x; this.y = y; } who() { return "Vec"; } }
    class Failing { constructor(v) { this.v = v; if (v < 0) throw new Error("negative"); } }
    class Empty {} class Child extends Empty { one() { return 1; } }`;
  it.each([
    ["one parent", "class Big extends Vec { sum() { return this.x + this.y; } }", "new Big(3).sum()", ["Big", "Vec"]],
    [
      "parents without code",
      "class Big extends Vec {} class Bigger extends Big { who() { return 'Bigger' + super.who() + (this instanceof Big); } }",
      "new Bigger(1).who() + new Bigger(1, undefined).y",
      ["Bigger", "Vec"],
    ],
    [
      "a parent with fields",
      "class Field extends Vec { z = this.x + 1; } class Last extends Field { sum() { return this.z + this.x; } }",
      "new Last(5).sum() + new Last(1).z",
      ["Last"],
    ],
    [
      "a parent that throws",
      "class Heir extends Failing { get twice() { return 2 * this.v; } } function make(v) { try { return new Heir(v).twice; } catch (e) { return e.message; } }",
      "make(4) + make(-1)",
      ["Heir"],
    ],
    [
      "a class above that has code",
      "class Grown extends Child { constructor() { super(); this.g = 3; } } class Late extends Grown {}",
      "new Late().g + new Late().one()",
      ["Late"],
    ],
    ["no code at all", "class Big extends Child {}", "new Big().one()", ["Big"]],
    [
      "a parent that reads new.target",
      "class Target { constructor() { this.t = new.target.name; } } class Hit extends Target {}",
      "new Hit().t",
      [],
    ],
    [
      "a parent that reads its arguments",
      "class Args { constructor() { this.n = arguments.length; } } class More extends Args {}",
      "new More(1, 2, 3).n",
      [],
    ],
  ])("as a struct: %s", async (_, classes, use, structs) => {
    const source = `${PARENTS} ${classes} var vec = new Vec(1); function test() { return String(${use}) + vec.x; }`;
    for (const target of ["standalone", "linear"]) {
      const { answer, sealed } = await run(source, "real", { target });
      expect(answer).toBe(engineAnswerOf(source));
      expect(sealed).toEqual([...new Set([...structs, "Vec"])].sort());
    }
  });
});

/** A module with these statements, and what the code after it does with the module's exports. */
const moduleWith = (code: string, then: string): string =>
  programOf(`${ONCE} var load = cjs({ "a"(exports) { ${code} } }); ${then}`);

const GO = "go() { while (this.i < this.end) this.step(); return this.i; }";
const STEP = "step() { this.i = this.i + 1; }";
const START = "constructor(end) { this.end = end; this.i = 0; }";

/** How many instructions the method \`go\` has for the program's only call of it. */
async function sizeOfGo(source: string): Promise<number> {
  const { wat } = await compiled(source, "real", { emitWat: true });
  const names = watFunctionNames(wat).filter((name) => /^(P|<anonymous-class>)_go(__of_call_\d+)?$/.test(name));
  return watInstructionCount(watFunction(wat, names.at(-1)!));
}

describe("#10771 the methods of a class in a module", TIMEOUT, () => {
  it.each([
    ["its own", `var P = class { ${START} ${STEP} ${GO} };`],
    ["those of its parent", `var Base = class { ${START} ${STEP} }; var P = class extends Base { ${GO} };`],
  ])("are there for every call: %s", async (_, classes) => {
    const wrapped = moduleWith(`${classes} exports.P = P;`, "var { P } = load(); see(new P(9).go());");
    await agrees(wrapped);
    expect(await sizeOfGo(wrapped)).toBe(await sizeOfGo(programOf(`${classes} see(new P(9).go());`)));
  });
  const KNOWN = `var P = class { ${START} ${STEP} ${GO} }; exports.P = P; exports.go = function () { return new P(3).go(); };`;
  const TRIES = "function tries(f) { try { return f(); } catch (e) { return e instanceof TypeError; } }";
  it.each([
    [
      "one that is replaced",
      KNOWN,
      "see(load().go()); load().P.prototype.step = function () { this.i = 7; }; see(load().go());",
    ],
    ["one that is deleted", KNOWN, "see(load().go()); delete load().P.prototype.step; see(tries(load().go));"],
    [
      "one that comes later",
      `var P = class { ${START} ${GO} }; exports.go = function () { return new P(3).go(); }; exports.add = function () { P.prototype.step = function () { this.i += 2; }; };`,
      "see(tries(load().go)); load().add(); see(load().go());",
    ],
    [
      "one that comes after the first instance",
      `var P = class { ${START} ${GO} }; var first = new P(3); exports.early = tries(function () { return first.go(); }); P.prototype.step = function () { this.i += 2; }; exports.late = first.go();`,
      "see(load().early); see(load().late);",
    ],
    [
      "those of a function",
      `function P(end) { this.end = end; this.i = 0; } var first = new P(2); exports.early = tries(function () { return first.go(); });
       P.prototype.step = function () { this.i++; }; P.prototype.go = function () { while (this.i < this.end) this.step(); return this.i; }; exports.late = first.go() + new P(5).go();`,
      "see(load().early); see(load().late);",
    ],
    [
      "those of a function that gets a prototype later",
      `function P(end) { this.end = end; this.i = 0; } var first = new P(2); P.prototype = { step() { this.i++; }, go() { this.step(); return this.i; } };
       exports.early = tries(function () { return first.go(); }); exports.late = new P(5).go();`,
      "see(load().early); see(load().late);",
    ],
    [
      "instances from its static parts",
      `var P = class P { ${START} ${STEP} static first = new P(4).go(); ${GO} static { exports.block = new P(2).go(); } static third = P.first + new P(1).go(); }; exports.sum = P.first + P.third;`,
      "see(load().block); see(load().sum);",
    ],
    [
      "instances while a second class of the place is made",
      `var last; var make = function (n) { return last = class P { ${START} [(n && see(new last(n).go()), "step")]() { this.i += 1; } ${GO} }; }; make(0); exports.sum = new (make(3))(5).go();`,
      "see(load().sum);",
    ],
    [
      "one under the name of a field",
      `var P = class { ${START} ${GO} step() { this.i++; if (this.i > 1) this.step = function () { this.i += 10; }; } }; exports.sum = new P(20).go();`,
      "see(load().sum);",
    ],
  ])("keep their meaning: %s", async (_, code, then) => {
    await agrees(moduleWith(code, `${then}`).replace("var out", `${TRIES} var out`));
  });
});
