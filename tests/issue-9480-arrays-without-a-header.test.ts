// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9480: a proven array that nothing changes is its elements alone, and answers like any other array. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { IR_CLASS_SHAPE_CELL, type IrClassShape, irVal, type IrValueId, irVec } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { checkArrays } from "./helpers/array-claims.js";
import { createTestIrClassId, createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { randomArrayProgram } from "./helpers/random-array-program.js";
import { answerAndTextOf, engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

const SHOW = `${POINT}
function show(v) { return v === null ? "null" : typeof v === "object" ? "object" : v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
function all(a) { var s = a.length + ":"; for (var i = 0; i <= a.length; i++) s += show(a[i]) + ","; return s; }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
`;

interface Claims {
  readonly fixed?: readonly string[];
  readonly int32?: readonly string[];
}

/** Each gives its answer with `result()`, and exactly the arrays of these texts are fixed, or fixed and of int32. */
const PROGRAMS: readonly [name: string, body: string, claims: Claims][] = [
  [
    "the ends of int32",
    "function result() { var a = [2147483647, -2147483648, 0, -1]; return all(a) + (a[0] + 1) + (a[1] - 1) + (1 / a[2]); }",
    { int32: ["[2147483647, -2147483648, 0, -1]"] },
  ],
  [
    "numbers that are no int32",
    "function result() { return all([1, -0]) + all([1, NaN]) + all([1, 2147483648]) + all([1, 0.5]) + all([1, 1 / 0]); }",
    { fixed: ["[1, -0]", "[1, 2147483648]", "[1, 0.5]", "[1, NaN]", "[1, 1 / 0]"] },
  ],
  [
    "holes and undefined",
    "function result() { return all([1, , 3]) + all([1, undefined]); }",
    { fixed: ["[1, , 3]", "[1, undefined]"] },
  ],
  [
    "arrays without a value",
    "function result() { return all([, ]) + all([]) + all([, , ]); }",
    { fixed: ["[, ]", "[]", "[, , ]"] },
  ],
  [
    "other values",
    "function result() { var p = new P(3, 4), a = [null, undefined, 's', true, p, 1]; return all(a) + (a[4] === p) + a[4].x; }",
    { fixed: ["[null, undefined, 's', true, p, 1]"] },
  ],
  [
    "keys that are no index",
    "function at(a, k) { return show(a[k]); } function result() { var a = [5, 6]; return at(a, -1) + at(a, 0.5) + at(a, NaN) + at(a, -0) + at(a, undefined) + at(a, null) + at(a, 2) + at(a, 4294967296) + at(a, 1); }",
    { int32: ["[5, 6]"] },
  ],
  [
    "a value beyond int32 that is stored later",
    "function result() { var a = [1, 2], b = [1, 3]; a[1] = 2147483648; b[0] = b[0] + 0.5; return all(a) + all(b); }",
    {},
  ],
  [
    "each change",
    "function result() { var a = [1], b = [2], c = [3], d = [4], e = [5], f = [6], g = [7]; a.push(9); var x = b.pop(); c.length = 3; d[2] = 1; e[0]++; f[0] += 0.5; g[0] &&= 8; return all(a) + x + all(b) + all(c) + all(d) + all(e) + all(f) + all(g); }",
    {},
  ],
  [
    "a change through another name",
    "function N() { this.a = [1, 2]; } function add(b) { b.push(3); } function result() { var n = new N(); add(n.a); return all(n.a); }",
    {},
  ],
  [
    "a change of one of two arrays in a place",
    "function N(k) { this.a = k ? [1, 2] : [3]; } function result() { var n = new N(1), m = new N(0); m.a.push(0.5); return all(n.a) + all(m.a); }",
    {},
  ],
  [
    "int32 and other numbers in one place",
    "function N(k) { this.a = k ? [1, 2] : [0.5]; } function result() { return all(new N(1).a) + all(new N(0).a); }",
    { fixed: ["[1, 2]", "[0.5]"] },
  ],
  [
    "one array in fields, variables, parameters and results",
    `function N(a) { this.a = a; } function same(a) { return a; } var kept = [7, 8];
      function result() { var n = new N(kept), v = same(n.a), w = v; w = same(w); return all(w) + (w === kept) + (n.a == v) + (v !== kept) + typeof v + !v + (v ? 1 : 2) + (v && v[1]) + (null || v)[0] + (v ?? null)[1]; }`,
    { int32: ["[7, 8]"] },
  ],
  [
    "equal arrays that are two",
    "function make() { return [1, 2]; } function result() { return (make() === make()) + '' + (make() == make()) + all(make()); }",
    { int32: ["[1, 2]"] },
  ],
  [
    "null in a place of arrays",
    "function N() { this.a = null; } N.prototype.fill = function () { this.a = [1, 2]; }; function result() { var n = new N(), s = thrown(function () { return n.a.length; }) + thrown(function () { return n.a[0]; }) + (n.a === null) + !n.a; n.fill(); return s + all(n.a) + (n.a === null) + (n.a == null); }",
    { int32: ["[1, 2]"] },
  ],
  [
    "undefined in a place of arrays",
    "function N() { } N.prototype.fill = function () { this.a = [1, 2]; }; function result() { var n = new N(), s = thrown(function () { return n.a.length; }) + (n.a === undefined) + typeof n.a; n.fill(); return s + all(n.a) + typeof n.a; }",
    { int32: ["[1, 2]"] },
  ],
  [
    "null and undefined in a place of arrays",
    "function N(a) { this.a = a; } function all3(n) { return thrown(function () { return n.a.length; }) + thrown(function () { return n.a[1]; }) + (n.a === null) + (n.a === undefined) + (n.a == null) + typeof n.a; } function result() { return all3(new N(null)) + all3(new N(undefined)) + all3(new N([1, 2])); }",
    { int32: ["[1, 2]"] },
  ],
  [
    "arrays in arrays",
    "function result() { var a = [[1, 2], [3], null]; var s = ''; for (var i = 0; i < 2; i++) for (var j = 0; j < a[i].length; j++) s += a[i][j]; return s + (a[2] === null) + (a[0] === a[0]) + thrown(function () { return a[2][0]; }); }",
    { fixed: ["[[1, 2], [3], null]"], int32: ["[1, 2]", "[3]"] },
  ],
  [
    "an array that a closure, a generator and a loop share",
    "function result() { var a = [4, 5], s = ''; function f() { return a[1]; } function* g() { yield a[0]; yield a.length; } for (var x of g()) s += x; for (var i = 0; i < 3; i++) { var b = [i, 1]; s += b[0] + f(); } return s; }",
    { int32: ["[4, 5]", "[i, 1]"] },
  ],
  [
    "instances of classes",
    `class Shape { constructor(name) { this.name = name; } area() { return 0; } }
      class Square extends Shape { constructor(s) { super("square"); this.s = s; } area() { return this.s * this.s; } }
      class Holder { constructor(all) { this.all = all; } } class Drawing extends Holder { constructor(all) { super(all); this.sizes = [1, 2]; } }
      function result() { var square = new Square(3), shape = new Shape("none"), d = new Drawing([square, shape, null]), s = d.all.length + (d.all[2] === null) + (d.all[3] === undefined);
        for (var i = 0; i < 2; i++) { var x = d.all[i]; x.name += i; s += d.all[i].name + d.all[i].area() * d.sizes[i] + (d.all[i] instanceof Square) + (x === d.all[i]); }
        return s + thrown(function () { return d.all[2].name; }); }`,
    { fixed: ["[square, shape, null]"], int32: ["[1, 2]"] },
  ],
  [
    "a length that only the second array has",
    `function N() { this.a = [1]; } N.prototype.size = function () { return this.a.length; };
        function result() { var n = new N(), s = n.size(); n.a[4000000000] = 2; s += " " + n.size(); n.a.push(3); s += " " + n.size(); n.a.length = 1e7; s += " " + n.size(); n.a[-1] = 5; n.a.length = 0; return s + " " + n.size() + n.a[-1]; }`,
    {},
  ],
];

/** The functions and classes of the program under names of their own, so that no two programs share a place where arrays meet. */
function renamed(program: string, id: number): string {
  const names = [...program.matchAll(/(?:function\*?|class) (\w+)/g)].map(([, name]) => name);
  return program.replace(new RegExp(`(?<![.\\w])(${[...new Set(names)].join("|")})\\b`, "g"), `$1_${id}`);
}

function expectClaims(source: string, claims: Claims): void {
  const { wrong, thrown, fixed, ofInt32 } = checkArrays(`${source}\ntest();`);
  expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
  const { fixed: others = [], int32 = [] } = claims;
  expect({ fixed: [...fixed].sort(), int32: [...ofInt32].sort() }).toEqual({
    fixed: [...int32, ...others].sort(),
    int32: [...int32].sort(),
  });
}

/** Whether the arrays of a random program are what the facts say, and it has some of each kind. */
function expectRandomClaims(source: string): void {
  const { wrong, thrown, fixed, ofInt32 } = checkArrays(`${source}\ntest();`);
  expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
  expect(fixed.length).toBeGreaterThan(ofInt32.length);
  expect(ofInt32.length).toBeGreaterThan(0);
}

describe("#9480 arrays without a header", { timeout: 240_000 }, () => {
  it("makes one object for the array in a leaf of splay's tree", async () => {
    const source = `${POINT} function leaf(tag) { return { array: [tag, 1, 2], string: "leaf " + tag }; }
      var kept = new P(null, 1); function test() { kept.x = leaf(7); return kept.x.string + kept.x.array[1]; }`;
    const { answer, text } = await answerAndTextOf(source, "leaf");
    expect(answer).toBe(engineAnswerOf(source));
    expect(text).toMatch(/array\.new_fixed \S+ 3/);
    expect(text.match(/struct\.new /g)?.length).toBe(1);
  });

  it("reads fields and calls methods of class instances in such an array directly", async () => {
    const source = `${POINT} class Box { constructor(v) { this.v = v; } twice() { return this.v * 2; } }
      class Row { constructor() { this.boxes = [new Box(3), new Box(4)]; } }
      function total(row) { var sum = 0; for (var i = 0; i < 2; i++) sum += row.boxes[i].v + row.boxes[i].twice(); return sum; }
      var row = new Row(); function test() { return total(row); }`;
    const { answer, text } = await answerAndTextOf(source, "total");
    expect(answer).toBe(engineAnswerOf(source));
    // Nothing changes them in between: the element, the field `boxes` and `v`, which the method reads too, once each in the
    // loop for the usual passes (#10111) and once in the loop behind it.
    expect(text.match(/array\.get /g)?.length).toBe(2);
    expect(text.match(/struct\.get /g)?.length).toBe(4);
  });

  it("answers on linear memory", async () => {
    const source = `class Box { constructor(v) { this.v = v; } twice() { return this.v * 2; } }
      class Row { constructor(k) { this.boxes = [new Box(3), new Box(4), null]; this.sizes = [5, 6]; this.parts = [0.5, 1]; this.more = k ? [1, 2] : null; } }
      function sum(row) { var s = row.boxes[2] === null ? 100 : 0; for (var i = 0; i < 2; i++) s += row.boxes[i].v + row.boxes[i].twice() * row.sizes[i] + row.parts[i];
        return s + (row.more === null ? 1000 : row.more[1]) + (row.sizes[9] === undefined ? 10000 : 0); }
      export function run() { var s = 0; for (var i = 0; i < 1000; i++) s += sum(new Row(i % 2)); return s; }`;
    const options = { target: "linear", optimizeLevel: 0 } as never;
    const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), options);
    if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
    const { exports } = (await WebAssembly.instantiate(built.binary as BufferSource, {})).instance;
    expect((exports.run as () => number)()).toBe(new Function(`${source.replace("export ", "")}\nreturn run();`)());
  });

  it.each(PROGRAMS)("knows the arrays of %s", (_, body, claims) =>
    expectClaims(`${SHOW} ${body} function test() { return new P(1, 2).who() + result(); }`, claims),
  );

  it("answers for all of them in one program", async () => {
    const parts = PROGRAMS.map(([, body], id) => renamed(`${SHOW} ${body}`, id));
    const answers = PROGRAMS.map(
      ([name], id) => `${JSON.stringify(name)} + ": " + new P_${id}(1, 2).who() + result_${id}()`,
    );
    const source = `${parts.join("\n")}\nfunction test() { return ${answers.join(' + "\\n" +\n')}; }`;
    const all = (kind: keyof Claims): string[] => PROGRAMS.flatMap(([, , claims]) => claims[kind] ?? []);
    expectClaims(source, { fixed: all("fixed"), int32: all("int32") });
    expect((await run(source)).answer.split("\n")).toEqual(engineAnswerOf(source).split("\n"));
  });

  it("answers a random program as node does", async () => {
    const source = randomArrayProgram(1, 32);
    expectRandomClaims(source);
    expect((await run(source)).answer.split("\n")).toEqual(engineAnswerOf(source).split("\n"));
  });

  it.each([2, 3, 4, 5, 6, 8, 9, 10])("knows the arrays of random program %i", (seed) =>
    expectRandomClaims(randomArrayProgram(seed, 8)),
  );
});

