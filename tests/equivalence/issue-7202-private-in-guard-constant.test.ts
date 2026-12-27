// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7202 — `#x in v` for an instance of the declaring class and of every
// subclass (direct and chained), and for what is not one: class objects,
// prototypes, a class with the same private name, plain values. Each row is
// compared with Node on standalone and WASI, for 1, 3 and 10 subclasses.
import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";

/** `D0..D{n-1}`: even ones extend `C`, odd ones (from 3) extend the previous one. */
function hierarchy(n: number): string {
  let src = `class C { #x = 1; static has(v: any) { return #x in v; } t() { return #x in this; } }\n`;
  for (let i = 0; i < n; i++) {
    const parent = i % 2 === 0 || i < 2 ? "C" : `D${i - 1}`;
    src += `class D${i} extends ${parent} { #y${i} = ${i}; static hy${i}(v: any) { return #y${i} in v; } }\n`;
  }
  // Same private-name layout as C, different class (#7158 twin).
  src += `class T { #x = 1; }\n`;
  return src;
}

function rows(n: number): [string, string][] {
  const last = `D${n - 1}`;
  const mid = `D${Math.floor(n / 2)}`;
  return [
    ["instance of C", `return C.has(new C());`],
    ["C itself", `return C.has(C);`],
    ["C.prototype", `return C.has(C.prototype);`],
    ["instance of the first subclass", `return C.has(new D0());`],
    ["instance of the last subclass", `return C.has(new ${last}());`],
    ["instance and inherited method of a middle subclass", `return C.has(new ${mid}()) && new ${mid}().t();`],
    ["the last subclass constructor", `return C.has(${last});`],
    ["the last subclass prototype", `return C.has(${last}.prototype);`],
    [
      "every subclass constructor and prototype",
      `const all: any[] = [${Array.from({ length: n }, (_, i) => `D${i}, D${i}.prototype`).join(", ")}]; let k = 0; for (const v of all) if (C.has(v)) k++; return k === 0;`,
    ],
    ["instance after its constructor was read", `const k: any = ${last}; return !C.has(k) && C.has(new ${last}());`],
    [
      "the subclass's own private name",
      `return ${last}.hy${n - 1}(new ${last}()) && !${last}.hy${n - 1}(${last}) && !${last}.hy${n - 1}(new C());`,
    ],
    ["Object.create over a subclass instance", `return C.has(Object.create(new ${last}()));`],
    ["twin-layout class", `return !C.has(new T()) && !C.has(T);`],
    ["plain object, array and closure", `return !C.has({}) && !C.has([]) && !C.has(() => 1);`],
    [
      "class-expression subclass",
      `const K = class extends C {}; return C.has(new K()) && !C.has(K) && !C.has(K.prototype);`,
    ],
    ["this in an inherited method", `return new ${last}().t() && new C().t();`],
  ];
}

const program = (declarations: string, body: string): string =>
  `${declarations}export function test(): boolean { ${body} }`;

for (const n of [1, 3, 10]) {
  describe(`#7202 \`#x in v\` own-brand guard with ${n} subclass(es)`, () => {
    programsAgreeWithNode(rows(n).map(([name, body]) => [name, program(hierarchy(n), body)]));
  });
}

describe("#7202 the guard answers the same at every site", () => {
  const SITES = `class C { #x = 1; static a(v: any) { return #x in v; } static b(v: any) { return #x in v; } }\n`;
  const SUBCLASSES = Array.from({ length: 10 }, (_, i) => `class D${i} extends C {}\n`).join("");
  programsAgreeWithNode([
    [
      "two sites in a class with ten subclasses",
      program(SITES + SUBCLASSES, "const o: any = new C(); return C.a(o) && !C.b(D0);"),
    ],
    ["a class without subclasses", program(SITES, "return C.a(new C()) && !C.a(C);")],
  ]);
});
