// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) What `enum`, `namespace`, parameter properties and erased types leave behind: each answer is JavaScript's. */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Files = Record<string, string>;
/** A module whose `run` answers `expected`. */
type Program = readonly [name: string, expected: string, source: string];

const PROGRAMS: readonly Program[] = [
  [
    "an enum counts on, and leads back to its names",
    "0,1,5,6,x,A,G",
    `enum E { A, B, F = 5, G, S = "x" }
     export const run = (): string => [E.A, E.B, E.F, E.G, E.S, E[0], E[6]].join();`,
  ],
  [
    "an enum with values that only the run tells",
    "3,6,3,C",
    `const text: string = "abc";
     enum E { L = text.length, C = L * 2, "with-dash" = 3 }
     export const run = (): string => [E.L, E.C, E["with-dash"], E[6]].join();`,
  ],
  [
    "constants and members in the values of an enum",
    "4,6,-1,a-b,2",
    `const BASE = 1 << 2;
     enum E { A = BASE, B = A | 2, C = ~0, D = \`a-\${"b"}\`, N = 1 + 1 }
     export const run = (): string => [E.A, E.B, E.C, E.D, E.N].join();`,
  ],
  [
    "two declarations of one enum",
    "0,7,B",
    `enum E { A } enum E { B = 7 }
     export const run = (): string => [E.A, E.B, E[7]].join();`,
  ],
  [
    "an enum of a function",
    "1,9",
    `function f(n: number): number { enum E { A = 1, B = 9 } return n ? E.A : E.B; }
     export const run = (): string => [f(1), f(0)].join();`,
  ],
  [
    "the keys of an enum",
    "0,1,A,B",
    `enum E { A, B }
     export const run = (): string => Object.keys(E).join();`,
  ],
  [
    "a const enum",
    "1,two,true,1.toFixed",
    `const enum K { One = 1, Two = "two", Neg = -One }
     export const run = (): string => [K.One, K["Two"], 0 - K.Neg === 1, K.One.toFixed() + ".toFixed"].join();`,
  ],
  [
    "a namespace shares what it exports",
    "3,4,4,",
    `namespace N {
       export let count = 1;
       const hidden = 2;
       export function add(): number { count += hidden; return count; }
     }
     export function run(): string {
       const first = N.add(); N.count++;
       return [first, N.count, (() => N.count)(), (N as any).hidden].join();
     }`,
  ],
  [
    "namespaces in namespaces, and one in two parts",
    "1,3,C1",
    `namespace A.B { export const x = 1; }
     namespace A.B { export const y = x + 2; export class C { name = "C" + x; } }
     export const run = (): string => [A.B.x, A.B.y, new A.B.C().name].join();`,
  ],
  [
    "a namespace that adds to a function and to a class",
    "f,1,2",
    `function f(): string { return "f"; } namespace f { export const x = 1; }
     class K {} namespace K { export const y = 2; }
     export const run = (): string => [f(), f.x, K.y].join();`,
  ],
  [
    "a namespace whose body declares its name again",
    "5,6",
    `namespace N { export const v = 5; export function N() { return v + 1; } }
     export const run = (): string => [N.v, N.N()].join();`,
  ],
  [
    "patterns and names without a value in a namespace",
    "1,2,3,",
    `namespace N { export const { a, b: [c] } = { a: 1, b: [2] }; export let d: number, e = 3; }
     export const run = (): string => [N.a, N.c, N.e, N.d].join();`,
  ],
  [
    "an import of a member",
    "8",
    `namespace N { export namespace M { export const v = 8; } }
     import V = N.M.v;
     export const run = (): string => String(V);`,
  ],
  [
    "a namespace of types",
    "undefined",
    `namespace Types { export interface P { x: number } export type Q = P; }
     export const run = (): string => { const p: Types.P | undefined = undefined; return String(p); };`,
  ],
  [
    "parameter properties",
    "1,2,3,x,y,own",
    `class A { constructor(readonly x: number, private y = 2) {} sum(): number { return this.x + this.y; } }
     class B extends A { own = "own"; constructor(public z: string) { super(1); this.z += ""; } }
     export function run(): string {
       const b: any = new B("z");
       return [b.x, b.y, b.sum(), Object.keys(new A(1)).join(), b.own].join();
     }`,
  ],
  [
    "statements that a type ended",
    "3,2,1,ab",
    `let out: string[] = [];
     const a = 3 as number
     ;[a, 2].forEach((x) => out.push(String(x)))
     interface Between { x: number }
     [1].forEach((x) => out.push(String(x)))
     const f = (x: string)
       : string => x + "b"
     export const run = (): string => [...out, f("a")].join();`,
  ],
  [
    "class fields that a type ended",
    "1,2,get,true",
    `class C {
       get?: number
       a = 1
       declare gone: string
       private readonly ["b"] = 2
       abstractLike?: () => void
       static readonly s: number
       *items(): Generator<number> { yield 1; }
     }
     export const run = (): string => {
       const c: any = new C(); return [c.a, c.b, Object.keys(c)[0], "s" in C].join();
     };`,
  ],
  [
    "lines without semicolons",
    "1,1,function,2,1,4,3",
    `const enum K { A = 1 }
     namespace N { export const same = (x: any): any => x }
     const four = (): number => 4
     let one = 1
     type T = string
     <any>four()
     interface I { x: number }
     (2)
     import alias = N.same
     (1)
     let y: any = 1, f = 0
     f = y
     K.A === y
     class C {
       a = 1
       readonly in = 2
       declare gone: number
       instanceof: number = 3
     }
     const generic = (): any => { return <T>
       (x: T): T => x }
     let n = 0
     do n++
     while (n < 3)
     export const run = (): string => {
       const c: any = new C(); return [one, f, typeof alias, c.in, c.a, generic()(4), n].join();
     };`,
  ],
  [
    "namespaces and an enum with the name of the namespace around them",
    "1,1,5,6,7",
    `namespace Color { export enum Color { Red = 1 } export const x = Color.Red; }
     namespace A { export const o = 5; export namespace A { export const i = 6;
       export namespace A { export const all = () => [o, i].join(); } } }
     namespace B.B.B { export const x = 7; }
     export const run = (): string => [Color.x, Color.Color.Red, A.A.A.all(), B.B.B.x].join();`,
  ],
  [
    "a store behind a call of the parent in parentheses",
    "1,2",
    `class P { q = 1; } class S extends P { constructor(private x: number) { (super()); } }
     export const run = (): string => { const s: any = new S(2); return [s.q, s.x].join(); };`,
  ],
  [
    "words that a type kept apart",
    "number,5,true",
    `const x: unknown = 5;
     const same = <T,>(v: T): T => v;
     export const run = (): string => [typeof<number>x, same<number>(5), <boolean>!!x!].join();`,
  ],
  [
    "a parameter named this, and overloads",
    "4",
    `function f(this: { n: number }, m: number): number; function f(this: any, m: number): number { return this.n + m; }
     export const run = (): string => String(f.call({ n: 1 }, 3));`,
  ],
];

