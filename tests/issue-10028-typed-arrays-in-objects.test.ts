// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10028: typed arrays that the fields of objects hold and that functions are given are memory of numbers. Each program
 * runs on both backends and in the JS engine, and what `proven-arrays.ts` states of its arrays holds in the engine.
 * `issue-10028-threads-for-typed-arrays-in-objects.test.ts` divides loops over them.
 */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { checkStructs } from "./helpers/sealed-claims.js";
import { engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

const SUM = "function sum(d) { let s = 0; for (let i = 0; i < d.length; i++) s = s * 3 + d[i]; return s; }";

interface Case {
  readonly source: string;
  /** How many accesses the program has, and how many of them reach memory of numbers. */
  readonly accesses: readonly [proven: number, all: number];
}

/** Programs whose arrays are proven, all but the accesses that the numbers leave out. */
const PROGRAMS: Readonly<Record<string, Case>> = {
  "in fields of every kind": {
    source: `${SUM}
      class Public { data = new Float64Array(5); set(i, x) { this.data[i] = x; } get(i) { return this.data[i]; } }
      class Private {
        #data = new Uint16Array(5); static counts = new Int32Array(2);
        set(i, x) { this.#data[i] = x; Private.counts[i & 1]++; } get(i) { return this.#data[i]; }
      }
      class Given { constructor(data = new Uint8Array(3)) { this.data = data; } }
      function bytes(n) { const data = new Uint8Array(n); return { data, n }; }
      function test() {
        for (const each of [new Public(), new Private()]) {
          for (let i = 0; i < 7; i++) each.set(i, i * 1.5 - 1);
          for (let i = 0; i < 7; i++) t(() => each.get(i));
        }
        t(() => Private.counts[0] * 10 + Private.counts[1]);
        const [own, given] = [new Given(), new Given(new Uint8Array(4))];
        own.data[2] = 257; given.data[3] = -1;
        t(() => sum(own.data) * 1000 + sum(given.data));
        const made = bytes(3); made.data[1] = 7;
        t(() => sum(made.data) + made.n);
        return out.join();
      }`,
    accesses: [11, 11],
  },
  "in fields that are null or undefined at first": {
    source: `
      let log = 0;
      function noted(x) { log = log * 10 + x; return x; }
      class Late {
        constructor(isNull) { this.d = isNull ? null : undefined; }
        make() { this.d = new Float32Array(3); }
        what() { return this.d === null ? "null" : this.d === undefined ? "undefined" : "array"; }
        free() { this.d = null; }
      }
      function test() {
        for (const late of [new Late(true), new Late(false)]) {
          t(() => late.what());
          t(() => late.d[0]);
          t(() => (late.d[noted(1)] = noted(2)));
          t(() => late.d.length);
          late.make();
          t(() => (late.d[noted(1)] = noted(2) + 0.1));
          t(() => late.d[1]);
          t(() => late.what());
          late.free();
          t(() => { late.d.fill(1); });
        }
        return out.join() + log;
      }`,
    accesses: [4, 4],
  },
  "under keys that name no element": {
    source: `
      class Memory {
        constructor(n) { this.d = new Float64Array(n); }
        at(k) { return this.d[k]; }
        put(k, x) { this.d[k] = x; }
        next(k) { return this.d[k]++; }
        add(k, x) { return (this.d[k] += x); }
      }
      const KEYS = [0, 0.5, 1.5, -1, 3, 4, NaN, -0, 1e10, 4294967296, 4294967295, -4294967296, 2147483648, Infinity];
      function test() {
        const m = new Memory(4);
        m.put(0, 1); m.put(3, 9);
        for (const key of KEYS) t(() => m.at(key));
        for (const key of KEYS) t(() => m.next(key));
        for (const key of KEYS) t(() => m.add(key, 0.25));
        for (const key of KEYS) m.put(key, 100 + key);
        for (const key of KEYS) t(() => m.at(key));
        return out.join();
      }`,
    accesses: [4, 4],
  },
  "under keys that are elements themselves": {
    source: `
      class Memory {
        constructor(n) { this.keys = new Uint8Array(n); this.d = new Float64Array(n); this.counts = new Uint16Array(n); }
        run(o, step) {
          let s = 0;
          for (let i = 0; i < this.d.length; i++) {
            s = s * 3 + this.d[o.keys[i * step]];
            this.counts[o.keys[i * step]] = i;
            this.d[i] = 3 + this.d[o.keys[i]];
          }
          return s;
        }
      }
      function test() {
        const m = new Memory(7), o = new Memory(5);
        for (let i = 0; i < 7; i++) { m.keys[i] = i * 3; o.keys[i] = 6 - i; m.d[i] = i + 0.5; }
        t(() => m.run(o, 1)); t(() => m.run(m, 1)); t(() => m.run(o, 2));
        t(() => m.d.length); t(() => { m.counts.fill(9, 5); });
        for (let i = 0; i < 7; i++) { t(() => m.d[i]); t(() => o.d[i]); }
        return out.join();
      }`,
    accesses: [12, 12],
  },
  "of every element type": {
    source: `
      class Bytes { constructor(n) { this.d = new Uint8Array(n); } }
      class Signed { constructor(n) { this.d = new Int8Array(n); } }
      class Shorts { constructor(n) { this.d = new Int16Array(n); } }
      class Units { constructor(n) { this.d = new Uint16Array(n); } }
      class Words { constructor(n) { this.d = new Int32Array(n); } }
      class Unsigned { constructor(n) { this.d = new Uint32Array(n); } }
      class Floats { constructor(n) { this.d = new Float32Array(n); } }
      const VALUES = [1.5, -1, 127, 128, 255.5, 256, 65535, 65536, 2147483648, 4294967295, 1e20, NaN, -Infinity, -0];
      function test() {
        const a = new Bytes(2), b = new Signed(2), c = new Shorts(2), d = new Units(2);
        const e = new Words(2), f = new Unsigned(2), g = new Floats(2);
        for (const x of VALUES) {
          a.d[1] = x; b.d[1] = x; c.d[1] = x; d.d[1] = x; e.d[1] = x; f.d[1] = x; g.d[1] = x;
          t(() => [a.d[1], b.d[1], c.d[1], d.d[1], e.d[1], f.d[1], g.d[1]].join("/"));
          t(() => (a.d[0] = x) + (f.d[0] = x));
        }
        return out.join();
      }`,
    accesses: [16, 16],
  },
  "of lengths that numbers and other values give": {
    source: `${SUM}
      class Sized { constructor(n) { this.d = new Int16Array(n); } get size() { return this.d.length; } }
      function test() {
        for (const n of [4, 3.7, undefined, -0.5, NaN]) t(() => new Sized(n).size);
        t(() => new Sized(-1).size);
        class Table { constructor(x) { this.d = new Uint8Array([x, x * 2, x + 300, -x]); } }
        for (let i = 0; i < 4; i++) t(() => sum(new Table(i).d));
        return out.join();
      }`,
    accesses: [1, 1],
  },
  "that fill and set write": {
    source: `${SUM}
      class Memory {
        constructor(n) { this.d = new Float64Array(n); this.b = new Uint8Array(n); this.same = this.d; }
        clear(x) { this.d.fill(x); }
        part(from, to) { this.d.fill(3, from, to); }
        copy(o, at) { this.d.set(o.d, at); }
        round() { this.b.set(this.d); }
        self() { this.same.set(this.d); }
      }
      function total(b) { let s = 0; for (let i = 0; i < b.length; i++) s = s * 5 + b[i]; return s; }
      function test() {
        const [m, o] = [new Memory(6), new Memory(3)];
        m.clear(1.5); t(() => sum(m.d));
        m.part(1, 3); m.part(-1, 9); m.part(4, 2); t(() => sum(m.d));
        o.d[1] = 260.9; o.d[2] = -1;
        m.copy(o, 2); t(() => sum(m.d));
        t(() => m.copy(o, 4)); t(() => m.copy(o, -1));
        m.round(); t(() => total(m.b));
        m.self(); t(() => sum(m.d));
        return out.join();
      }`,
    accesses: [4, 4],
  },
  "that several fields and functions share": {
    source: `${SUM}
      class Pair {
        constructor(n) { this.a = new Float64Array(n); this.b = new Float64Array(n); this.c = this.a; }
        swap() { const t = this.a; this.a = this.b; this.b = t; }
        pick(isFirst) { return isFirst ? this.a : this.b; }
        grow() { this.b = new Float64Array(8); return 1; }
        carry() { for (let i = 1; i < this.c.length; i++) this.c[i] = this.a[i - 1] + 1; return this.a[this.a.length - 1]; }
      }
      function test() {
        const p = new Pair(5);
        p.a[0] = 2; p.b[0] = 3;
        t(() => p.carry());
        t(() => [p.a === p.c, p.a === p.b, p.a !== null, !p.b].join("/"));
        p.swap(); p.pick(true)[1] = 40; p.pick(false)[1] = 50;
        t(() => sum(p.a) + sum(p.b) * 1000 + sum(p.c));
        const old = p.b;
        p.b[1] = p.grow() + 6;
        t(() => old[1] * 100 + p.b.length * 10 + p.b[1]);
        return out.join();
      }`,
    accesses: [11, 11],
  },
  "that objects of several classes, arrays and closures hold": {
    source: `${SUM}
      class Shape {
        constructor(n) { this.d = new Float64Array(n); }
        weight(i) { return 1; }
        total() { let s = 0; for (let i = 0; i < this.d.length; i++) s += this.d[i] * this.weight(i); return s; }
        *each() { for (let i = 0; i < this.d.length; i++) yield this.d[i]; }
      }
      class Heavy extends Shape { weight(i) { return i * 2; } }
      class Rows { constructor(n) { this.rows = []; for (let i = 0; i < n; i++) this.rows.push(new Float64Array(n)); } }
      function visit(d, f) { for (let i = 0; i < d.length; i++) f(d[i], i); }
      function test() {
        for (const o of [new Shape(4), new Heavy(4)]) {
          for (let i = 0; i < 4; i++) o.d[i] = i + 0.5;
          t(() => o.total());
          let s = 0; for (const x of o.each()) s = s * 3 + x;
          visit(o.d, (x, i) => { s += x * i; });
          t(() => s);
        }
        const { rows } = new Rows(3);
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) rows[i][j] = i * j;
        t(() => rows.map((row) => sum(row)).join("/"));
        return out.join();
      }`,
    accesses: [7, 7],
  },
  "that change while a counted loop reads them": {
    source: `
      let shared;
      class Memory {
        constructor(n) { this.d = new Float64Array(n); }
        shrink() { this.d = new Float64Array(2); shared = this.d; }
        byField() { let s = 0; for (let i = 0; i < this.d.length; i++) { if (i === 3) this.shrink(); s += this.d[i]; } return s; }
        byClosure() {
          let d = this.d, s = 0;
          const go = () => { this.shrink(); d = this.d; };
          for (let i = 0; i < d.length; i++) { if (i === 3) go(); s += d[i]; }
          return s;
        }
        byGlobal() {
          shared = this.d; let s = 0;
          for (let i = 0; i < shared.length; i++) { if (i === 3) this.shrink(); s += shared[i]; }
          return s;
        }
        byIndex() {
          const d = this.d; let s = 0;
          function jump() { i += 100000; }
          for (var i = 0; i < d.length; i++) { if (i === 3) jump(); s += d[i]; }
          return s;
        }
      }
      function test() {
        t(() => new Memory(5000).byField()); t(() => new Memory(5000).byClosure());
        t(() => new Memory(5000).byGlobal()); t(() => new Memory(5000).byIndex());
        return out.join();
      }`,
    accesses: [4, 4],
  },
};

/** Uses that the memory does not answer: the arrays stay what they were, and so do the answers. */
const OTHERS: Readonly<Record<string, Case>> = {
  "iterated, sorted and searched": {
    source: `
      class Memory { constructor(n) { this.d = new Float64Array(n); } }
      function test() {
        const m = new Memory(4); m.d[1] = 5; m.d[0] = 7;
        const [p, q] = m.d; t(() => p * 10 + q);
        let s = 0; for (const x of m.d) s = s * 9 + x; t(() => s);
        m.d.sort(); t(() => m.d.map((x) => x * 2).join("/")); t(() => m.d.indexOf(5)); t(() => m.d.slice(1).length);
        return out.join();
      }`,
    accesses: [0, 2],
  },
  "of several element types in one field": {
    source: `
      class Memory { constructor(isFloat, n) { this.d = isFloat ? new Float64Array(n) : new Int32Array(n); } }
      function test() {
        const [a, b] = [new Memory(true, 3), new Memory(false, 3)];
        a.d[0] = 1.5; b.d[0] = 1.5; t(() => a.d[0] * 10 + b.d[0]);
        return out.join();
      }`,
    accesses: [4, 4],
  },
  "with a view of their bytes": {
    source: `
      class Memory { constructor(n) { this.d = new Float64Array(n); this.bytes = new Uint8Array(this.d.buffer); } }
      function test() { const m = new Memory(1); m.d[0] = 1; t(() => m.bytes[7] * 1000 + m.bytes[6]); return out.join(); }`,
    accesses: [0, 3],
  },
  "made of a literal with a hole": {
    source: `
      class Memory { constructor() { this.d = new Float64Array([, 1.5]); this.bytes = new Uint8Array([4, , 1]); } }
      function test() {
        const m = new Memory();
        t(() => m.d[0]); t(() => m.d[1] * 10 + m.d.length); t(() => m.bytes[0] * 100 + m.bytes[1] * 10 + m.bytes[2]);
        return out.join();
      }`,
    accesses: [0, 5],
  },
  "with a property that has no index": {
    source: `
      class Memory { constructor(n) { this.d = new Float64Array(n); } at(k) { return this.d[k]; } put(k, x) { this.d[k] = x; } }
      function test() {
        const m = new Memory(3), keys = [0, 1];
        m.put(keys[7], 42); t(() => m.at(keys[8])); t(() => m.at(0));
        return out.join();
      }`,
    accesses: [2, 4],
  },
};

describe("#10028 typed arrays in objects", { timeout: 120_000 }, () => {
  const cases = Object.entries({ ...PROGRAMS, ...OTHERS });
  it.each(cases)("%s are what is stated of them", (_, { source, accesses }) => {
    // Nothing is stated of code that no export runs.
    const program = `${REPORT}${source.replace(/^ *function test/m, "export function test")}`;
    const { wrong, thrown, ...arrays } = checkArrays(program, "test()");
    expect({ wrong, thrown, accesses: arrays.accesses }).toEqual({ wrong: [], thrown: undefined, accesses });
    expect(checkStructs(program, "test()")).toMatchObject({ wrong: [], thrown: undefined });
  });

  it.each(cases)("%s answer as in the JS engine", async (_, { source }) => {
    const program = `${REPORT}${source}`;
    const expected = engineAnswerOf(program);
    for (const target of ["standalone", "linear"])
      expect({ target, answer: (await run(program, "real", { target })).answer }).toEqual({ target, answer: expected });
  });

  /** The dynamic value has a meaning for the bits of some NaN, and an element can have any. */
  it("read every NaN of a float32 as the number", async () => {
    const source = `${REPORT}
      const bits = new Uint32Array(1), floats = new Float32Array(bits.buffer);
      class Memory { constructor() { this.last = [0]; } read() { this.last[0] = floats[0]; return this.last[0]; } }
      function test() {
        const memory = new Memory();
        for (const each of [0x7fc00000, 0x7fc00001, 0xffc00000, 0xffffffff, 0x7f800001, 0x7fffffff, 0xff800000, 0x3fc00000, 0x80000000]) {
          bits[0] = each;
          t(() => memory.read()); t(() => typeof id(floats[0])); t(() => 1 / id(floats[0])); t(() => id(floats[0]) === floats[0]);
        }
        return out.join();
      }`;
    const expected = engineAnswerOf(source);
    for (const target of ["standalone", "linear"])
      expect({ target, answer: (await run(source, "real", { target })).answer }).toEqual({ target, answer: expected });
  });
});
