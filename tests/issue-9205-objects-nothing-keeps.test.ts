// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9205) On linear memory, a function gives back the instances that nothing keeps when it returns. Each program makes
// two more instances behind the one it looks at, which would show in it if its memory were theirs.
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { sealedLayouts } from "../src/ir/analysis/object-flow/sealed-layouts.js";
import { temporaries } from "../src/ir/analysis/object-flow/temporaries.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

/** `D` with two fields, and what the program does with one. `run` sums up what it finds. */
const program = (code: string): string => `
function D(a, b) { this.a = a; this.b = b; }
function other() { var d = new D(1000, 2000); return d.a + d.b; }
function sum(d) { return d ? d.a * 10 + d.b : 0; }
${code}
export function run() { var found = test(); other(); other(); return found; }`;

/** The names of the constructors whose instances the analysis takes for temporary. */
function temporaryIn(source: string): string[] {
  const { entryFile, checker } = analyzeMultiSource({ "./a.js": source }, "./a.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true });
  return [...temporaries(known, sealedLayouts(known).sealed)].map(({ name }) => name).sort();
}

const engineAnswer = (source: string): number => new Function(`${source.replace("export ", "")}\nreturn run();`)();

/** Runs the program several times: a later call from the host starts with the memory of the earlier ones. */
async function answers(
  source: string,
  calls = 2,
): Promise<{ answers: number[]; reuses: boolean; megabytes: number; bytes: number }> {
  const options = { target: "linear", optimizeLevel: 0 } as never;
  const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), options);
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
  const module = binaryen.readBinary(built.binary);
  module.setFeatures(binaryen.Features.All);
  module.addMemoryExport("0", "memory");
  const { instance } = await WebAssembly.instantiate(module.emitBinary() as BufferSource, {});
  const { run, memory } = instance.exports as { run(): number; memory: WebAssembly.Memory };
  const found = Array.from({ length: calls }, () => run());
  const names = new TextDecoder("latin1").decode(built.binary);
  return {
    answers: found,
    reuses: names.includes("__new_temporary_"),
    megabytes: memory.buffer.byteLength / 2 ** 20,
    bytes: built.binary.length,
  };
}

async function check(source: string, isTemporary: boolean): Promise<void> {
  expect(temporaryIn(source)).toEqual(isTemporary ? ["D"] : []);
  const answer = engineAnswer(source);
  expect(await answers(source)).toMatchObject({ answers: [answer, answer], reuses: isTemporary });
}

