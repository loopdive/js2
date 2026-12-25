// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Runs behind TypeScript's own compiled compiler (see ../program.mts), which puts its library files in LIBS.
// `run(i)` type-checks and emits a program and gives the text that is compared.
/** The compiler options and the files of each program; the first file is its entry. */
const INPUTS = [
  [
    { target: 2, module: 99, declaration: true, downlevelIteration: true },
    {
      "/a.ts": `interface Shape { area(): number }
class Circle implements Shape { constructor(private r: number) {} area() { return Math.PI * this.r ** 2; } }
class Square implements Shape { constructor(private s: number) {} aera() { return this.s * this.s; } }
const shapes: Shape[] = [new Circle(1), new Square(2)];
const total = shapes.map((s) => s.area()).reduce((a, b) => a + b, 0);
const text: string = total;
export { total };`,
    },
  ],
  [
    { target: 2, module: 99, declaration: true, downlevelIteration: true },
    {
      "/a.ts": `type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
function visit<T>(value: Json, f: (leaf: string | number) => T): T[] {
  if (Array.isArray(value)) return value.flatMap((v) => visit(v, f));
  if (typeof value === "object" && value !== null) return Object.keys(value).map((k) => visit(value[k], f)).reduce((a, b) => a.concat(b), []);
  return typeof value === "string" || typeof value === "number" ? [f(value)] : [];
}
type Keys<T> = { [K in keyof T]: T[K] extends Function ? K : never }[keyof T];
const k: Keys<{ a: string; b(): void }> = "a";
export const all = visit({ a: [1, "x"], b: { c: true } }, (leaf) => leaf.toFixed(2));`,
    },
  ],
  [
    { target: 1, module: 99, declaration: true, downlevelIteration: true },
    {
      "/a.ts": `export async function load(urls: Set<string>, get: (u: string) => Promise<{ ok: boolean; body?: string }>) {
  const out = new Map<string, string>();
  for (const url of urls) { const { ok, body = "" } = await get(url); if (ok) out.set(url, body.toUpperCase()); }
  return [...out.entries()].map(([key, value]) => \`\${key}:\${value.size}\`);
}
export function* count(n: number) { while (n-- > 0) yield n; }
const first: string = count(3).next().value;`,
    },
  ],
  [
    {
      target: 2,
      module: 1,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      sourceMap: true,
      declaration: true,
    },
    {
      "/a.ts": `import { Base, type Opts, helper as h } from "./b";
import * as ns from "./b";
function log(target: any, key: string, d?: PropertyDescriptor) {}
function cls<T extends new (...a: any[]) => object>(c: T) { return c; }
@cls
export class Derived extends Base<string> {
  static count = 0;
  #secret = 1;
  accessor level = 3;
  @log prop: number = 2;
  constructor(readonly opts: Opts, protected name?: string) { super("x"); this.#secret++; }
  @log method(a: string, b = 1): void { this.value.toFixed(); this.name?.length; }
  override run(): number { return super.run() + this.#secret + (this.opts.size ?? 0); }
  get secret() { return #secret in this; }
}
abstract class A2 { abstract go(): void; }
new A2();
new Derived({ size: "1" }).run(1);
h(1, 2);
export { ns };
export * from "./b";
`,
      "/b.ts": `export interface Opts { size?: number; readonly tag: "a" | "b" }
export class Base<T> { constructor(protected value: T) {} run() { return 1; } }
export function helper(a: number): number;
export function helper(a: string, b: string): string;
export function helper(a: any, b?: any): any { return a ?? b; }
export default class {}
export const enum Color { Red = 1, Green = Red << 2, Blue = "b" }
export namespace Space { export const inner = Color.Green; export interface I { x: Color } }
`,
    },
  ],
  [
    {
      target: 4,
      module: 99,
      declaration: true,
      noUnusedLocals: true,
      noImplicitReturns: true,
      noFallthroughCasesInSwitch: true,
    },
    {
      "/a.ts": `type Path<T, P extends string> = P extends \`\${infer K}.\${infer R}\` ? K extends keyof T ? Path<T[K], R> : never : P extends keyof T ? T[P] : never;
declare function get<T, const P extends string>(o: T, p: P): Path<T, P>;
const n: string = get({ a: { b: 1 } }, "a.b");
type U = { kind: "circle"; r: number } | { kind: "square"; s: number } | { kind: "tri" };
function area(u: U) { switch (u.kind) { case "circle": return u.r; case "square": return u.r; default: const never: never = u; } }
const conf = { a: 1, b: "x" } satisfies Record<string, number>;
function isStr(x: unknown): x is string { return typeof x === "string"; }
function g(x: unknown, y: { a?: { b: number }[] }) { if (isStr(x)) x.length; else x.length; let z = y.a?.[0]?.b!; z ??= 1; z ||= 2; return y?.a![0].b ** 2; }
let unused = 1;
type Rec<T extends unknown[]> = T extends [infer H, ...infer Rest] ? [H, ...Rec<Rest>] : [];
const r: Rec<[1, "2", true]> = [1, "2", false];
function over(this: { v: number }, ...args: [a: number, b?: string]) { return this.v + args[0]; }
over.call({ v: 1 }, 1, 2); over(1);
class Priv { private p = 1; static { Priv.s = 2; } static s: number; [Symbol.iterator]() { return [1][Symbol.iterator](); } }
new Priv().p; for (const q of new Priv()) q.foo; for await (const w of [1]) { }
const big = 10n + 1; let und: undefined = null; let t = <T,>(x: T) => x; t<string>(1);
label: for (const { x, ...rest } of [{ x: 1, y: 2, z: 3 }]) { if (x) continue label; rest.w; }
`,
    },
  ],
  [
    { target: 1, module: 1, allowJs: true, checkJs: true, strict: false, outDir: "/out", noImplicitAny: true },
    {
      "/a.js": `/** @typedef {{ name: string, age?: number }} Person */
/** @param {Person} p @param {...number} rest @returns {string} */
function hello(p, ...rest) { const { name, age = 3, ...others } = p; return name + age.foo + \`\${rest.length}\`; }
/** @template T */
class Box { /** @param {T} v */ constructor(v) { this.v = v; } get x() { return this.v; } static make() { return new Box(1); } *[Symbol.iterator]() { yield* [this.v]; } }
/** @type {number} */ let q = hello({ name: 1 });
const lam = async (a, [b, c] = [1, 2]) => { try { await a; } finally { b; } };
module.exports = { hello, Box, lam }; hello(); var o = { ["k" + 1]: 1, f() { return super.toString(); }, ...{ a: 1 } };
let s = \`a\${1}\${"b"}c\`; for (let i = 0; i < 3; i++) { setTimeout(() => i); }
`,
    },
  ],
  [
    { target: 99, module: 99, jsx: 2, jsxFactory: "h" },
    {
      "/a.tsx": `declare namespace JSX { interface IntrinsicElements { div: { id?: string; onClick?: (e: number) => void }; a: { href: string } } interface Element { e: 1 } }
declare function h(tag: any, props: any, ...children: any[]): JSX.Element;
function Comp(props: { n: number; children?: any }) { return <div id="x" onClick={(e) => e.foo}>{props.n} text &amp; more<a /></div>; }
const el = <Comp n="1" {...{ extra: 1 }}><div {...{ id: "y" }} bad="1" /></Comp>;
export = el; import x = require("zz"); let y: = 3; function (
`,
    },
  ],
];
function run(i) {
  const [options, sources] = INPUTS[i];
  const files = new Map(Object.entries(sources));
  for (const [name, text] of LIBS) files.set("/" + name, text);
  let out = "";
  const host = {
    getSourceFile: (name, v) => (files.has(name) ? createSourceFile(name, files.get(name), v, true) : undefined),
    getDefaultLibFileName: () => "/lib.es2015.d.ts",
    getDefaultLibLocation: () => "/",
    writeFile: (name, text) => {
      out += "== " + name + "\n" + text;
    },
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => files.has(f),
    readFile: (f) => files.get(f),
  };
  const program = createProgram(
    [Object.keys(sources)[0]],
    { strict: true, newLine: 1, lib: ["lib.es2015.d.ts"], types: [], ...options },
    host,
  );
  for (const d of getPreEmitDiagnostics(program))
    out +=
      (d.file ? d.file.fileName : "") +
      ":" +
      d.start +
      " TS" +
      d.code +
      " " +
      flattenDiagnosticMessageText(d.messageText, "\n") +
      "\n";
  program.emit();
  return out;
}
