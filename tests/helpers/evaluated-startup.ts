// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9024, #9059) Top-level code runs while compiling, on both backends. Each program is compared with Node, which runs
// the same JavaScript, and says whether its module still runs that code when it starts.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";

type Run = () => number;
type Backend = "linear" | "standalone";

/** `source` declares `run`, whose calls are compared one after the other: what one leaves behind, the next one finds. */
async function compile(source: string, target: Backend): Promise<{ binary: Uint8Array; startsAtRunTime: boolean }> {
  // The compiler does not wait for anything, and vitest needs a turn between two compiles.
  await new Promise((resolve) => setTimeout(resolve));
  const program = typedEntryProgram(`${source}\nexport { run };`, [{ name: "run", arity: 0 }]);
  const build = await compilePreparedBenchmark(program, { target });
  if (!build.ok) throw new Error(build.error);
  return { binary: build.binary, startsAtRunTime: startsAtRunTime(build.binary) };
}

const START_SECTION = 8;
/** The number of data segments of a module with passive data. */
const DATA_COUNT_SECTION = 12;
/** The objects that the start function of a WasmGC program makes. The long texts of a program are one more. */
const OBJECT_SEGMENTS = 2;
export function startsAtRunTime(binary: Uint8Array): boolean {
  const sections = new Map<number, number>();
  for (let at = 8; at < binary.length; ) {
    const section = binary[at++]!;
    let size = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = binary[at++]!;
      size += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) break;
    }
    sections.set(section, binary[at]!);
    at += size;
  }
  return sections.has(START_SECTION) && (sections.get(DATA_COUNT_SECTION) ?? 0) < OBJECT_SEGMENTS;
}

const instantiate = (binary: Uint8Array): Run =>
  new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports.run as Run;
const inNode = (source: string): Run => new Function(`"use strict"; ${source}\nreturn () => Number(run());`)() as Run;

