// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7154: arrays that get elements of another kind than their first ones, under one name or several. All programs are
// one module, compared with Node.
import { type Row, rowsAgreeWithNode } from "../helpers/rows-in-one-module.js";

const CHAIN = "for (let i = 0; i < 100; i++) { const b: any[] = [i]; cur.push(b); cur = b; }";

const ROWS: Row[] = [
  ["issue: push an array", `const a: any[] = [1]; a.push([2]); return a.join();`],
  ["issue: depth-100 chain via a root alias", `let cur: any[] = [1]; const root = cur; ${CHAIN} return root.join();`],
  [
    "depth-100 chain, cur initialised from root",
    `const root: any[] = [1]; let cur: any[] = root; ${CHAIN} return root.join();`,
  ],
  ["push a string", `const a: any[] = [1, 2]; a.push("x"); return a.join("-");`],
  ["push an object", `const a: any[] = [1]; a.push({ k: 3 }); return a.join() + "|" + a[1].k;`],
  ["push null", `const a: any[] = [1, 2]; a.push(null); return a.join() + "|" + a.length;`],
  [
    "multiple mixed pushes",
    `const a: any[] = [1.5]; a.push("s"); a.push([2, 3]); a.push(true); a.push(4); return a.join(";");`,
  ],
  [
    "index read, length, typeof after migration",
    `const a: any[] = [7, 8]; a.push("z"); return String(a[0] + a[1]) + a[2] + a.length + typeof a[0];`,
  ],
  [
    "for-of after migration",
    `const a: any[] = [1, 2]; a.push("s"); a.push([3]); let r = ""; for (const x of a) r += typeof x + ":" + x + ","; return r;`,
  ],
  ["index store of an array", `const a: any[] = [1]; a[1] = [2]; return a.join();`],
  ["index store past length", `const a: any[] = [1]; a[3] = "z"; return a.join() + "|" + a.length;`],
  ["holes before migration", `const a: any[] = [1, , 3]; a.push([2]); return a.join() + "|" + a.length;`],
  ["unshift after a numeric push", `const a: any[] = []; a.push(1); a.unshift("x"); return a.join();`],
  ["splice insert after numeric pushes", `const a: any[] = [1]; a.push(2); a.splice(1, 0, "m"); return a.join();`],
  ["fill after numeric pushes", `const a: any[] = []; a.push(1); a.push(2); a.fill("q"); return a.join();`],
  ["unknown[] literal + push(array)", `const a: unknown[] = [1]; a.push([2]); return a.join();`],
  [
    "typed number[] stays numeric",
    `const a: number[] = [1, 2]; a.push(3); a[3] = 4.5; return a.join() + "|" + a.length;`,
  ],
  ["any[] with only numeric stores", `const a: any[] = [1, 2]; a.push(3); a.unshift(0); return a.join();`],
  // Review round 2: sharing a vec between bindings keeps ONE layout. A typed
  // `T[]` and its alias pin the same typed vec (unboxed, no copy); only an
  // `any` / `unknown` element binding takes the dynamic carrier.
  [
    "number[] alias binding",
    `const xs: number[] = []; xs.push(1); const ys = xs; ys.push(2); return xs.length + ":" + xs.join() + ":" + ys.join();`,
  ],
  ["string[] alias binding", `const xs: string[] = []; xs.push("a"); const ys = xs; ys.push("b"); return xs.join();`],
  [
    "annotated number[] alias binding",
    `const xs: number[] = []; xs.push(1); const ys: number[] = xs; ys.push(2); return xs.join();`,
  ],
  [
    "number[] alias via object field",
    `const o: { f: number[] } = { f: [] }; const xs: number[] = []; xs.push(1); o.f = xs; o.f.push(2); return xs.join() + "|" + o.f.join();`,
  ],
  [
    "number[] alias via class field",
    `class Q { items: number[] = []; } const q = new Q(); const xs: number[] = []; xs.push(1); q.items = xs; q.items.push(2); return xs.join();`,
  ],
  [
    "struct P[] alias binding",
    `type P = { x: number }; const xs: P[] = []; xs.push({ x: 1 }); const ys = xs; ys.push({ x: 2 }); return String(xs.length) + ys[1].x;`,
  ],
  [
    "swap buffers",
    `let a: number[] = [], b: number[] = []; for (let i = 0; i < 5; i++) a.push(i); ` +
      `for (let r = 0; r < 3; r++) { b.length = 0; for (let i = 0; i < a.length; i++) b.push(a[i] + 1); const t = a; a = b; b = t; } ` +
      `return a.join() + "|" + b.join();`,
  ],
  [
    "cur = next then sort",
    `let cur: number[] = [3, 1, 2]; for (let r = 0; r < 3; r++) { const next: number[] = []; for (const x of cur) next.push(x * 2 - r); cur = next; } ` +
      `cur.sort((p, q) => p - q); return cur.join();`,
  ],
  [
    "any[] b = a reassignment",
    `let a: any[] = [1]; let b: any[] = []; b.push("x"); b = a; b.push([2]); return a.join() + "|" + b.join();`,
  ],
  [
    "any[] alias via object field",
    `const o: { f: any[] } = { f: [] }; const xs: any[] = [1]; xs.push("s"); o.f = xs; o.f.push([2]); return xs.join() + "|" + o.f.join();`,
  ],
  // Review round 3: an `any[]` that shares its vec with a typed `T[]` keeps
  // the typed layout both sides agree on (as before #7154).
  [
    "any[] aliased by a number[] binding",
    `const xs: any[] = []; xs.push(1); const ys: number[] = xs; ys.push(2); return xs.join() + "|" + ys.join();`,
  ],
  [
    "any[] assigned to a let number[]",
    `const xs: any[] = []; xs.push(1); let ys: number[] = [0]; ys = xs; ys.push(2); return xs.join() + "|" + ys.join();`,
  ],
  [
    "any[] stored in a number[] object field",
    `const o: { f: number[] } = { f: [] }; const xs: any[] = []; xs.push(1); o.f = xs; o.f.push(2); return xs.join() + "|" + o.f.join();`,
  ],
  [
    "any[] stored in a number[] class field",
    `class Q { items: number[] = []; } const q = new Q(); const xs: any[] = []; xs.push(1); q.items = xs; q.items.push(2); return xs.join() + "|" + q.items.join();`,
  ],
  [
    "literal any[] aliased by a number[] binding",
    `const xs: any[] = [1]; xs.push(2); const ys: number[] = xs; ys.push(3); return xs.join() + "|" + ys.join();`,
  ],
  [
    "any[] aliased by a string[] binding",
    `const xs: any[] = []; xs.push("a"); const ys: string[] = xs; ys.push("b"); return xs.join() + "|" + ys.join();`,
  ],
  [
    "string[] aliased by an any[] binding",
    `const xs: string[] = []; xs.push("a"); const ys: any[] = xs; ys.push("b"); return xs.join() + "|" + ys.join();`,
  ],
  // Review round 4: a conditional / `||` / `??` initializer that can yield a
  // typed `T[]` keeps that typed layout.
  [
    "any[] from n || [] (number[] partner)",
    `const n: number[] = []; n.push(1); const xs: any[] = n || []; xs.push(2); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] from c ? n : [] (number[] partner)",
    `function cond(k: number): boolean { return k > 0; } const c = cond(1); const n: number[] = []; n.push(1); const xs: any[] = c ? n : []; xs.push(2); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] assigned n || [] (number[] partner)",
    `const n: number[] = []; n.push(1); let xs: any[] = []; xs = n || []; xs.push(2); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] from c ? n : m (number[] partners)",
    `function cond(k: number): boolean { return k > 0; } const c = cond(1); const n: number[] = []; n.push(1); const m: number[] = []; const xs: any[] = c ? n : m; xs.push(2); return xs.join() + "|" + n.join() + "|" + m.join();`,
  ],
  [
    "any[] from n || [] (string[] partner)",
    `const n: string[] = []; n.push("a"); const xs: any[] = n || []; xs.push("b"); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] from c ? n : [] (string[] partner)",
    `function cond(k: number): boolean { return k > 0; } const c = cond(1); const n: string[] = []; n.push("a"); const xs: any[] = c ? n : []; xs.push("b"); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] assigned n || [] (string[] partner)",
    `const n: string[] = []; n.push("a"); let xs: any[] = []; xs = n || []; xs.push("b"); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] from c ? n : m (string[] partners)",
    `function cond(k: number): boolean { return k > 0; } const c = cond(1); const n: string[] = []; n.push("a"); const m: string[] = []; const xs: any[] = c ? n : m; xs.push("b"); return xs.join() + "|" + n.join() + "|" + m.join();`,
  ],
  [
    "any[] from n ?? [] (number[] partner)",
    `const n: number[] = []; n.push(1); const xs: any[] = n ?? []; xs.push(2); return xs.join() + "|" + n.join();`,
  ],
  [
    "any[] from a fresh-only conditional",
    `function cond(k: number): boolean { return k > 0; } const c = cond(1); const xs: any[] = c ? [1] : []; xs.push([2]); xs.push("s"); return xs.join();`,
  ],
  // Review round 6: a bare `any` value and a call result are typed members
  // of a share group unless their static type is an `any` / `unknown` array.
  [
    "any parameter initialises an any[]",
    `function f(p: any): string { const xs: any[] = p; xs.push(2); return xs.join(); } const n: number[] = [1]; return f(n) + "/" + n.join();`,
  ],
  [
    "any parameter asserted to number[]",
    `function f(p: any): string { const xs: any[] = p as number[]; xs.push(2); return xs.join(); } const n: number[] = [1]; return f(n) + "/" + n.join();`,
  ],
  [
    "aliased typed call result",
    `const N: number[] = [1]; function get(): number[] { return N; } const xs: any[] = get(); const ys: any[] = xs; ys.push(2); xs.push(3); return xs.join() + "/" + ys.join() + "/" + N.join();`,
  ],
  // #7181: an any[] call result followed by a push of a different kind.
  ["#7181 reverse()", `const a: any[] = [1]; const b = a.reverse(); b.push("x"); return a.join() + "|" + b.join();`],
  ["#7181 slice()", `const a: any[] = [1]; const b = a.slice(); b.push("x"); return a.join() + "|" + b.join();`],
  ["#7181 concat()", `const a: any[] = [1]; const b = a.concat([2]); b.push("x"); return a.join() + "|" + b.join();`],
  [
    "#7181 user function returning any[]",
    `function mk(): any[] { const m: any[] = [1]; return m; } const b = mk(); b.push("x"); b.push([2]); return b.join();`,
  ],
  // Review round 7: a typed escape keeps the whole share group typed.
  [
    "typed escape: number[] call argument",
    `function add(a: number[]): void { a.push(9); } const xs: any[] = []; xs.push(1); add(xs); return xs.join();`,
  ],
  [
    "typed escape: number[] call argument (aliased)",
    `function add(a: number[]): void { a.push(9); } const xs: any[] = []; xs.push(1); const ys: any[] = xs; ys.push(4); add(xs); return xs.join();`,
  ],
  [
    "typed escape: arrow parameter",
    `const xs: any[] = []; xs.push(1); const f = (a: number[]) => { a.push(5); }; f(xs); xs.push(2); return xs.join();`,
  ],
  [
    "typed escape: arrow parameter (aliased)",
    `const xs: any[] = []; xs.push(1); const ys: any[] = xs; ys.push(4); const f = (a: number[]) => { a.push(5); }; f(xs); xs.push(2); return xs.join();`,
  ],
  [
    "typed escape: class method argument",
    `class K { a: number[] = []; take(v: number[]): void { this.a = v; v.push(7); } } const xs: any[] = []; xs.push(1); const k = new K(); k.take(xs); xs.push(2); return xs.join() + "/" + k.a.join();`,
  ],
  [
    "typed escape: class method argument (aliased)",
    `class K { a: number[] = []; take(v: number[]): void { this.a = v; v.push(7); } } const xs: any[] = []; xs.push(1); const ys: any[] = xs; ys.push(4); const k = new K(); k.take(xs); xs.push(2); return xs.join() + "/" + k.a.join();`,
  ],
  [
    "typed escape: object field",
    `const xs: any[] = []; xs.push(1); const h: { a: number[] } = { a: xs }; xs.push(2); h.a.push(3); return xs.join() + "/" + h.a.join();`,
  ],
  [
    "typed escape: object field (aliased)",
    `const xs: any[] = []; xs.push(1); const ys: any[] = xs; ys.push(4); const h: { a: number[] } = { a: xs }; xs.push(2); h.a.push(3); return xs.join() + "/" + h.a.join();`,
  ],
  [
    "typed escape: array-literal element",
    `const xs: any[] = []; xs.push(1); const h: number[][] = [xs]; h[0].push(3); xs.push(2); return xs.join() + "/" + h[0].join();`,
  ],
  [
    "typed escape: array-literal element (aliased)",
    `const xs: any[] = []; xs.push(1); const ys: any[] = xs; ys.push(4); const h: number[][] = [xs]; h[0].push(3); xs.push(2); return xs.join() + "/" + h[0].join();`,
  ],
  // Review round 8: a callee whose runtime parameter is typed, a tagged
  // template and an element store into another array keep the group typed.
  [
    "r8 fnvar_typed_as_any_noalias",
    `const xs: any[] = []; xs.push(1); const f: (a: any[]) => void = (a: number[]) => { a.push(9); }; f(xs); xs.push(2); return xs.join();`,
  ],
  [
    "r8 fnvar_typed_as_any",
    `const xs: any[] = []; xs.push(1); const ys: any[] = xs; const f: (a: any[]) => void = (a: number[]) => { a.push(9); }; f(xs); ys.push(2); return xs.join()+'/'+ys.join();`,
  ],
  [
    "r8 iface_impl_typed",
    `interface T { take(v: any[]): void } class D implements T { take(v: number[]): void { v.push(7); } } const xs: any[] = []; xs.push(1); const ys: any[] = xs; const t: T = new D(); t.take(xs); ys.push(2); return xs.join()+'/'+ys.join();`,
  ],
  [
    "r8 overload_typed_impl",
    `function add(a: any[]): void; function add(a: number[]): void { a.push(9); } const xs: any[] = []; xs.push(1); const ys: any[] = xs; add(xs); ys.push(2); return xs.join()+'/'+ys.join();`,
  ],
  [
    "r8 call_apply",
    `function add(a: number[]): void { a.push(9); } const xs: any[] = []; xs.push(1); const ys: any[] = xs; add.call(null, xs); ys.push(2); return xs.join()+'/'+ys.join();`,
  ],
  [
    "r8 template_tagged_typed",
    `function tag(s: TemplateStringsArray, a: number[]): string { a.push(9); return s.join(''); } const xs: any[] = []; xs.push(1); const ys: any[] = xs; tag\`a\${xs}b\`; ys.push(2); return xs.join()+'/'+ys.join();`,
  ],
  [
    "r8 dyn_unshift",
    `const xs: any[] = []; xs.push(1); const ys: any[] = xs; const dyn: any[] = [5]; dyn.unshift(xs); const t: number[] = dyn[0]; t.push(9); ys.push(2); return xs.join()+'/'+t.join();`,
  ],
];

rowsAgreeWithNode(ROWS);
