// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The answers of the analysis on small programs (`scripts/lib/value-census/answers.mts`): where an access
// finds its property, which functions a call can run, and why an object has no form. Each program also runs, and no
// claim of its answers breaks.
import { describe, expect, it } from "vitest";
import type { AccessAnswer, Found } from "../scripts/lib/value-census/answers.mts";
import { type AbstractObject, oneObject } from "../src/ir/analysis/object-flow/objects.js";
import { isStoreOnlyTarget } from "../src/shared/binding-writes.js";
import { ts } from "../src/ts-api.js";
import { BY_CALL } from "./helpers/census-programs.js";
import { type Analysis, analysed, moved, nodeOf, SLOW, said } from "./helpers/value-census.js";

/** The answer at the first member access of the program with the text. */
function answerAt(analysis: Analysis, text: string): AccessAnswer {
  const access = nodeOf(analysis, text, ts.isPropertyAccessExpression);
  const receiver = analysis.known.expression(access.expression);
  return analysis.answers.accessOf(receiver, access.name.text, !isStoreOnlyTarget(access));
}

/** The object as the program names it: the text of the first receiver of a member access that is this object alone. */
function nameIn(analysis: Analysis, object: AbstractObject): string {
  const isReceiver = (node: ts.Node): node is ts.PropertyAccessExpression =>
    ts.isPropertyAccessExpression(node) && oneObject(analysis.known.expression(node.expression)) === object;
  const find = (node: ts.Node): string | undefined =>
    isReceiver(node) ? node.expression.getText() : ts.forEachChild(node, find);
  return find(nodeOf(analysis, "run", ts.isIdentifier).getSourceFile()) ?? "an object that no access starts at";
}

const placeIn = (analysis: Analysis, place: Found): string => {
  if (place.in === "field") return `field of ${place.at.name}`;
  if (place.in === "element") return place.at === "String" ? "character" : `element of a ${place.at.form} array`;
  if (place.in === "built-in") return place.at;
  return place.at === "absent" ? "nothing above" : `${place.in} of ${nameIn(analysis, place.at)}`;
};

/** The places that the answers name at the first member access with the text. */
const placesAt = (analysis: Analysis, text: string): string[] =>
  answerAt(analysis, text).found.map((place) => placeIn(analysis, place));

/** One read that two kinds of receiver get to: the prototype has the property itself, and an instance finds it there. */
const TWO_PLACES = `
function A() { this.v = 1; }
A.prototype.tag = 5;
function read(o) { return o.tag; }
export function run(reps: number): number {
  var t = read(A.prototype);
  var a = new A();
  return t + read(a) + reps;
}
`;

/** A read that comes before the class has the property itself finds the one of its parent. */
const BEFORE_ITS_STORE = `
function Point(x) { this.x = x; }
class Base {}
Base.tag = 1;
class Sub extends Base {}
function tagOf() { return Sub.tag; }
export function run(reps: number): number {
  var before = tagOf();
  Sub.tag = 2;
  return before + tagOf() + reps + new Point(1).x;
}
`;

/** What an object has itself, where an object above it has the same name: accessors, and what every function has. */
const OWN = `
class Vec { constructor(x) { this.x = x; } get len() { return this.x; } set len(v) { this.x = v; } }
class P { static tag = 1; static get mode() { return 1; } }
class C extends P { static get tag() { return 2; } static get mode() { return 2; } }
var config = { get level() { return 3; } };
var later: any = { base: 1 };
function peek() { return later.level; }
var before = peek();
Object.defineProperty(later, "level", { get: function () { return 4; } });
function add(a, b) { return a + b; }
export function run(reps: number): number {
  var v = new Vec(before === undefined ? 0 : 100), t = 0;
  for (var r = 0; r < reps; r++) {
    v.len = r;
    t += v.len + C.tag + P.tag + C.mode + config.level + peek() + C.name.length + add.length + add.name.length + add(r, 1);
  }
  return t;
}
`;

/** Properties that the program removes while it runs: of a class, of an object, and of a prototype. */
const REMOVED = `
function Base() {}
Base.prototype.tag = 1;
function Sub() { this.s = 2; }
Sub.prototype = Object.create(Base.prototype);
Sub.prototype.tag = 2;
class P { static tag = 1; }
class C extends P { static tag = 2; }
var ns: any = { gone: 1 };
function read(o) { return C.tag + P.tag + o.tag + (ns.gone === undefined ? 0 : 1); }
export function run(reps: number): number {
  var o = new Sub(), t = o.s;
  for (var r = 0; r < reps; r++) {
    t += read(o);
    if (r > 0) ns.gone = 5;
    else {
      delete C.tag;
      delete ns.gone;
      delete Sub.prototype.tag;
    }
  }
  return t;
}
`;

/** Objects that code outside the file gets or gives, a property that cannot change, and callees that nothing names. */
const OUTSIDE = `
function Anchor(v) { this.v = v; }
var config: any = { level: 3 };
var frozen = Object.freeze({ fixed: 1 });
var given: any = null;
export function give(proto) { given = proto; }
export function leak() { return config; }
var child: any = Object.create(given);
child.own = 2;
var text = "abc";
export function handOut() { return String.prototype; }
function double(x) { return 2 * x; }
var bound = double.bind(null, 2);
export function call(f) { return f(); }
export function deep(o) { return o.x.y; }
export function run(reps: number): number {
  var t = new Anchor(1).v;
  var xs = reps % 2 ? [1, 2] : [3, 4];
  var upper = text.toUpperCase;
  for (var r = 0; r < reps; r++) {
    (frozen as any).fixed = 5;
    t += config.level + frozen.fixed + child.own + upper.call(text).length + bound() + xs[0];
  }
  return t;
}
`;