const PROGRAMS: Record<string, string> = {
  "a table and a counter": `
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c; }
    let calls = 0;
    function run() { return table[200] + ++calls; }`,
  "objects that refer to each other, and shared ones": `
    const a = { name: "a" }, b = { name: "b", other: a }; a.other = b; a.self = a;
    const list = [a, b, a, , undefined, null];
    function run() {
      a.other.name += "!";
      return (list[0] === a) + 2 * (a.other.other === list[2]) + 4 * (a.self.self === a) + 8 * (3 in list) + 16 * b.name.length;
    }`,
  "strings: joined, cut and with other characters": `
    let joined = ""; for (let i = 0; i < 50; i++) joined += "part" + i + "\\u00e4\\u{1f600}";
    const cut = joined.slice(11, 90), words = joined.split("part");
    function run() { joined += cut; return joined.length * 1000 + words.length + joined.indexOf(cut, 5) + cut.charCodeAt(7); }`,
  "classes with private state, accessors and statics": `
    class Shape { #n; static made = 0; constructor(n) { this.#n = n; Shape.made++; } get n() { return this.#n; } set n(v) { this.#n = v * 2; } area() { return 1; } }
    class Square extends Shape { area() { return this.n * this.n; } }
    const shapes = [new Square(3), new Shape(4)];
    function run() { shapes[0].n = shapes[0].n + 1; shapes.push(new Square(2)); return shapes.reduce((sum, s) => sum + s.area(), 0) * 100 + Shape.made; }`,
  "Map, Set, Symbol, BigInt and Date": `
    const key = {}, symbol = Symbol("s"), map = new Map([[key, 1], ["k", 2], [symbol, 3], [NaN, 4]]), set = new Set("hello");
    map.delete("k"); const big = 2n ** 100n; const day = new Date(86400000);
    function run() { map.set("more" + map.size, 1); set.add(set.size); return map.get(key) + map.get(symbol) * 10 + map.get(NaN) * 100 + map.size * 1000 + set.size * 1e5 + Number(big % 97n) + day.getTime(); }`,
  "closures and suspended generators": `
    const makers = [1, 2, 3].map((n) => { let sum = n; return () => (sum += n); });
    const it = (function* () { let n = 0; try { while (true) n += yield n; } finally { n = -1; } })(); it.next(); it.next(5); makers[1]();
    function run() { return it.next(2).value * 100 + makers[1]() * 10 + makers[2](); }`,
  "a pattern with lastIndex": `
    const pattern = /(\\d+)-(?<rest>[a-z]+)/g, text = "12-ab 345-cde 6-f"; pattern.exec(text);
    function run() { const m = pattern.exec(text); return m ? m.index * 100 + m.groups.rest.length * 10 + pattern.lastIndex : -1; }`,
  "changed built-ins and frozen objects": `
    Array.prototype.last = function () { return this[this.length - 1]; };
    const frozen = Object.freeze({ x: 1, inner: { y: 2 } }), bare = Object.create(null, { z: { value: 7 } });
    function run() { try { frozen.x = 5; } catch (e) { frozen.inner.y += e instanceof TypeError ? 10 : 0; } return [1, 2].last() + frozen.inner.y + bare.z; }`,
  "numbers of every kind": `
    const values = [0, -0, NaN, Infinity, -Infinity, 5e-324, 2 ** 53, -1.5, 2147483648], bytes = new Uint8Array(new Float64Array(values).buffer);
    let last = -0, none = NaN;
    function run() { return values.reduce((n, v, i) => n + (Object.is(v, v) && v === v ? i : 0), 0) + (1 / last === -Infinity) * 100 + (none !== none) * 1000 + bytes[15]; }`,
  "long arrays, and holes": `
    const numbers = Array.from({ length: 1200 }, (_, i) => i * 1.5), sparse = [1, , "three"], bytes = new Uint8Array(11000).fill(7);
    sparse[40] = numbers; bytes[10999] = 9;
    function run() { numbers.push(numbers.length); return sparse[40].length + numbers[1199] + (1 in sparse) + sparse.length * 1e5 + bytes[10999] * bytes[5]; }`,
  "arrays with more numbers than code can list": `
    const bytes = new Uint8Array(20000), wide = new Float64Array(10500), words = new Int32Array(10500), empty = new Uint16Array(15000);
    for (let i = 0; i < 20000; i++) bytes[i] = Math.imul(i, i) % 251;
    for (let i = 0; i < 10490; i++) wide[i] = i % 3 ? -i / 7 : NaN;
    words[0] = -5; words[10499] = 2 ** 31;
    let calls = 0;
    function run() {
      empty[14999] += ++calls; bytes[300]++;
      return bytes[19999] + bytes[300] * 2 + wide[10489] + wide[10499] + (wide[3] !== wide[3]) + words[0] + words[10499] + words.length + empty[14999];
    }`,
  "a table that takes many steps": `
    const vowel = /[aeiou\u00e4\u00f6\u00fc\u0400-\u0410]/, table = new Int32Array(2048);
    for (let c = 0; c < 65536; c++) if (vowel.test(String.fromCharCode(c))) table[c >> 5] |= 1 << (c & 31);
    let calls = 0;
    function run() { return table[3] + table[32] * ++calls + table[7]; }`,
  "long strings that are copied often": `
    let sum = 0; const s = "abcdefgh".repeat(1000);
    for (let i = 0; i < 6000; i++) { const t = s + i; sum += t.charCodeAt(8000); }
    function run() { return ++sum; }`,
  "variables that keep their object, and others beside them": `
    const list = [], table = { first: null, count: 0 }, text = "fixed" + list.length;
    let last = null, late, changes = 0;
    function run() {
      for (let i = 0; i < 40000; i++) { last = { i, before: { i, text: text + i } }; if (i % 8000 === 0) { list.push(last); table.first ??= last; } }
      late ??= { changes: ++changes }; table.count += list.length; table["key" + changes] = late;
      return list.reduce((sum, { i, before }) => sum + i + before.text.length, table.count) + table.first.before.i + last.i + late.changes + table.key1.changes;
    }`,
  "an error that is caught, and loops that leave through it": `
    let caught = 0;
    function deep(n) { for (const x of [1, 2, 3]) { const waste = new Array(3000).fill({ x }); if (n === 0) throw new Error("e" + waste.length); deep(n - 1); } }
    for (let i = 0; i < 3; i++) try { deep(5); } catch (e) { caught += e.message.length; }
    let kept = [];
    function run() { for (let i = 0; i < 2000; i++) kept = [i, kept.length, "text" + i]; return caught + kept[0] + kept[2].length; }`,
};