describe("#9480 the verifier on a shape with elements", () => {
  const ids = createTestIrFunctionIdentityFactory("arrays-without-a-header");
  const I32 = irVal({ kind: "i32" });
  const F64 = irVal({ kind: "f64" });
  const struct: IrClassShape = {
    [IR_CLASS_SHAPE_CELL]: true,
    classId: createTestIrClassId("arrays-without-a-header"),
    className: "FixedArray",
    fields: [],
    methods: [],
    constructorParams: [],
  };
  const fixed: IrClassShape = { ...struct, elements: I32 };
  const make = (b: IrFunctionBuilder, word: IrValueId, shape = fixed, capacity = 1) =>
    b.emitVecNewFixed([word], I32, { kind: "class", shape }, capacity);

  /** What the verifier says of a function whose body is `build`. */
  function problems(build: (b: IrFunctionBuilder, word: IrValueId) => unknown): string[] {
    const b = new IrFunctionBuilder(ids.next("f"), []);
    const word = b.addParam("word", I32);
    b.openBlock();
    build(b, word);
    b.terminate({ kind: "return", values: [] });
    return verifyIrFunction(b.finish()).map(({ message }) => message);
  }

  it("takes one that is made and read", () => {
    expect(problems((b, word) => b.emitVecGet(make(b, word), word, I32))).toEqual([]);
    expect(problems((b, word) => b.emitVecLen(make(b, word)))).toEqual([]);
    expect(problems((b, word) => b.emitVecSetLength(b.emitVecNewFixed([word], I32, irVec(I32)), word))).toEqual([]);
  });

  it.each<[string, (b: IrFunctionBuilder, word: IrValueId) => unknown, RegExp]>([
    ["a store", (b, word) => b.emitVecSet(make(b, word), word, word), /^vec\.set changes/],
    ["another length", (b, word) => b.emitVecSetLength(make(b, word), word), /^vec\.set_length changes/],
    ["an element of another type", (b, word) => b.emitVecGet(make(b, word), word, F64), /does not match element type/],
    ["elements of another type", (b, word) => make(b, word, { ...struct, elements: F64 }), /result element type f64/],
    ["room for more", (b, word) => make(b, word, fixed, 2), /leaves room/],
    ["a literal that is a struct", (b, word) => make(b, word, struct), /which is a struct/],
    [
      "fields beside the elements",
      (b, word) => make(b, word, { ...fixed, fields: [{ name: "x", type: I32 }], constructorParams: [I32] }),
      /and fields or a parent/,
    ],
    ["a parent", (b, word) => make(b, word, { ...fixed, parent: struct }), /and fields or a parent/],
    ["`class.new`", (b) => b.emitClassNew(fixed, []), /^class\.new takes/],
    ["a read of a field", (b, word) => b.emitClassGet(make(b, word), "x", I32), /^class\.get takes/],
  ])("refuses %s", (_, build, message) => expect(problems(build)).toEqual([expect.stringMatching(message)]));
});