describe("#10777 the answers of the analysis", () => {
  it(
    "names every place that an access finds its property in",
    async () => {
      const two = await analysed(TWO_PLACES);
      expect(said(two.rows)).toContain("o.tag: several 2 places");
      expect(placesAt(two, "o.tag")).toEqual(["slot of A.prototype", "prototype of A.prototype"]);
      const checked = two.run();
      expect(checked).toMatchObject({ reached: checked.probes, wrong: [], errors: [] });
      // The prototype has the property itself: it does not find it above, as its instances do.
      const aboveOnly = moved((found) => found.filter((place) => place.in !== "slot"));
      expect(two.run(aboveOnly(two)).wrong.join("\n")).toContain("o is object with tag in none of: prototype");
      const before = await analysed(BEFORE_ITS_STORE);
      expect(said(before.rows)).toContain("Sub.tag: several 2 slots");
      expect(placesAt(before, "Sub.tag")).toEqual(["slot of Sub", "slot of Base"]);
      expect(before.run()).toMatchObject({ wrong: [], errors: [] });
    },
    SLOW,
  );

  it(
    "ends a lookup in the object that has the property itself, whatever is above it",
    async () => {
      const own = await analysed(OWN);
      // An accessor that the object has from the start is its place, and one that a later statement gives it is none.
      expect(placesAt(own, "C.tag")).toEqual(["accessor of C"]);
      expect(placesAt(own, "C.mode")).toEqual(["accessor of C"]);
      expect(placesAt(own, "P.tag")).toEqual(["slot of P"]);
      expect(placesAt(own, "config.level")).toEqual(["accessor of config"]);
      expect([answerAt(own, "C.tag").canRunCode, answerAt(own, "P.tag").canRunCode]).toEqual([true, false]);
      // The language gives each function a name and a length of its own: no prototype is asked for them.
      const unplaced = ["later.level", "C.name", "add.length", "add.name"];
      expect(unplaced.map((text) => answerAt(own, text))).toEqual([
        expect.objectContaining({ found: [], unknown: ["literal without a place for the key"] }),
        ...["C", "add", "add"].map(() =>
          expect.objectContaining({ found: [], unknown: ["function without a place for the key"] }),
        ),
      ]);
      // A store that a setter above takes gives the object no property of its own: the accessor stays its place.
      expect(said(own.rows)).toEqual(expect.arrayContaining(["v.len = r: direct accessor", "v.len: direct accessor"]));
      expect(own.compare().different).toEqual([]);
      const checked = own.run();
      expect(checked).toMatchObject({ reached: checked.probes, wrong: [], errors: [] });
    },
    SLOW,
  );

  it(
    "keeps the place of a property that the program removes, and names what a read finds after that",
    async () => {
      const removed = await analysed(REMOVED);
      expect(placesAt(removed, "C.tag")).toEqual(["slot of C", "slot of P"]);
      // Nothing above has the name, so a read after the removal finds nothing.
      expect(placesAt(removed, "ns.gone")).toEqual(["slot of ns"]);
      // The store gives the object the property that it lost, and does not reach the one above.
      expect(placesAt(removed, "Sub.prototype.tag")).toEqual(["slot of Sub.prototype"]);
      expect(said(removed.rows)).toEqual(
        expect.arrayContaining([
          "delete Sub.prototype.tag: several 2 slots",
          "delete ns.gone: direct slot",
          // An instance does not always find the same object above it.
          "o.tag: closed instance without a place for the key",
        ]),
      );
      const checked = removed.run();
      expect(checked).toMatchObject({ reached: checked.probes, wrong: [], errors: [] });
    },
    SLOW,
  );

  it(
    "has no place where code outside the file can change it, and none for a store that changes nothing",
    async () => {
      const outside = await analysed(OUTSIDE);
      expect(said(outside.rows)).toEqual(
        expect.arrayContaining([
          "config.level: closed refused: code outside the file gets it",
          "child.own: closed object with a prototype from outside the file",
          "text.toUpperCase: closed string without a place for toUpperCase",
          "(frozen as any).fixed = 5: closed literal without a place for the key",
          "frozen.fixed: direct slot",
          // Two arrays of one kind are one place.
          "xs[0]: direct element",
          "o.x.y: open value from outside the file",
        ]),
      );
      // Nothing is known of the value that the read is made of, not even that it is one.
      expect(answerAt(outside, "o.x.y")).toEqual({
        found: [],
        unknown: ["value from outside the file"],
        mayBeNullish: true,
        canRunCode: true,
      });
      expect(outside.run()).toMatchObject({ wrong: [], errors: [] });
    },
    SLOW,
  );

  it(
    "names the functions that a call can run, and says where one of them has no name or the call can throw",
    async () => {
      const outside = await analysed(OUTSIDE);
      const targetsAt = (text: string) => {
        const { expression } = nodeOf(outside, text, ts.isCallExpression);
        return outside.answers.targetsOf(outside.known.expression(expression), false);
      };
      expect(targetsAt("f()")).toEqual({ functions: [], hasUnnamed: true, mayThrow: true });
      // What \`bind\` gives runs a function of the program, but is none that the analysis has a name for.
      expect(targetsAt("bound()")).toEqual({ functions: [], hasUnnamed: true, mayThrow: false });
      expect(said(outside.rows)).toEqual(
        expect.arrayContaining([
          "bound(): closed function that nothing names",
          "f(): open value from outside the file",
        ]),
      );
      const { rows, run, compare } = await analysed(BY_CALL);
      expect(said(rows)).toContain("Shape.call(this, name): direct target");
      expect(run().wrong).toEqual([]);
      expect(compare().different).toEqual([]);
    },
    SLOW,
  );
});
