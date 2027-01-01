// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10835: what `Array.isArray` says of a variable, `new (a ? A : B)(…)` with structs, and reads that find nothing, as
 * `BufferGeometry` of three.js has them.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { absentKey } from "../src/ir/classes/absent-reads.js";
import { placesIn } from "../src/ir/classes/sealed-places.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check, checkScript, engineAnswerOf, idleObjects, run } from "./helpers/sealed-programs.js";

const CLASSES = `
var log = [];
class Base { constructor(array, size) { this.array = array; this.size = size; this.count = array.length / size; }
  at(i) { return this.array[i * this.size]; } }
class Short extends Base { constructor(array, size) { super(array, size); this.kind = "short"; } }
class Long extends Base { constructor(array, size) { super(array, size); this.kind = "long"; } }
class Geometry {
  constructor() { this.index = null; this.more = {}; }
  setIndex(index) {
    if (Array.isArray(index)) this.index = new (index.length > 3 ? Long : Short)(index, 1);
    else this.index = index;
    return this;
  }
  sum() {
    var index = this.index, sum = 0;
    if (index !== null) for (var i = 0; i < index.count; i++) sum += index.at(i);
    return sum + (this.more.position === undefined ? 0 : 1000);
  }
}
function tell(g) { return g.sum() + (g.index ? g.index.kind : "none"); }`;

/** Bodies of `test()`, with the constructors that get structs. */
const PROGRAMS: Record<string, readonly string[]> = {
  "return [new Geometry().setIndex([1, 2]), new Geometry().setIndex([1, 2, 3, 4]), new Geometry()].map(tell).join();": [
    "Geometry",
    "Long",
    "Short",
  ],
  "return [new Geometry().setIndex(null), new Geometry().setIndex(new Short([5], 1)), new Geometry().setIndex([1, 2, 3, 4])].map(tell).join();":
    ["Geometry", "Long", "Short"],
  "var g = new Geometry().setIndex([1, 2]), h = new Geometry().setIndex(); return tell(g) + typeof h.index;": [
    "Geometry",
    "Long",
    "Short",
  ],
  // The choice is made once, before the arguments.
  "var a = true, given = () => { a = !a; log.push('given'); return [7, 8]; }, made = []; for (var i = 0; i < 3; i++) made.push(new ((log.push('choice'), a) ? Short : Long)(given(), 1)); return made.map((m) => m.kind + m.at(1) + (m instanceof Short)).join() + log.join();":
    ["Long", "Short"],
  "var made = [0, 1, 2].map((i) => new (i ? (i > 1 ? Short : Long) : Base)([i, 2], 1)); return made.map((m) => m.kind + m.at(0) + m.constructor.name).join();":
    ["Base"],
  "var made = [0, 1].map((i) => new (i ? Short : Long)(...[[i, 2], 1])); return made.map((m) => m.kind + m.at(0)).join();":
    [],
  "var made = [0, 1].map((i) => new (i ? Short : Short)([i, 2], 1)); return made.map((m) => m.kind + m.at(0)).join();":
    ["Short"],
};

/** One of the two is no struct, or no class: the other one still is what its uses expect. */
const MIXED: Record<string, readonly string[]> = {
  "class Open { constructor(a) { this.a = a; } } var made = [0, 1].map((i) => new (i ? Short : Open)([i, 2], 1)); for (var key in made[0]) log.push(key); return log.join() + made[0].a + made[1].at(1);":
    [],
  "function Old(a) { this.a = a; } var made = [0, 1].map((i) => new (i ? Short : Old)([i, 2], 1)); return made.map((m) => m.a || m.at(1)).join() + new Old(3).a;":
    ["Short"],
  "var Later = Short; Later = Long; var made = [0, 1].map((i) => new (i ? Later : Base)([i, 2], 1)); return made.map((m) => m.kind).join();":
    ["Base"],
  "class Own { constructor(a) { this.a = a; return other; } } var other = { at() { return 9; } }; var made = [0, 1].map((i) => new (i ? Short : Own)([i, 2], 1)); return made.map((m) => m.at(1)).join();":
    ["Short"],
  "class Seen { constructor(a) { this.a = a; log.push(new.target.name); } } var made = [0, 1].map((i) => new (i ? Short : Seen)([i, 2], 1)); return made.map((m) => m.a || m.at(1)).join('|') + log.join();":
    ["Short"],
  // Only the chosen callee is evaluated, and once.
  "var pick = (at) => (log.push('pick'), at); var made = [0, 1].map((i) => new (i ? pick(Long) : Short)([i, 2], 1)); return made.map((m) => m.kind + m.at(1)).join() + log.join();":
    ["Short"],
  "var made = [0, 1].map((i) => new (i ? class { constructor(a) { this.kind = a[1]; } } : Short)([i, 2], 1)); return made.map((m) => m.kind).join();":
    ["Short"],
  "var Now = Long; var made = [1, 0].map((i) => new (i ? Now : Short)(((Now = null), [i, 2]), 1)); return made.map((m) => m.kind + m.at(1)).join();":
    ["Short"],
  "var made = [0, 1, 1].map((i) => new (i ? (i > 0 ? Short : missing) : Long)([i, 2], 1)); return made.map((m) => m.kind + m.at(1)).join();":
    ["Long"],
  "var of = { get Kind() { log.push('get'); return Long; } }; var made = [0, 1, 0].map((i) => new (i ? of.Kind : Short)([i, 2], 1)); return made.map((m) => m.kind).join() + log.join();":
    ["Short"],
  "function make(i) { return new (i ? Early : Late)([i, 2], 1); } var made = make(0); class Early { constructor(a) { this.a = a; } } return [made, make(1)].map((m) => m.a || m.kind).join(); function Late(a) { this.kind = a.length; }":
    [],
  "try { new (log.length ? Short : undefined)(log.push(1)); } catch (e) { return e.constructor.name + log.length; }": [
    "Short",
  ],
};