/** The tests for one backend, which has a file of its own so that both can run at once. */
export function describeEvaluatedStartup(target: Backend): void {
  describe("top-level code that runs while compiling", () => {
    it.each(Object.entries(PROGRAMS))("%s", async (_, source) => {
      const { binary, startsAtRunTime } = await compile(source, target);
      expect(startsAtRunTime).toBe(false);
      const [wasm, node] = [instantiate(binary), inNode(source)];
      for (let call = 0; call < 4; call++) expect(wasm()).toBe(node());
      // Another instance begins where the first one began.
      expect(instantiate(binary)()).toBe(inNode(source)());
    });

    it("leaves out what the start used and nothing refers to any more", async () => {
      const build = (items: number) =>
        compile(
          `const n = Array.from({ length: ${items} }, (_, i) => "item" + i).join().length; function run() { return n; }`,
          target,
        );
      const [small, large] = [await build(10), await build(20000)];
      expect(instantiate(large.binary)()).toBe(Array.from({ length: 20000 }, (_, i) => "item" + i).join().length);
      expect(Math.abs(large.binary.length - small.binary.length)).toBeLessThan(1000);
    });
  });

  describe("top-level code that stays at run time", () => {
    it("throws where the module starts, not in the compiler", async () => {
      const { binary, startsAtRunTime } = await compile(
        `function run() { return 1; } if (run()) throw new Error("no");`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
      expect(() => instantiate(binary)).toThrow();
    });
    it("does not end", async () => {
      const { startsAtRunTime } = await compile(
        `let n = 0; const o = {}; while (o) n++; function run() { return n; }`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
    });
    it("does much in few passes", async () => {
      const work = Array.from({ length: 150 }, (_, k) => `s = (s * 1.0001 + ${k}) / (s + 3.7);`).join("");
      const { startsAtRunTime } = await compile(
        `const o = { s: 1 }; function f(n) { let s = 1.5; for (let i = 0; i < n; i++) { ${work} } return s; } o.s = f(2e7); function run() { return o.s; }`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
    });
    it("leaves a string that is larger than the program", async () => {
      const { binary, startsAtRunTime } = await compile(
        `let a = ""; for (let i = 0; i < 200000; i++) a += String.fromCharCode(97 + (i % 26)); function run() { return a.length; }`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
      expect(instantiate(binary)()).toBe(200000);
    });
    it("throws without end", async () => {
      const began = performance.now();
      const { startsAtRunTime } = await compile(
        `const e = new Error("e"); let n = 0; function f() { throw e; } while (n >= 0) { try { f(); } catch (x) { n++; } } function run() { return n; }`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
      expect(performance.now() - began).toBeLessThan(8000);
    });
    it("copies without end", async () => {
      const { startsAtRunTime } = await compile(
        `const a = new Uint8Array(1 << 24); let n = 0; while (a) { a.copyWithin(1, 0); n++; } function run() { return n; }`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
    });
    it("leaves more than is worth storing", async () => {
      const { binary, startsAtRunTime } = await compile(
        `const all = []; for (let i = 0; i < 40000; i++) all.push({ i }); function run() { return all[39999].i; }`,
        target,
      );
      expect(startsAtRunTime).toBe(true);
      expect(instantiate(binary)()).toBe(39999);
    });
  });
}
