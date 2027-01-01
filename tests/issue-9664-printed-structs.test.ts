// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9664: an object that the console prints can be a struct, and prints as in Node. */
import { format } from "node:util";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { structsIn } from "./helpers/sealed-programs.js";

/** Each class is read often enough that structs are worth it. */
const PROGRAMS: readonly (readonly [name: string, source: string, sealed: readonly string[]])[] = [
  [
    "fields of every type, in the order of their stores",
    `class V { constructor(x) { this.x = x; this.big = x > 1; this.name = "v" + x; this.none = null; this.un = undefined; } sum() { return this.x + this.name; } }
     class N { constructor(v, w) { this.v = v; this.list = [v, w]; this.next = null; this.numbers = [1.5, x3(), -0]; } first() { return this.v.x + this.numbers[1]; } }
     function x3() { return 3; }
     const a = new V(1), b = new V(2.5), n = new N(a, b), m = new N(b, a); n.next = m;
     console.log(a.sum() + n.first() + n.next.first(), a);
     console.log("deep", n, [n, a]);
     m.next = n; console.log(n); console.log(m, "x", m);`,
    ["N", "V"],
  ],
  [
    "format strings",
    `class V { constructor(x) { this.x = x; this.at = { x, list: [x] }; } get two() { return this.x * 2; } sum() { return this.x + this.at.x + this.two; } }
     const a = new V(1), b = new V(2);
     console.log(a.sum() + b.sum());
     console.log("%s and %O and %o", a, b, b.x, a); console.log("%j %j", a, [b, { b }]); console.log("%d %i %f %d", a, b, [a], [1]);
     console.log("%" + ["s", "j"][a.x], a, b); a.at.list[0] = a; console.log("%j", a);`,
    ["V"],
  ],
  [
    "a field that comes later, and one that is not enumerable",
    `class E { constructor() { } on(f) { if (this.listeners === undefined) this.listeners = 0; this.listeners += f; return this.listeners; } }
     class O extends E { constructor(x) { super(); Object.defineProperty(this, "id", { value: x }); this.x = x; Object.defineProperties(this, { p: { enumerable: true, value: x + 1 }, q: { value: 7 } }); } sum() { return this.x + this.id + this.p + this.q; } }
     const a = new O(1), b = new O(2); b.on(4);
     console.log(a.sum() + b.sum(), a, b);`,
    ["O"],
  ],
  [
    "arguments handed on",
    `class V { constructor(x) { this.x = x; this.y = 1; } sum() { return this.x + this.y; } }
     function mark(params) { const message = params[0]; if (typeof message === "string" && message.startsWith("T:")) params[0] += " " + params[1].x; return params; }
     function warn(...params) { params = mark(params); const message = "JS." + params.shift(); console.log(message, ...params); }
     const a = new V(1), b = new V(2);
     warn("one " + a.sum(), a); warn("T: two", b, b.sum()); warn(a, b); warn("%s", a);
     let t = ["<"]; t[0] += a; t[0] += b.x; console.log(t[0] + b + a);`,
    ["V"],
  ],
  [
    "a field that hides a method, a constructor that calls one, and an iterator",
    `class Q { constructor(x) { this._x = x; } _cb() { return 1; } on(f) { this._cb = f; return this; } sum() { this._cb(); return this._x; } }
     class M { constructor(a) { this.elements = [1, 0]; if (a !== undefined) this.set(a); } set(a) { this.elements[0] = a; return this; } *[Symbol.iterator]() { yield 1; } }
     class O { constructor(x) { this.q = new Q(x); this.p = new Q(x); this.p.on(cb); this.m = new M(); this.n = new M(3); } toJSON() { return 1; } sum() { return this.q.sum() + this.p.sum() + this.m.elements[0] + this.n.elements[0]; } }
     function cb() { return 2; }
     const o = new O(2), p = new O(4); o.q.on(cb);
     console.log(o.sum() + p.sum(), o, p); console.log("%s", o, p.q, "%s");`,
    ["M", "O", "Q"],
  ],
  [
    "`toJSON`, which only `%j` calls",
    `class V { constructor(x) { this.x = x; } sum() { return this.x + this.x; } toJSON() { return "V" + this.x; } }
     class K { constructor(x) { this.k = x; } sum() { return this.k + this.k + this.k + this.k; } }
     const a = new V(1), b = new V(2), letter = "j";
     console.log(a.sum() + b.sum() + new K(1).sum() + new K(2).sum(), "%", a); console.log("%" + letter, a);`,
    ["K"],
  ],
  [
    "a method that no struct has",
    `class V { constructor(x) { this.x = x; this.y = 1; } sum() { return this.x + this.y; } }
     class S extends V { constructor(x) { super(x); } sum() { return super.sum() + this.x; } }
     let log = "";
     function call(v, k) { try { if (k === 0) return v.startsWith("a"); return v.trim().length; } catch (e) { return e.name; } }
     const a = new V(1), b = new S(2);
     console.log(a.sum() + b.sum() + a.x + b.x + a.y);
     for (const v of ["ab ", a, b, null, undefined, 5, ["x"]]) for (let k of [0,4]) log += String(call(v, k)) + ",";
     console.log(log);`,
    ["S", "V"],
  ],
  [
    "arrays with holes and many elements",
    `class A { constructor(n) { this.n = n; this.list = []; this.few = [n, , 3]; this.made = new Array(3); } fill() { for (let i = 0; i < this.n; i++) this.list.push(i * 2); return this.list.length + this.few[0] + this.n; } }
     const a = new A(3), b = new A(120), c = new A(0); a.list[1000] = 1;
     console.log(a.fill() + b.fill() + c.fill()); b.made[1] = 5; console.log(b); console.log(a, c);`,
    ["A"],
  ],
  [
    "what only an ordinary object can print",
    `class V { constructor(x) { this.x = x; } sum() { return this.x + this.x + this.x; } }
     class T { constructor(x) { this.x = x; this.v = new V(x); } toString() { return "T" + this.v.x; } }
     class S { constructor(x) { this.x = x; } get [Symbol.toStringTag]() { return "tag"; } }
     class W { constructor(x) { if (x > 1) { this.a = x; this.b = 1; } else { this.b = 2; this.a = x; } } sum() { return this.a + this.b; } }
     class L { constructor(x) { this.x = x; } add(k) { if (k) this.one = k; else this.two = k; return this.x; } }
     class U { constructor(x) { this.x = x; } add(k) { this.late = k ? k : undefined; return this.x; } }
     class K { constructor(x) { this.k = x; } sum() { return this.k + this.k + this.k + this.k; } twice() { return this.k * this.k + this.k * this.k + this.k * this.k + this.k * this.k; } }
     class M { constructor(x) { this.m = x; } sum() { return this.m + this.m; } }
     const e = new M(5); console.log(e.sum(), new Map([[e, [e]]]), new Set([e]));
     const w = new W(1), l = new L(1), u = new U(1); l.add(0); l.add(1); u.add(0);
     console.log(new K(1).sum() + new K(2).twice(), "%s", new T(4)); console.log("%s", new T(4), new T(5), new S(1)); console.log(w, new W(2), w.sum(), l, u, new U(2));`,
    ["K"],
  ],
  [
    "arrays that undefined, holes and other keys get into",
    `class Late { constructor(x) { this.list = []; this.x = x; } add(v) { this.list.push(v); return this; } put(i, v) { this.list[i] = v; return this; } cut(n) { this.list.length = n; return this; } last() { return this.list.pop(); } }
     class Holes { constructor(x) { this.list = []; this.x = x; } put(i, v) { this.list[i] = v; return this; } sum() { return this.x + this.x + this.list.length; } }
     const a = new Late(1); console.log(a); a.add(1).add(undefined).add(2.5); console.log(a, a.x + a.list.length);
     a.cut(2); console.log(a); a.cut(5); console.log(a, a.list[1], a.list[4]); a.add(8).put(3, undefined); console.log(a, a.list.length);
     console.log(a.last(), a.last(), a.last(), a); a.put(9, 3).put(4, 1).put(2, 2); console.log(a, a.list[4], a.list[9]);
     a.put(-1, 4).put(1.5, undefined); console.log(a); a.cut(0); console.log(a); a.add(3); console.log(a, a.list[2]);
     const h = new Holes(2); h.put(2, 1).put(0, 5); console.log(h, h.sum()); h.put(6, 1).put(-2, 1); console.log(h, h.sum());`,
    ["Holes", "Late"],
  ],
  [
    "fields after an early return, and ones that a compound assignment makes",
    `class P { constructor(x) { this.a = x; if (x > 1) return; this.b = 2; } sum() { return this.a + this.a + this.a; } }
     class Q extends P { constructor(x) { super(x); this.c = 3; } all() { return this.c + this.a + this.c + this.sum(); } }
     class I { constructor(x) { this.init(x); this.c = 3; } init(x) { this.a = x; if (x > 1) return; this.b = 2; } sum() { return this.a + this.c + this.a + this.c; } }
     class N { constructor(x) { this.n++; this.m = x; } sum() { return this.m + this.m + this.m + this.m; } }
     class D { constructor(x) { [this.d] = [x]; this.m = x; } sum() { return this.m + this.d + this.m + this.d; } }
     console.log(new Q(1).all() + new Q(5).all(), new Q(1), new Q(5)); console.log(new I(1).sum() + new I(4).sum(), new I(1), new I(4));
     console.log(new N(1).sum(), new N(1), new D(2).sum(), new D(2));`,
    [],
  ],
  [
    "`Symbol.toPrimitive`, which `%s` and `%d` call",
    `class V { constructor(x) { this.x = x; this.n = 0; } sum() { return this.x + this.x + this.x + this.n; } [Symbol.toPrimitive](h) { this.n = h; return this === b ? 5 : 6; } }
     class K { constructor(x) { this.k = x; } sum() { return this.k + this.k + this.k + this.k; } }
     const a = new V(1), b = new V(2); console.log(a.sum() + b.sum() + new K(1).sum(), new K(2).sum(), new K(3));
     console.log("%s %d", a, b); console.log(a.sum(), b.sum(), a);`,
    ["K"],
  ],
  [
    "an unchanged array with undefined, read where a growing one is",
    `class A { constructor(x) { this.x = x; this.fix = [undefined, x]; this.grow = []; this.hole = [1, , 2]; } add(v) { this.grow.push(v); return this.x; } pick(c) { const l = c ? this.fix : this.grow; return l[1]; } sum() { return this.x + this.x + this.hole[2]; } }
     const a = new A(1), b = new A(2); a.add(4); a.add(5); b.add(3); b.add(7);
     console.log(a.sum() + b.sum() + a.pick(true) + b.pick(false), a, b);`,
    ["A"],
  ],
  [
    "`%j` of what is no plain object and holds structs",
    `class Set { constructor(x) { this.x = x; this.y = 2; } sum() { return this.x + this.y + this.x + this.y; } }
     class B extends Number { constructor(x) { super(7); this.v = x; } }
     const a = new Set(1), b = new Set(2), e = new Error("k"), d = new Date(0); delete e.stack; e.data = a; d.data = b;
     console.log(a.sum() + b.sum(), a); console.log("%j %j", a, e); console.log("%j %j", d, new B(b)); console.log("%j", [d, { a, b }]);`,
    ["Set"],
  ],
  [
    "code that runs where the console reads a name or a stack",
    `let n = 0;
     class K { constructor(x) { this.k = x; } sum() { return this.k + this.k + this.k + this.k + this.k + this.k + this.k + this.k; } }
     class N { static get name() { n++; k.k = "s"; return "Nn"; } constructor(x) { this.x = x; } sum() { return this.x + this.x; } }
     class M { static name = { toString() { n += 10; return "Mm"; } }; constructor(x) { this.x = x; } sum() { return this.x + this.x; } }
     const k = new K(1), a = new N(1), m = new M(3); console.log(k.sum() + a.sum() + m.sum(), a, m); console.log(n, k.sum(), k);
     const e = Object.defineProperty(new Error("q"), "stack", { get() { n += 100; k.k = true; return ""; } }); e.data = k;
     console.log(e); console.log(n, k.sum(), k);`,
    [],
  ],
  [
    "a flag that a descriptor says twice",
    `class A { constructor(x) { Object.defineProperty(this, "id", { enumerable: true, value: x, enumerable: false }); this.a = x; } sum() { return this.a + this.a + this.a + this.id; } }
     class V { constructor(x) { this.v = x; } sum() { return this.v + this.v + this.v + this.v + this.v + this.v; } }
     console.log(new A(1).sum() + new V(2).sum(), new A(1), new V(1));`,
    ["V"],
  ],
  [
    "a flag that a descriptor inherits",
    `Object.prototype.enumerable = true;
     class A { constructor(x) { Object.defineProperty(this, "id", { value: x }); this.a = x; } sum() { return this.a + this.a + this.a + this.id; } }
     console.log(new A(1).sum(), Object.keys(new A(1)).join());`,
    [],
  ],
  [
    "structs inside of ordinary objects",
    `class V { constructor(x) { this.x = x; this.y = 0; this.y += 1; } sum() { return this.x + this.y; } }
     const a = new V(1), b = new V(2), o = {}; o.k = a;
     const f = () => a; f.v = b;
     console.log(a.sum() + b.sum() + a.x + b.x, o, f, { ...o });
     console.log("%j", o);
     const show = console.log; show(a.x); [1].forEach((x) => console.log(x, a));`,
    ["V"],
  ],
  [
    "typed arrays (#10800)",
    `class A { constructor(array, size) { this.array = array; this.size = size; } get(i) { return this.array[i * this.size]; } }
     class G { constructor(position, index) { this.position = position; this.index = index; this.bytes = new Uint8Array(3); this.none = new Float32Array(0); } sum() { return this.position.get(1) + this.index.get(1) + this.bytes[1]; } }
     const list = []; for (let i = 0; i < 4; i++) list.push(i * 1.1, -i);
     const a = new G(new A(new Float32Array(list), 2), new A(new Uint16Array([1, 65537, 3]), 1)), b = new G(a.index, new A(new Int32Array(200), 2));
     b.bytes[1] = 300; console.log(a.sum() + b.sum()); console.log(a); console.log("b", b, [a.position]); console.log("%s", b);`,
    ["A", "G"],
  ],
];

