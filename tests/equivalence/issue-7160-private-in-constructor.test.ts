// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7160: `#x in v` asks for an instance: false for the constructor and its prototype.
import { type Row, rowsAgreeWithNode } from "../helpers/rows-in-one-module.js";

const C = `class C { #x = 1; static has(v: any) { return #x in v; } static ht(v: C) { return #x in v; } t() { return #x in this; } static st() { return #x in this; } }\n`;
const D = `class D extends C { #y = 2; static hy(v: any) { return #y in v; } }\n`;

const ROWS: Row[] = [
  ["#x in new C()", `return C.has(new C());`],
  ["#x in C", `return C.has(C);`],
  ["#x in C.prototype", `return C.has(C.prototype);`],
  ["#x in Object.create(new C())", `return C.has(Object.create(new C()));`],
  ["#x in a subclass instance", `return C.has(new D());`],
  ["#x in the subclass constructor", `return C.has(D);`],
  ["#x in the subclass prototype", `return C.has(D.prototype);`],
  ["#y declared on the subclass", `return !D.hy(D) && D.hy(new D()) && !D.hy(new C()) && !D.hy(D.prototype);`],
  ["#x in a Proxy over an instance", `return C.has(new Proxy(new C(), {}));`],
  ["#x in this (instance method)", `return new C().t();`],
  ["#x in this (static method)", `return C.st();`],
  ["constructor through a typed parameter", `return !C.ht(C as unknown as C) && C.ht(new C());`],
  ["constructor then instance", `const a = C.has(C); const b = C.has(new C()); return !a && b;`],
  ["constructor read back from an array", `const a: any[] = [C, new C()]; return !C.has(a[0]) && C.has(a[1]);`],
  ["unrelated class with the same private name", `class E { #x = 1; } return !C.has(E) && !C.has(new E());`],
  [
    "class expression",
    `const K = class { #k = 1; static has(v: any) { return #k in v; } }; return !K.has(K) && K.has(new K()) && !K.has(K.prototype);`,
  ],
];

rowsAgreeWithNode(
  ROWS.map(([title, body]) => [title, `${C}${D}${body}`]),
  { compile: { skipSemanticDiagnostics: true } },
);
