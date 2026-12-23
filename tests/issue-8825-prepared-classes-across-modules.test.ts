// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8825 — on the Prepared whole-program path a class is a value in a program of several modules: exported in every form,
// imported, constructed, extended, tested with `instanceof` and read through a namespace. Its binding has a TDZ slot
// where a read may come before its statement, on an import cycle too, so such a read throws a ReferenceError as in Node.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
const nodeDir = mkdtempSync(join(tmpdir(), "issue-8825-"));
afterAll(() => rmSync(nodeDir, { recursive: true, force: true }));

type Files = Readonly<Record<string, string>>;

/** A driver whose `run()` answers a string, read back as its length and its code units. */
const DRIVER = `
let answer = "";
export function size() { answer = String(run()); return answer.length; }
export function unit(index) { return answer.charCodeAt(index); }
`;
/** `attempt(f)`: `f()`'s string, or the error it throws. */
const ATTEMPT = `function attempt(f) { try { return String(f()); } catch (e) { return e.name + ": " + e.message; } }\n`;

type Exports = { size(): number; unit(index: number): number };
const text = (exports: Exports): string =>
  Array.from({ length: exports.size() }, (_unit, index) => String.fromCharCode(exports.unit(index))).join("");

const READ = `import("./main.mjs").then((m) => {
  let text = "";
  for (let length = m.size(), index = 0; index < length; index++) text += String.fromCharCode(m.unit(index));
  process.stdout.write(text);
});`;

let programs = 0;
/** `run()` in a Node process of its own: this worker's loader rewrites a module's import and default export names. */
function nodeRun(files: Files): string {
  const dir = join(nodeDir, String(programs++));
  mkdirSync(dir);
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  return execFileSync(process.execPath, ["-e", READ], { cwd: dir, encoding: "utf8" });
}

const build = (files: Files) => {
  const { "main.mjs": driver, ...modules } = files;
  const entries = [
    { name: "size", arity: 0 },
    { name: "unit", arity: 1 },
  ] as const;
  const program = typedEntryProgram(driver!, entries);
  return compilePreparedBenchmark({ ...program, files: { ...program.files, ...modules } }, { target: "standalone" });
};

async function agreesWithNode(main: string, modules: Files): Promise<void> {
  const files = { ...modules, "main.mjs": ATTEMPT + main + DRIVER };
  const built = await build(files);
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
  const { instance } = await WebAssembly.instantiate(built.binary as BufferSource, {});
  (instance.exports.__module_init as (() => void) | undefined)?.();
  expect(text(instance.exports as unknown as Exports)).toBe(nodeRun(files));
}

async function refusal(main: string, modules: Files): Promise<string> {
  const built = await build({ ...modules, "main.mjs": main + DRIVER });
  return built.ok ? "built" : String(built.error);
}

const POINT = `export class Point {
  constructor(x) { this.x = x; }
  next() { return new Point(this.x + 1); }
  get double() { return this.x * 2; }
  static origin() { return new this(0); }
}
Point.unit = 7;
`;