const nodePrints = (source: string): string => {
  const lines: string[] = [];
  new Function("console", source)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
  return lines.join("");
};

describe("#9664 structs that the console prints", { timeout: 240_000 }, () => {
  it.each(PROGRAMS)("%s", async (_name, source, sealed) => {
    await yieldToRpc();
    const { result, names } = await structsIn(() =>
      compilePreparedBenchmark({ files: { "main.mjs": source }, entry: "main.mjs" }, { target: "standalone" }),
    );
    if (!result.ok) throw new Error(result.error);
    expect(printedBy(result.binary)).toBe(nodePrints(source));
    expect(names).toEqual(sealed);
  });

  it("says so where a format that the program puts together from single characters asks for `toJSON`", async () => {
    await yieldToRpc();
    const source = `class V { constructor(x) { this.x = x; } sum() { return this.x + this.x; } toJSON() { return 1; } }
      const a = new V(1), b = new V(2), format = String.fromCharCode(37) + "j";
      console.log(a.sum() + b.sum(), a);
      try { console.log(format, [a]); } catch (error) { console.log(error.message.slice(0, 27)); }`;
    const { result, names } = await structsIn(() =>
      compilePreparedBenchmark({ files: { "main.mjs": source }, entry: "main.mjs" }, { target: "standalone" }),
    );
    if (!result.ok) throw new Error(result.error);
    expect(names).toEqual(["V"]);
    expect(printedBy(result.binary)).toBe("6 V { x: 1 }\n%j of an object with toJSON\n");
  });
});