describe("#9205 instances that nothing keeps", { timeout: 120_000 }, () => {
  it.each([
    ["handed to a function and read", "function test() { var d = new D(1, 2); return sum(d); }"],
    [
      "next to properties with the names of a local and of `arguments`",
      `function f(o, d) { o.arguments = o.d; return function () { return { d: o.arguments }.d; }; }
       function test() { var d = new D(1, 2), o = { d: 5 }; return f(o, d)() + sum(d) + o.arguments; }`,
    ],
    ["never given a name", "function test() { return sum(new D(1, 2)) + sum(new D(3, 4)); }"],
    [
      "written by a callee",
      "function set(d) { d.a = 7; d.b += 2; } function test() { var d = new D(1, 2); set(d); return sum(d); }",
    ],
    [
      "made or handed in",
      `function deep(n, d) { var own = !d; if (own) d = new D(0, 0); d.a += n; if (n > 0) deep(n - 1, n % 2 ? d : null);
       return own ? d.a : -1; } function test() { return deep(7, null); }`,
    ],
    [
      "held by several names, tested and compared",
      `function test() { var d = new D(1, 2), e = d, f; f = e; if (f === d && !(typeof e === "undefined")) f.a = 5;
       for (; e; e = null) f.b = 3; return sum(f || d) + (e ? 1 : 0); }`,
    ],
    [
      "the `this` of a method",
      `D.prototype.twice = function () { this.a *= 2; return this.half(); }; D.prototype.half = function () { return this.a / 4; };
       function test() { var d = new D(6, 2); return d.twice() + d.a; }`,
    ],
    [
      "made in a loop",
      "function test() { var s = 0, last; for (var i = 0; i < 5; i++) { var d = new D(i, s); if (i === 2) last = d; s += d.a; } return s + sum(last) + sum(d); }",
    ],
    [
      "still in use when an inner function throws",
      `function fail(d) { d.a = 9; throw d.b; } function test() { var d = new D(1, 2), n = 0; try { fail(d); } catch (e) { n = e; }
       return other() + sum(d) + n; }`,
    ],
    [
      "in the arguments of a call that ends the function",
      "function last(d, n) { return n ? last(new D(n, d.a), n - 1) : sum(d); } function test() { return last(new D(1, 2), 5); }",
    ],
  ])("%s", (_, code) => check(program(code), true));

  it.each([
    [
      "returned",
      "function make() { return new D(1, 2); } function test() { var d = make(); other(); other(); return sum(d); }",
    ],
    [
      "a global",
      "var g; function make() { g = new D(1, 2); } function test() { make(); other(); other(); return sum(g); }",
    ],
    [
      "a property",
      "function test() { var o = {}; (function () { o.d = new D(1, 2); })(); other(); other(); return sum(o.d); }",
    ],
    [
      "a shorthand property",
      "function make() { var d = new D(1, 2); return { d }; } function test() { var o = make(); other(); other(); return sum(o.d); }",
    ],
    [
      "an element",
      "function make() { return [new D(1, 2)]; } function test() { var l = make(); other(); other(); return sum(l[0]); }",
    ],
    [
      "pushed",
      "function make(l) { l.push(new D(1, 2)); } function test() { var l = []; make(l); other(); other(); return sum(l[0]); }",
    ],
    [
      "spread",
      "function make() { var d = new D(1, 2); return [...[d]]; } function test() { var l = make(); other(); other(); return sum(l[0]); }",
    ],
    [
      "a field of another instance",
      "function E(d) { this.d = d; } function make() { return new E(new D(1, 2)); } function test() { var e = make(); other(); other(); return sum(e.d); }",
    ],
    [
      "a variable of a closure",
      "function make() { var d = new D(1, 2); return function () { return sum(d); }; } function test() { var f = make(); other(); other(); return f(); }",
    ],
    [
      "a parameter that a closure uses",
      "function hold(d) { return () => sum(d); } function make() { return hold(new D(1, 2)); } function test() { var f = make(); other(); other(); return f(); }",
    ],
    [
      "the `this` of an arrow function",
      "D.prototype.later = function () { return () => sum(this); }; function make() { return new D(1, 2).later(); } function test() { var f = make(); other(); other(); return f(); }",
    ],
    [
      "bound",
      "function make() { return sum.bind(null, new D(1, 2)); } function test() { var f = make(); other(); other(); return f(); }",
    ],
    [
      "the `arguments` of a call",
      "function all() { return arguments; } function make() { return all(new D(1, 2)); } function test() { var l = make(); other(); other(); return sum(l[0]); }",
    ],
    [
      "a rest parameter",
      "function all(...l) { return l; } function make() { return all(new D(1, 2)); } function test() { var l = make(); other(); other(); return sum(l[0]); }",
    ],
    [
      "thrown",
      "function make() { throw new D(1, 2); } function test() { var d; try { make(); } catch (e) { d = e; } other(); other(); return sum(d); }",
    ],
    [
      "the result of a method",
      "D.prototype.self = function () { return this; }; function make() { return new D(1, 2).self(); } function test() { var d = make(); other(); other(); return sum(d); }",
    ],
    [
      "what `||` gives",
      "var g; function make(d) { g = d || new D(1, 2); } function test() { make(null); other(); other(); return sum(g); }",
    ],
    [
      "a default value",
      "function make(d = new D(1, 2)) { return d; } function test() { var d = make(); other(); other(); return sum(d); }",
    ],
    [
      "a key of a Map",
      "var m = new Map(); function make() { m.set(1, new D(1, 2)); } function test() { make(); other(); other(); return sum(m.get(1)); }",
    ],
    [
      "the `super` of a computed key in an arrow function",
      `var B = { s() { return this.a; } };
       D.prototype = { __proto__: B, later() { return () => { var o = { [super.s()]() {} }; return +Object.keys(o)[0]; }; } };
       function make() { var d = new D(1, 2); var f = d.later(); return f; }
       function test() { var f = make(); other(); other(); return f(); }`,
    ],
    [
      "a prototype",
      "function make() { return Object.create(new D(1, 2)); } function test() { var o = make(); other(); other(); return sum(o); }",
    ],
  ])("kept as %s", (_, code) => check(program(code), false));

  /** `test` checks the answer itself, because the host cannot call a function of a script. */
  it.each([
    [
      "read later",
      "function make(d) { var all = arguments; d = new D(1, 2); return function () { return all[0].a; }; }",
    ],
    [
      "handed on",
      "function read(all) { return function () { return all[0].a; }; } function make(d) { d = new D(1, 2); return read(arguments); }",
    ],
    [
      "applied",
      "function read(d) { return function () { return d.a; }; } function make(d) { d = new D(1, 2); return read.apply(null, arguments); }",
    ],
  ])("kept by the `arguments` that show what a sloppy parameter holds, %s", async (_, code) => {
    const source = `
      function D(a, b) { this.a = a; this.b = b; } function other() { var d = new D(1000, 2000); return d.a + d.b; }
      ${code}
      var kept = make(null); other(); other(); if (kept() !== 1) throw new Error("reused");`;
    expect(temporaryIn(source)).toEqual([]);
    const options = {
      allowJs: true,
      target: "linear",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    };
    const built = await compileMulti({ "a.js": source }, "a.js", options as never);
    expect(built.success).toBe(true);
    await WebAssembly.instantiate(built.binary as BufferSource, {});
  });

  it.each([
    ["a method", "class B extends A { later() { return () => super.get(); } }"],
    ["a field", "class B extends A { later = () => super.get(); }"],
  ])("kept by an arrow function in %s that uses `super`", (_, code) =>
    expect(
      temporaryIn(`class A { constructor() { this.a = 1; } get() { return this.a; } } ${code}
        function make() { return new B().later(); } export function run() { return make()(); }`),
    ).toEqual([]),
  );

  /** Generators are refused on linear memory, so only the analysis has a say. */
  it.each([
    [
      "a local",
      "function* steps() { var d = new D(1, 2); yield 1; yield sum(d); } function test() { return steps().next().value; }",
    ],
    ["a parameter", "function* steps(d) { yield sum(d); } function test() { return steps(new D(1, 2)).next().value; }"],
    [
      "an argument",
      "function* steps() { yield sum(new D(1, 2), yield 1); } function test() { return steps().next().value; }",
    ],
    [
      "an argument in a computed key",
      "function* steps() { yield { [sum(new D(1, 2), yield 1)]() {} }; } function test() { return steps().next().value; }",
    ],
    ["a value", "function* steps() { yield new D(1, 2); } function test() { return sum(steps().next().value); }"],
    [
      "`this`",
      "D.prototype.steps = function* () { yield this.a; }; function test() { return new D(1, 2).steps().next().value; }",
    ],
    [
      "a local over `await`",
      "async function wait() { var d = new D(1, 2); await 1; return sum(d); } function test() { wait(); return 1; }",
    ],
  ])("kept by a function that runs in steps, as %s", (_, code) => expect(temporaryIn(program(code))).toEqual([]));

  it.each([
    ["with one in each call", 40, ""],
    [
      "also where a loop gives back memory in between",
      100,
      "if (n === 9) for (var i = 0; i < 3000; i++) d.b += [i].length;",
    ],
  ])("reuses the memory of calls that have ended, %s", async (_, most, extra) => {
    // The first `new` makes the function object of `D` (#9471). It stays, and with it the memory of the first call from
    // the host, which is a small one here.
    const source = program(`
      var calls = 0;
      function walk(n) { var d = new D(n, 1); if (n > 0) { d.b += walk(n - 1); d.b += walk(n - 1); } ${extra} return d.b; }
      function test() { return walk(calls++ ? 20 : 0); }`);
    const { answers: found, megabytes } = await answers(source, 3);
    const later = engineAnswer(source.replace("calls = 0", "calls = 1"));
    expect(found).toEqual([engineAnswer(source), later, later]);
    expect(megabytes).toBeLessThan(most);
  });

  it("does not repeat the code that gives memory back at each `return`", async () => {
    const steps = (count: number): string =>
      Array.from({ length: count }, (_, i) => `var d${i} = new D(n, ${i}); if (sum(d${i}) === n) return ${i};`).join(
        " ",
      );
    const size = async (count: number): Promise<number> => {
      const { bytes } = await answers(
        program(`function f(n) { ${steps(count)} return n; } function test() { return f(5); }`),
      );
      return bytes;
    };
    const [none, some, more] = [await size(1), await size(41), await size(81)];
    expect((more - some) / (some - none)).toBeLessThan(1.2);
  });
});