/** Names that only the whole program shows to be types, and a constant of another file. */
const ACROSS: Files = {
  "./types.ts": `export interface Shape { n: number } export const /* here too */ enum Shared { A = 7 }
    export const enum Size { Small = 1, Big = "big" }
    export enum Kind { A = 1, B } export class Both { v = 6; }
    export default interface Only { x: number }`,
  "./again.ts": `export { Shape, Kind, Both as Renamed } from "./types.ts"; export * as all from "./types.js";`,
  "./barrel.ts": `export * from "./types.ts";`,
  "./script.js": `import { Shared } from "./types.js"; export const shared = () => Shared.A;`,
  "./across.ts": `import Only, { Shape, Size, Kind } from "./types.ts";
    import { Shape as Second, Renamed, all } from "./again";
    import * as again from "./barrel.ts"; import { shared } from "./script.js";
    const only: Only = { x: 4 }; const shape: Shape & Second = { n: 3 };
    export { Second };
    export const run = (): string =>
      [only.x, shape.n, Size.Small, Size.Big, Kind.B, new Renamed().v, all.Kind.A,
       again.Size.Big, shared()].join();`,
};

describe("#9854 TypeScript as JavaScript", () => {
  const files: Files = { ...ACROSS };
  const cases: Program[] = [...PROGRAMS, ["names of other files", "4,3,1,big,2,6,1,big,7", ACROSS["./across.ts"]!]];
  cases.forEach(([, , source], index) => (files[`./p${index}.ts`] = source));
  files["./main.ts"] = cases
    .map((_, index) => `import { run as r${index} } from "./p${index}.ts"; export const p${index} = () => r${index}();`)
    .join("\n");

  it.each(["standalone", "linear"] as const)(
    "answers what its JavaScript answers: %s",
    async (target) => {
      const result = await compileMulti(files, "./main.ts", { ir: true, target });
      expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
      const api = wrapCompiledExports(result, instance) as Record<string, () => string>;
      expect(cases.map(([name], index) => [name, api[`p${index}`]!()])).toEqual(
        cases.map(([name, expected]) => [name, expected]),
      );
    },
    90_000,
  );
});
