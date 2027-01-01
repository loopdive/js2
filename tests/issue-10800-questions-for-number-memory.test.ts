// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10800: typed arrays stay memory of numbers where the program asks for their constructor or a list of their elements,
 * whether they are arrays, or prints them, makes them of a list, and where one place holds several kinds of them. Each
 * program runs on both backends and in the JS engine, and what `proven-arrays.ts` states holds in the engine.
 */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { answerAndTextOf, engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

interface Case {
  readonly source: string;
  /** How many accesses the program has, and how many of them reach memory of numbers or a proven array. */
  readonly accesses: readonly [proven: number, all: number];
}

/** An object around the typed array, as most programs have. */
const HOLDER = `
  class Holder {
    constructor(array, size) { this.array = array; this.size = size; this.count = array.length / size; }
    get(i) { return this.array[i * this.size]; }
    set(i, x) { this.array[i * this.size] = x; return this; }
    add(i, x) { return (this.array[i * this.size] += x); }
  }`;

const NUMBERS = "[0, -0, 1.1, -1.5, 65535.9, 65536, -32769, 2147483648, 4294967297, -4294967297, 1e300, NaN, Infinity]";

const PROGRAMS: Readonly<Record<string, Case>> = {
  "several kinds in one field": {
    source: `${HOLDER}
      const KINDS = [() => new Holder(new Float32Array(4), 1), () => new Holder(new Float64Array(4), 2),
        () => new Holder(new Int16Array(4), 1), () => new Holder(new Uint16Array(4), 1),
        () => new Holder(new Int32Array(4), 1), () => new Holder(new Uint32Array(4), 1)];
      function test() {
        for (const make of KINDS) {
          for (const x of ${NUMBERS}) {
            const held = make();
            t(() => held.set(1, x).get(1));
            t(() => held.add(1, 0.7));
            t(() => held.add(0, x));
            t(() => held.get(9));
          }
        }
        return out.join();
      }`,
    accesses: [3, 3],
  },
  "several kinds in a program without objects": {
    source: `
      const table = [new Float32Array(3), new Uint16Array(3), new Float64Array(3)];
      function put(array, i, x) { array[i] = x; return array[i]; }
      function test() { for (const array of table) for (const x of ${NUMBERS}) t(() => put(array, 1, x)); return out.join(); }`,
    accesses: [2, 2],
  },
  "several kinds that are filled and copied": {
    source: `${HOLDER}
      const held = [new Holder(new Float32Array([1.1, 2, 3]), 1), new Holder(new Uint16Array([65537, -1, 2.5]), 1),
        new Holder(new Int32Array(3), 1)];
      function test() {
        for (const one of held) for (const other of held) {
          one.array.fill(-70000.5);
          t(() => one.get(2));
          one.array.set(other.array);
          for (let i = 0; i < 3; i++) t(() => one.get(i));
          other.set(0, 70000.3);
        }
        return out.join();
      }`,
    accesses: [2, 3],
  },
  "a constructor that is asked for": {
    source: `${HOLDER}
      function scale(x, array) {
        switch (array.constructor) {
          case Float32Array: return x;
          case Uint32Array: return x / 4294967295;
          case Uint16Array: return x / 65535;
          default: throw new Error("no kind");
        }
      }
      const own = new Float64Array(2);
      function test() {
        for (const held of [new Holder(new Float32Array(2), 1), new Holder(new Uint16Array(2), 1),
          new Holder(new Uint32Array(2), 1), new Holder(new Int16Array(2), 1)]) {
          held.set(1, 300);
          t(() => scale(held.get(1), held.array));
          t(() => held.array.constructor.name);
          t(() => held.array.constructor === Uint16Array);
        }
        t(() => own.constructor === Float64Array);
        t(() => own.constructor.name + own[1]);
        return out.join();
      }`,
    accesses: [3, 4],
  },
  "a constructor of null": {
    source: `
      class Late { constructor() { this.d = null; } make() { this.d = new Float32Array(2); } }
      function test() {
        const late = new Late();
        t(() => late.d.constructor.name);
        t(() => Array.isArray(late.d));
        late.make();
        t(() => late.d.constructor.name);
        t(() => Array.isArray(late.d));
        late.d[1] = 1.1;
        t(() => late.d[1]);
        return out.join();
      }`,
    accesses: [2, 2],
  },
  "the question for an array": {
    source: `
      class Attribute {
        constructor(array) { if (Array.isArray(array)) throw new TypeError("array"); this.array = array; }
        get(i) { return this.array[i]; }
      }
      const attribute = new Attribute(new Float32Array(2));
      function test() {
        t(() => Array.isArray(attribute.array) ? "array" : "none");
        t(() => attribute.get(1));
        return out.join();
      }`,
    accesses: [1, 1],
  },
  "lists of the elements": {
    source: `${HOLDER}
      const held = [new Holder(new Float32Array([1.1, 2, 3]), 1), new Holder(new Uint16Array([65537, -1, 2.5]), 1)];
      const empty = new Int8Array(0), bytes = new Uint8Array([1, 257, 3]);
      function test() {
        for (const { array } of held) {
          t(() => Array.from(array).map((x) => x * 2).join("/"));
          t(() => Array.prototype.slice.call(array).join("/"));
        }
        t(() => Array.from(empty).length);
        t(() => JSON.stringify({ data: Array.from(bytes) }));
        t(() => Array.isArray(Array.from(bytes)));
        t(() => held[0].get(1) + bytes[1] + empty.length);
        return out.join();
      }`,
    accesses: [3, 5],
  },
  "a list of null and undefined": {
    source: `
      class Late { constructor(array) { this.d = array; } make() { this.d = new Float32Array([1.5, 2]); } }
      function test() {
        for (const late of [new Late(null), new Late(undefined)]) {
          t(() => Array.from(late.d).length);
          t(() => Array.prototype.slice.call(late.d).length);
          late.make();
          t(() => Array.from(late.d).join("/") + Array.prototype.slice.call(late.d)[0] + late.d[1]);
        }
        return out.join();
      }`,
    accesses: [1, 2],
  },
  "typed arrays of a list that is no memory itself": {
    source: `${HOLDER}
      class Geometry {
        constructor() { this.index = null; }
        setIndex(index) { this.index = Array.isArray(index) ? new Holder(new Uint16Array(index), 1) : index; return this; }
        read(i) { return this.index.get(i); }
      }
      const words = [], gaps = [7, , 3];
      for (let i = 0; i < 9; i++) words.push(i * 20000);
      const all = new Float32Array(new Set([1.1, 1.1, 2]));
      function test() {
        for (const list of [words, gaps]) {
          const geometry = new Geometry().setIndex(list);
          for (let i = 0; i < 10; i++) t(() => geometry.read(i));
          t(() => geometry.index.count);
        }
        t(() => all[1] * 10 + all.length);
        return out.join();
      }`,
    accesses: [2, 4],
  },
  "typed arrays of a list": {
    source: `${HOLDER}
      class FloatHolder extends Holder { constructor(list, size) { super(new Float32Array(list), size); } }
      class WordHolder extends Holder { constructor(list, size) { super(new Uint16Array(list), size); } }
      const places = [], words = [], none = [];
      for (let i = 0; i < 9; i++) { places.push(i * 1.1, -i); words.push(i * 20000); }
      const gaps = [1.5, , 3];
      function test() {
        const [a, b, c, d] = [new FloatHolder(places, 2), new WordHolder(words, 1), new FloatHolder(none, 1),
          new FloatHolder(gaps, 1)];
        places.push(7);
        t(() => a.count);
        for (let i = 0; i < 10; i++) { t(() => a.get(i)); t(() => b.get(i)); }
        t(() => c.count + c.array.length);
        t(() => d.get(1));
        t(() => d.count);
        return out.join();
      }`,
    accesses: [1, 3],
  },
};

/** Programs in which a typed array has to stay what it is in the language. */
const GENERAL: Readonly<Record<string, string>> = {
  "another property of the prototype": `
    Object.defineProperty(Object.getPrototypeOf(Float32Array.prototype), "constructor", { value: "other" });
    const d = new Float32Array(2);
    function test() { t(() => d.constructor.name); delete Float32Array.prototype.constructor; t(() => d.constructor); return out.join(); }`,
  "another iterator": `
    const d = new Float32Array([1, 2]);
    Float32Array.prototype[Symbol.iterator] = function* () { yield 7; };
    function test() { t(() => Array.from(d).join()); return out.join(); }`,
  "another iterator of the list": `
    const list = [1, 2, 3]; list.push(4);
    Array.prototype[Symbol.iterator] = function* () { yield 7; };
    const d = new Float32Array(list);
    function test() { t(() => d.length + d[0]); return out.join(); }`,
  "another slice": `
    const d = new Float32Array([1, 2]);
    Array.prototype.slice = function () { return [9]; };
    function test() { t(() => Array.prototype.slice.call(d).join()); return out.join(); }`,
  "a constructor of its own": `
    const d = new Float32Array(2); d.constructor = Array;
    function test() { t(() => d.constructor.name); return out.join(); }`,
  "a list of other values": `
    const list = ["1", 2]; list.push({ valueOf() { return 3; } });
    const d = new Float32Array(list);
    function test() { t(() => d[0] + d[1] + d[2]); return out.join(); }`,
  "bytes beside floats": `${HOLDER}
    const held = [new Holder(new Uint8Array(2), 1), new Holder(new Float32Array(2), 1)];
    function test() { for (const each of held) t(() => each.set(1, 300.1).get(1)); return out.join(); }`,
};

describe("#10800 questions for memory of numbers", () => {
  for (const [name, { source, accesses }] of Object.entries(PROGRAMS)) {
    const program = `${REPORT}${source}`;
    it(`${name}: what is stated holds`, () => {
      const checked = checkArrays(`${program}\ntest();`);
      expect(checked.thrown).toBeUndefined();
      expect(checked.wrong).toEqual([]);
      expect(checked.accesses).toEqual(accesses);
    });
  }
  describe.each(["standalone", "linear"])("%s", (target) => {
    it.each([...Object.entries(PROGRAMS).map(([name, { source }]) => [name, source]), ...Object.entries(GENERAL)])(
      "%s",
      async (_, source) => {
        const program = `${REPORT}${source}`;
        expect((await run(program!, "real", { target })).answer).toBe(engineAnswerOf(program!));
      },
    );
  });

  it("leaves the memory of the others in a program without structs", async () => {
    const source = `${REPORT}
      const world = {}; for (const k of ["a", "b", "c"]) world[k] = { n: k, v: k.length };
      function look(o) { let s = ""; for (const k in o) s += k + o[k].n + o[k].v; return s; }
      const q = { x: 1, y: 2 }; delete q.x; q[["z", "w"][0]] = 3;
      function gen(o) { return o.x + o.y + o.z + o.x + o.y + o.z + o.x + o.y + o.z + o.w + o.x + o.y; }
      const pixels = new Float32Array(40), other = new Float32Array(4), both = [pixels, new Float32Array(40)];
      function hot(a) { let s = 0; for (let i = 0; i < a.length; i++) { a[i] = a[i] * 0.5 + i; s += a[i]; } return s; }
      function test() {
        t(() => look(world)); t(() => gen(q)); t(() => hot(both[out.length % 2]));
        t(() => other.constructor.name + Array.isArray(other) + other[1]);
        return out.join();
      }`;
    const { answer, text } = await answerAndTextOf(source, "hot");
    expect(answer).toBe(engineAnswerOf(source));
    expect(text).toContain("array.set");
  });
});