/** What takes the meaning of a test on arrays, or the proof, away. Each calls `ran`. */
const RUNS: readonly string[] = [
  "Array.isArray=()=>false;function f(x){if(Array.isArray(x))return;x[0]()};f([()=>ran()])",
  "function f(x){if(Array.isArray(x))return;x[0]()};Array.isArray=()=>false;f([()=>ran()])",
  "{let Array={isArray:()=>false};function f(x){if(Array.isArray(x))return;x[0]()};f([()=>ran()])}",
  "function f(x){if(!Array.isArray(x))return;x[0]()};f([()=>ran()])",
  "function f(x){if(!Array.isArray(x))return;x[0]()};f(new Proxy([()=>ran()],{}))",
  "class L extends Array{};function f(x){if(!Array.isArray(x))return;x[0]()};var l=new L();l.push(()=>ran());f(l)",
  "function f(x){if(Array.isArray(x))return;x.go()};f({__proto__:[],go:()=>ran()})",
  "function f(x){if(Array.isArray(x,1)||Array.isArray())return;x()};f(()=>ran())",
  "function f(x,y){if(Array.isArray(y))x[0]()};f([()=>ran()],[])",
  "function f(x){if(Array.isArray(x))x=null;else g(x)};function g(x){x[0]()};f({0:()=>ran()})",
  "function f(x){if(Array.isArray(x))return 1;g(x)};function g(x){if(x===undefined)ran()};var o={};o[Symbol.iterator]=[];f(o[Symbol.iterator]);f(o[Symbol.match])",
];

const ABSENT = `
class Holder { constructor() { this.held = {}; this.n = 1; } read() { return this.held.position; } }
function test() { var h = new Holder(), before = String(h.read()); CHANGE return before + String(h.read()) + h.n; }`;

/** Programs in which the property comes later, or the read throws. */
const CHANGES: readonly string[] = [
  "",
  "h.held.position = 2;",
  "h.held['posi' + 'tion'] = 2;",
  "Object.prototype.position = 3;",
  "Object.defineProperty(h.held, 'position', { get() { return 4; } });",
  "h.held = { position: 5 };",
  "Object.assign(h.held, { position: 6 });",
  "h.held = Object.create({ position: 7 });",
  "h.held = new Proxy({}, { get: () => 8 });",
  "h.held = 'text';",
  "h.held = null; try { h.read(); } catch (e) { return e.constructor.name; }",
  "h.held = JSON.parse('{\"position\":9}');",
  "for (var key of ['position']) h.held[key] = 10;",
];

const PRIVATE = `
class Holder { #x; static of(o) { return o.#x; } constructor() { this.n = 1; } }
function test() { var h = new Holder(); try { return String(Holder.of({})) + h.n; } catch (e) { return e.constructor.name + h.n + Holder.of(h); } }`;

/** The accesses of the program that `absentKey` names. */
function absentIn(source: string): string[] {
  const files = { "./a.js": `${source}\ntest();` };
  const { entryFile, checker } = analyzeMultiSource(files, "./a.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  return placesIn(entryFile).accesses.flatMap((access) =>
    absentKey(access, known) === undefined ? [] : [access.getText()],
  );
}

describe("#10835 three.js' index and attributes", () => {
  it.each(Object.entries({ ...PROGRAMS, ...MIXED }))("%s", (body, sealed) =>
    check(`${CLASSES}\nfunction test() { ${body} }`, sealed),
  );

  it("a function that only choices call has an idle function object", async () => {
    const program = `function A(a) { this.a = a; } function B(a) { this.a = a * 2; } function make(i) { return new (i ? A : B)(i + 1); }
      function test() { return [0, 1, 2].map((i) => make(i).a).join(); }`;
    await check(program, ["A", "B"]);
    expect(idleObjects()).toEqual(expect.arrayContaining(["A", "B"]));
  });

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });

  it.each(CHANGES)("a property that is not there, and then: %s", (change) =>
    checkScript(ABSENT.replace("CHANGE", change), ["Holder"]),
  );

  it("a private name that the object does not have throws", async () => {
    expect(absentIn(PRIVATE)).toEqual([]);
    expect((await run(PRIVATE)).answer).toBe(engineAnswerOf(PRIVATE));
  });

  it("knows the reads that find nothing, and those that may find something", () => {
    expect(absentIn(ABSENT.replace("CHANGE", ""))).toEqual(["this.held.position"]);
    expect(CHANGES.filter((change) => change && absentIn(ABSENT.replace("CHANGE", change)).length > 0)).toEqual([]);
  });
});