describe("#8825 classes across modules on the Prepared path", () => {
  it.each<[string, string, Files]>([
    [
      "a named import: new, instanceof, statics, properties, [[Call]] and the class as a value",
      `import { Point } from "./a.mjs";
const make = (C, x) => new C(x);
export function run() {
  const p = new Point(3), { K = Point } = {};
  return [p.next().x, p.double, Point.origin() instanceof Point, Point.unit, Point.name, Point.length, typeof Point,
    p.constructor === Point, make(Point, 5).x, [Point].map((C) => new C(2).x)[0], new K(1).x, { Point }.Point === Point,
    {} instanceof Point, attempt(() => Point(1))].join();
}`,
      { "a.mjs": POINT },
    ],
    [
      "a namespace import's members",
      `import * as ns from "./a.mjs";
class Sub extends ns.Point {}
export function run() {
  return [new ns.Point(4).x, ns.Point.unit, new Sub(1) instanceof ns.Point, Sub.origin() instanceof Sub].join();
}`,
      { "a.mjs": POINT },
    ],
    [
      "every export form, with the name each gives the class",
      `import A from "./a.mjs"; import B from "./b.mjs"; import C, { Z } from "./c.mjs"; import D from "./d.mjs";
import { E, default as F } from "./e.mjs"; import G from "./f.mjs";
export function run() {
  return [A, B, C, D, E, F, G].map((K) => K.name + new K().tag()).join() + (C === Z) + (E === F) + (G === A) +
    attempt(() => B());
}`,
      {
        "a.mjs": `export default class A { tag() { return 1; } }`,
        "b.mjs": `export default class { tag() { return 2; } }`,
        "c.mjs": `export { C as default, C as Z }; class C { tag() { return 3; } }`,
        "d.mjs": `class D { tag() { return 4; } }\nexport default D;`,
        "e.mjs": `export { D as E, D as default } from "./e2.mjs"; export * from "./e2.mjs";`,
        "e2.mjs": `export class D { tag() { return 5; } }`,
        "f.mjs": `import A from "./a.mjs"; export default A;`,
      },
    ],
    [
      "extends across modules, three deep, and of Error",
      `import { A } from "./a.mjs"; import { C } from "./c.mjs"; import { Failure } from "./d.mjs";
export function run() {
  const a = new A();
  let caught;
  try { throw new Failure("m"); } catch (e) { caught = e; } finally { a.f = new C().c; }
  return [a.sum(), a.f, a instanceof C, A.make().a, Object.getPrototypeOf(Object.getPrototypeOf(A)) === C, String(caught),
    caught instanceof Failure, caught instanceof Error].join();
}`,
      {
        "a.mjs": `import { B } from "./b.mjs"; export class A extends B { constructor() { super(); this.a = 1; } }`,
        "b.mjs": `import { C } from "./c.mjs"; export class B extends C { constructor() { super(); this.b = 2; } }`,
        "c.mjs": `export class C { constructor() { this.c = 3; } sum() { return this.a + this.b + this.c; }
  static make() { return new this(); } }`,
        "d.mjs": `export class Failure extends Error { constructor(m) { super(m); this.name = "Failure"; } }`,
      },
    ],
    [
      "same names in several modules, a shadowing name, and a class no other module reads",
      `import { A } from "./a.mjs"; import { A as Other, make } from "./b.mjs";
class C { tag() { return "c"; } }
function shadow(A) { return A; }
export function run() {
  { const A = "s"; if (shadow(A) !== "s") return 0; }
  return new A().tag() + new Other().tag() + new C().tag() + make().tag() + make(2).n;
}`,
      {
        "a.mjs": `export class A { tag() { return "a"; } }`,
        "b.mjs": `export class A { tag() { return "b"; } }
class Hidden { constructor(n) { this.n = n; } tag() { return "h"; } }
class Unread { tag() {} }
export function make(n) { return new Hidden(n); }`,
      },
    ],
    [
      "nested classes and class expressions of an imported module",
      `import { counter, Named, Bound } from "./a.mjs";
export function run() {
  const A = counter(1), B = counter(2);
  return [new A().n(), new B().n(), A === B, new Named().self(), new Bound().self(), Named.name].join();
}`,
      {
        "a.mjs": `export function counter(n) { class Local { n() { return n; } } return Local; }
export const Named = class Inner { self() { return Inner.name; } };
export let Bound = class { self() { return Bound.name; } };`,
      },
    ],
    [
      "a definition's effects, in order, where the module holds nothing else that runs",
      `import { log } from "./a.mjs"; import { B } from "./b.mjs";
export function run() { return log.join() + new B().m() + B.s; }`,
      {
        "a.mjs": `export const log = [];`,
        "b.mjs": `import { log } from "./a.mjs";
class A extends (log.push("extends"), Object) {}
export class B { [(log.push("m"), "m")]() { return 1; } static get [(log.push("s"), "s")]() { return 2; } }`,
      },
    ],
  ])("%s", (_label, main, modules) => agreesWithNode(main, modules), SLOW);

  it.each<[string, string, Files]>([
    [
      "in its own module, from hoisted functions, typeof and its own heritage and keys",
      `import { log, Late } from "./a.mjs"; import { inHeritage } from "./b.mjs";
export function run() { return log.join("|") + new Late().constructor.name + inHeritage(); }`,
      {
        "a.mjs": `${ATTEMPT}export const log = [attempt(() => new Late()), attempt(() => typeof Late), attempt(read)];
function read() { return Late.name; }
export class Late {}
log.push(attempt(read));`,
        "b.mjs": `${ATTEMPT}let seen = attempt(define);
function define() { class Inner extends Outer {} return Inner.name; }
class Outer {}
export function inHeritage() { return seen + attempt(define); }`,
      },
    ],
    [
      "in a module that imports itself",
      `import { log } from "./a.mjs"; export function run() { return log.join("|"); }`,
      {
        "a.mjs": `import { A as Alias } from "./a.mjs";
${ATTEMPT}export const log = [attempt(() => new Alias())];
export class A {}
log.push(attempt(() => Alias.name));`,
      },
    ],
    ...(
      [
        ["a default", "class D {} export default D;"],
        ["an anonymous default", "export default class {}"],
      ] as const
    ).map(([label, declared]): [string, string, Files] => [
      `on an import cycle: by name, as a namespace's member and as ${label}`,
      `import { late } from "./z.mjs"; import { early } from "./a.mjs";
export function run() { return early() + "#" + late(); }`,
      {
        "a.mjs": `import D, { A } from "./z.mjs"; import * as ns from "./z.mjs";
${ATTEMPT}function uses() {
  return [() => new A().a(), () => typeof A, () => ({}) instanceof A, () => ns.A.name, () => new D().constructor.name,
    () => { class E extends A {} return E.name; }].map((use) => attempt(use)).join("|");
}
let seen = uses();
export function early() { return seen + "#" + uses(); }
export class B { b() { return "b" + A.name; } }`,
        "z.mjs": `import { B } from "./a.mjs";
export class A { a() { return "a"; } }
${declared}
export function late() { return new B().b(); }`,
      },
    ]),
    ...(
      [
        ["after", `import { b } from "./b.mjs"; import { L } from "./l.mjs"; import D from "./l.mjs";`],
        ["before", `import { L } from "./l.mjs"; import D from "./l.mjs"; import { b } from "./b.mjs";`],
      ] as const
    ).map(([place, imports]): [string, string, Files] => [
      `of a module that imports nothing, requested ${place} the reader`,
      `import { A } from "./z.mjs"; export function run() { return new A().m(); }`,
      {
        "z.mjs": `${imports} import * as ns from "./l.mjs";
export function named() { return new L().q(); }
export function other() { return ns.L.name + D.name; }
export class A { m() { return b(); } }`,
        "b.mjs": `import { named, other } from "./z.mjs";
${ATTEMPT}function uses() { return attempt(() => named()) + attempt(() => other()); }
const seen = uses();
export function b() { return seen + "|" + uses(); }`,
        "l.mjs": `export class L { q() { return 1; } }\nexport default class {}`,
      },
    ]),
    [
      "on a cycle whose modules run in another order than their names",
      `import { early } from "./a.mjs"; import "./z.mjs"; export function run() { return early(); }`,
      {
        "a.mjs": `import { seen } from "./z.mjs"; export class A {} export function early() { return seen + A.name; }`,
        "z.mjs": `import { A } from "./a.mjs"; ${ATTEMPT}export const seen = attempt(() => A.name);`,
      },
    ],
  ])("throws a ReferenceError for an early read %s", (_label, main, modules) => agreesWithNode(main, modules), SLOW);

  it.each<[string, string, Files, string]>([
    [
      "a written binding",
      `import { A, w } from "./a.mjs"; export function run() { w(); return typeof A; }`,
      { "a.mjs": `export class A {}\nexport function w() { A = 1; }` },
      "class A has a binding the program writes (#7842)",
    ],
    [
      "a write of the import",
      `import { A } from "./a.mjs"; export function run() { A = 1; return 1; }`,
      { "a.mjs": `export class A {}` },
      "A writes an import binding",
    ],
    [
      "a member the class value does not define",
      `import { A } from "./a.mjs"; export function run() { return new A().x; }`,
      { "a.mjs": `export class A { x = 1; }` },
      "class A has a field",
    ],
    [
      "a new.target another module reads",
      `import { A } from "./a.mjs"; class B extends A {} export function run() { return new B().n; }`,
      { "a.mjs": `export class A { constructor() { this.n = new.target.name; } }` },
      "is in a program that reads `new.target`",
    ],
    [
      "a class of a Script beside a module",
      `import "./a.js"; export function run() { return 1; }`,
      { "a.js": `class A { m() {} }` },
      "class A is a Script's in a program of more than one source (#7842)",
    ],
    [
      "a default export another module of a cycle may read before the statement",
      `import { get } from "./b.mjs"; export function run() { return get(); }`,
      {
        "a.mjs": `import A from "./b.mjs"; export function name() { return "" + A.name; }`,
        "b.mjs": `import { name } from "./a.mjs";
class A {}
let seen = "";
try { seen = name(); } catch (e) { seen = e.name; }
export default A;
export function get() { return seen; }`,
      },
      "before its default export",
    ],
    [
      "a default export its own module may read before the statement",
      `import { seen } from "./a.mjs"; export function run() { return seen; }`,
      { "a.mjs": `import D from "./a.mjs"; class A {} export const seen = typeof D; export default A;` },
      "before its default export",
    ],
  ])(
    "refuses %s",
    async (_label, main, modules, detail) => {
      expect(await refusal(main, modules)).toContain(detail);
    },
    SLOW,
  );

  it(
    "exports an entry's classes as values of the dynamic carrier",
    async () => {
      const source = `export class A {}\nclass B { m() {} }\nexport { B as C };\nexport default class { m() {} }`;
      const result = await compile(source, { ...preparedOptions(), fileName: "entry.mjs" });
      expect(result.errors).toEqual([]);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
      for (const name of ["A", "C", "default"]) {
        const exported = exports[name] as WebAssembly.Global;
        expect(exported.constructor.name).toBe("Global");
        expect(exported.value).not.toBeNull();
      }
    },
    SLOW,
  );
});
