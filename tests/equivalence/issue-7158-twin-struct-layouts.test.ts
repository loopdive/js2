// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7158: classes with fields of the same types keep their own names in everything that lists keys.
import { rowsAgreeWithNode, runRows } from "../helpers/rows-in-one-module.js";

const CASES: Record<string, string> = {
  "private-only beside a public twin": `class C { #x = 1 }\nclass D { y = 2 }\nfunction run(): string { return JSON.stringify(new C()) + JSON.stringify(new D()); }`,
  "public twins: JSON.stringify": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { return JSON.stringify(new A()) + JSON.stringify(new B()); }`,
  "public twins: Object.keys of a spread": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { new A(); return Object.keys({ ...new B() }).join(); }`,
  "public twins: Object.assign": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { new A(); return JSON.stringify(Object.assign({}, new B())); }`,
  "public twins: Object.keys through any": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { const a: any = new A(); const b: any = new B(); return Object.keys(a).join() + ";" + Object.keys(b).join(); }`,
  "public twins: for-in through any": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { new A(); const o: any = new B(); const k: string[] = []; for (const p in o) k.push(p); return k.join(); }`,
  "public twins: getOwnPropertyNames through any": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { new A(); const o: any = new B(); return Object.getOwnPropertyNames(o).join(); }`,
  "three-way twins": `class A { a = 1 }\nclass B { b = 1 }\nclass C { c = 1 }\nfunction run(): string { const xs: any[] = [new A(), new B(), new C()]; let s = ""; for (const o of xs) s += JSON.stringify(o) + Object.keys(o).join(); return s; }`,
  "three-way twins: Object.keys": `class A { a = 1 }\nclass B { b = 1 }\nclass C { c = 1 }\nfunction run(): string { const xs: any[] = [new A(), new B(), new C()]; let s = ""; for (const o of xs) s += Object.keys(o).join(); return s; }`,
  "subclass pair over a shared base": `class Base { z = 0 }\nclass A extends Base { a = 1 }\nclass B extends Base { b = 1 }\nfunction run(): string { return JSON.stringify(new A()) + JSON.stringify(new B()) + JSON.stringify(new Base()); }`,
  "subclass pair: Object.keys": `class Base { z = 0 }\nclass A extends Base { a = 1 }\nclass B extends Base { b = 1 }\nfunction run(): string { const xs: any[] = [new Base(), new A(), new B()]; let s = ""; for (const o of xs) s += Object.keys(o).join() + ";"; return s; }`,
  "deep chain": `class A { a = 1 }\nclass B extends A { b = 2 }\nclass C extends B { c = 3 }\nfunction run(): string { const xs: any[] = [new A(), new B(), new C()]; let s = ""; for (const o of xs) s += JSON.stringify(o) + Object.keys(o).join() + ";"; return s; }`,
  "subclass without own fields reads its parent's names": `class A { a = 1 }\nclass B extends A {}\nclass T { t = 1 }\nfunction run(): string { const o: any = new B(); return JSON.stringify(new B()) + Object.keys(o).join() + JSON.stringify(new T()); }`,
  "mixed private and public beside a public twin": `class C { #x = 1; y = 2 }\nclass D { u = 3; v = 4 }\nfunction run(): string { return JSON.stringify(new C()) + JSON.stringify(new D()) + JSON.stringify({ ...new C() }) + JSON.stringify({ ...new D() }); }`,
  "expando on a twin": `class A { a = 1 }\nclass B { b = 1 }\nfunction run(): string { const o: any = new B(); o.z = 5; return Object.keys(o).join() + JSON.stringify(new A()); }`,
};

// Sweep: every pair of same-layout class bodies, every consumer, both instances.
const TWIN_BODIES: Record<string, [string, string]> = {
  "private vs public": ["#p = 1", "q = 2"],
  "two public numbers": ["a = 1", "b = 2"],
  "two public strings": ['s = "x"', 't = "y"'],
  "private+public vs public+public": ["#p = 1; q = 2", "r = 3; s = 4"],
  "public+private vs private+public": ["a = 1; #b = 2", "#c = 3; d = 4"],
  "two private": ["#p = 1", "#q = 2"],
};
const CONSUMERS = [
  "JSON.stringify(o)",
  "Object.keys(o).join()",
  "JSON.stringify({ ...o })",
  "JSON.stringify(Object.assign({}, o))",
  "Object.getOwnPropertyNames(o).join()",
  "(() => { const k: string[] = []; for (const p in o) k.push(p); return k.join(); })()",
];

const sweep = Object.entries(TWIN_BODIES).map(([name, [x, y]]) => {
  const each = CONSUMERS.map(
    (c) => `{ const o: any = new X(); s += ${c} + "|"; }\n{ const o: any = new Y(); s += ${c} + "|"; }`,
  );
  const body = `class X { ${x} }\nclass Y { ${y} }\nlet s = "";\n${each.join("\n")}\nreturn s;`;
  return [`sweep: ${name}`, body] as const;
});

rowsAgreeWithNode([...runRows(CASES), ...sweep], { compile: { skipSemanticDiagnostics: true } });
