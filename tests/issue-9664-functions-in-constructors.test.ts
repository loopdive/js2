// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9664: a constructor that makes functions has a body for direct calls beside its ordinary one, and so does every
 * constructor above it. A condition on a value that nothing has yet leaves its branch out.
 */
import { describe, it } from "vitest";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { check } from "./helpers/sealed-programs.js";

const LINKED = `
class E { constructor(x) { this._x = x; } cb() {} on(f) { this.cb = f; return this; } set x(v) { this._x = v; this.cb(); } get x() { return this._x; } copy(o) { this._x = o._x; return this; } }
`;

const PROGRAMS: readonly (readonly [name: string, source: string, sealed: readonly string[]])[] = [
  [
    "functions that link two fields, in an heir too",
    `${LINKED}
     class O { constructor(x) { const r = new E(x), q = new E(-x); let n = 0; function onR() { n++; q.copy(r); } const onQ = function () { n += 10; r.copy(q); }; r.on(onR); q.on(onQ); const count = (k) => n * k; this.r = r; this.q = q; this.count = count; this.id = x; } sum() { return this.r.x + this.q.x + this.count(100) + this.id; } }
     class G extends O { constructor(x) { super(x); this.isG = true; } }
     function test() { const a = new O(1), b = new G(2); let t = a.sum() + "," + b.sum(); a.r.x = 5; b.q.x = 7; a.r.x++; return t + "," + a.sum() + "," + b.sum() + "," + (a.count === b.count) + b.isG; }`,
    ["E", "G", "O"],
  ],
  [
    "arrows with the constructor's `this`",
    `class O { constructor(x) { this.x = x; this.get = () => this.x; } sum() { return this.x + this.get(); } }
     class G extends O { constructor(x) { super(x, 1); this.y = x; } }
     function test() { const a = new O(1), b = new G(2); a.x = 5; b.x = 9; const get = b.get; return [a.sum(), b.sum(), get(), b.y].join(); }`,
    ["G", "O"],
  ],
  [
    "arrows with the constructor's `arguments` and `new.target`",
    `class O { constructor(x) { this.x = x; this.get = () => this.x; this.all = () => arguments.length; this.made = () => new.target === O; } sum() { return this.x + this.get() + this.all(); } }
     class G extends O { constructor(x) { super(x, 1); this.y = x; } }
     function test() { const a = new O(1), b = new G(2); a.x = 5; b.x = 9; const get = b.get; return [a.sum(), b.sum(), get.call(a), a.made(), b.made(), b.y].join(); }`,
    [],
  ],
  [
    "functions in functions, one that calls itself, and one made in a loop",
    `class O { constructor(x) { this.x = x; let total = 0; const fs = [];
       for (let i = 0; i < 3; i++) fs.push(() => { total += i; return () => { total += x; return i; }; });
       function fact(k) { return k < 2 ? 1 : k * fact(k - 1); }
       this.run = function () { for (const f of fs) f()(); return total + fact(x) + this.x; }; } sum() { return this.x + this.x; } }
     function test() { const a = new O(3), b = new O(4); return [a.run(), a.run(), b.run(), a.sum() + b.sum(), a.run === b.run, a.run.name, a.run.length].join(); }`,
    ["O"],
  ],
  [
    "a constructor that throws",
    `class O { constructor(x) { if (x < 0) throw new RangeError("x" + x); this.x = x; this.f = () => x; } sum() { return this.x + this.f(); } }
     class G extends O { constructor(x) { super(x); this.y = 1; } sum() { return super.sum() + this.y; } }
     function attempt(make) { try { return make(); } catch (error) { return error.message; } }
     function test() { return [new O(1).sum(), new G(2).sum(), attempt(() => new O(-1).sum()), attempt(() => new G(-2).sum()), new O(3).sum()].join(); }`,
    ["G", "O"],
  ],
  [
    "a constructor that `Reflect` calls too",
    `class O { constructor(x) { this.x = x; this.f = () => x; } sum() { return this.x + this.f(); } }
     function test() { return [new O(3).sum(), Reflect.construct(O, [4]).sum()].join(); }`,
    [],
  ],
  [
    "a function whose default parameters and counters belong to one instance",
    `class O { constructor(x) { let n = x; this.x = x; this.next = (step = n) => (n += step); this.reset = () => { n = 0; return this; }; } sum() { return this.x + this.next(); } }
     function test() { const a = new O(1), b = new O(2); return [a.sum(), a.sum(), b.next(5), b.sum(), a.reset().sum(), b.sum()].join(); }`,
    ["O"],
  ],
  [
    "branches on a value that nothing has yet",
    `class M { constructor(a, b) { this.e = [1, 0]; this.p = null; if (a !== undefined) this.set(a, b); if (b) this.p = b; if (b != null) this.q = 1; } set(a, b) { this.e[0] = a; this.e[1] = b; return this; } }
     let k = null; const hook = undefined; function later() { return k; }
     function f(o) { if (o !== undefined) return 1; if (o) return 2; return 3; }
     function test() { let n = 0; const a = new M(), b = new M(); b.e[1] = 4;
       if (k) n += 1; if (hook !== void 0) n += 10; if (k !== null) n += 100; k = 5; if (later()) n += 1000; if (later() !== null && k != undefined) n += 10000;
       let x; for (let i = 0; i < 3; i++) { if (x !== undefined) n += 100000; if (x) n++; x = i; }
       return [a.e[0] + b.e[1], n, f(), f(...[]), [1].map(f)[0], a.p, a.q, a.e.length].join(); }`,
    ["M"],
  ],
];

describe("#9664 constructors that make functions", { timeout: 240_000 }, () => {
  it.each(PROGRAMS)("%s", async (_name, source, sealed) => {
    await yieldToRpc();
    await check(source, sealed);
  });
});
