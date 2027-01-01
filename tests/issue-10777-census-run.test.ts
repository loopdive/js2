// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The run of a program against the answers of its analysis (`scripts/lib/value-census/run-check.mts`): honest
// answers hold, and an answer that is changed by hand into a claim that is false in the program is reported. Arrays
// (`issue-10777-census-run-arrays.test.ts`), the members of classes (`issue-10777-census-run-members.test.ts`) and
// what a run cannot show (`issue-10777-census-run-limits.test.ts`) have files of their own.
import { beforeAll, describe, expect, it } from "vitest";
import type { ValueType } from "../scripts/lib/value-census/answers.mts";
import { runSaid } from "../scripts/lib/value-census/checks.mts";
import { ts } from "../src/ts-api.js";
import {
  brokenIn,
  type Change,
  expectBroken,
  type FalseClaim,
  layoutNamed,
  objectAt,
  retyped,
} from "./helpers/census-claims.js";
import { type Analysis, analysed, moved, SLOW } from "./helpers/value-census.js";

/**
 * Two constructors with the same fields, a property that one of two kinds of receiver finds on its prototype and one
 * that only its instances read, a receiver that is null, and a test of instances: for each kind of claim, a value that
 * a false one does not fit.
 */
const SHAPES = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
function Vec(x, y) { this.x = x; this.y = y; }
Vec.prototype.len = function () { return this.x + this.y; };
function A() { this.v = 1; }
A.prototype.tag = 5;
A.prototype.kind = "a";
function B() { this.w = 2; }
function read(o) { return o.tag; }
export function run(reps: number): number {
  var p = new Point(1, 2), v = new Vec(3, 4), a = new A(), b = new B();
  var total = 0;
  for (var r = 0; r < reps; r++) {
    total += p.norm() + v.len() + read(a) + a.kind.length + (p instanceof Point ? 1 : 0);
    if (read(b) === undefined) total += 1;
    if (p === v) total += 1;
    try { read(null); } catch (e) { total += 1; }
  }
  return total;
}
`;

/** Of the two constructors with the same fields, the layout of the other one. */
const otherOf = (analysis: Analysis, name: string) => layoutNamed(analysis, name === "Point" ? "Vec" : "Point");

/** The object that the analysis has for what a function of the program has as its `prototype` from the start. */
const prototypeOf = (analysis: Analysis, name: string) =>
  objectAt(analysis, "prototype", (at) => ts.isFunctionDeclaration(at) && at.name?.text === name);

/** Each claim that is false in `SHAPES`, and what the run says of it. */
const FALSE_CLAIMS: Record<string, FalseClaim> = {
  "the type of a value": {
    change: () => ({ typeOf: () => ({ kind: "string", nullable: "never", kinds: ["String"] }) }),
    says: "is number, no string",
  },
  "the kind of an object": {
    change: retyped("instance", (type) => ({ ...type, kinds: ["Number"] })),
    says: "p is object, none of: Number",
  },
  "the layout of an instance": {
    change: retyped("instance", (type, analysis) => ({
      ...type,
      layouts: type.layouts.map(({ name }) => otherOf(analysis, name)),
    })),
    says: "p is an object that was made by other code than its layouts name",
  },
  "where a property is": {
    change: moved(() => [{ in: "element", at: "String" }]),
    says: "this is object with x in none of: element",
  },
  // A value that the prototype holds is no accessor that a read runs.
  "what a property is": {
    change: moved((found, key, analysis) =>
      key === "kind" ? [{ in: "accessor", at: prototypeOf(analysis, "A") }] : found,
    ),
    says: "a is object with kind in none of: accessor",
  },
  "the layout with a field": {
    change: moved((found, _key, analysis) =>
      found.map((place) => (place.in === "field" ? { in: "field", at: otherOf(analysis, place.at.name) } : place)),
    ),
    says: "this is object with x in none of: field (as an instance, it was made by other code than its layouts name)",
  },
  // A field is in the object itself: what an instance finds on its prototype is none, whatever its layout.
  "a field for what an object finds above it": {
    change: moved((found, key, analysis) =>
      key === "tag" ? [{ in: "field", at: layoutNamed(analysis, "A") }] : found,
    ),
    says:
      "o is object with tag in none of: field " +
      "(as an instance, it finds tag above it, where no layout says that the field starts)",
  },
  // Every read of `tag` finds it on the prototype of A: the instance of B, which finds nothing, is left out.
  "the prototype with a property": {
    change: moved((found, key) => {
      const onA = found.filter((place) => place.in === "prototype" && place.at !== "absent");
      return key === "tag" && onA.length > 0 ? onA : found;
    }),
    says: "o is object with tag in none of: prototype",
  },
  // The instance of A finds `tag` on the prototype of A, and on no other.
  "the object above with a property": {
    change: moved((found, key, analysis) =>
      found.map((place) =>
        key === "tag" && place.in === "prototype" && place.at !== "absent"
          ? { in: "prototype", at: prototypeOf(analysis, "B") }
          : place,
      ),
    ),
    says: "o is object with tag in none of: prototype, prototype",
  },
  // A store makes the property in the object that it is made to, whatever that object has above it.
  "the object with a property": {
    change: moved((found, key, analysis) => (key === "v" ? [{ in: "slot", at: prototypeOf(analysis, "A") }] : found)),
    says: "this is object with v in none of: slot",
  },
  "the member of the language with a property": {
    change: moved(() => [{ in: "built-in", at: "Array.prototype.push" }]),
    says: "this is object with x in none of: built-in",
  },
  // `read(null)` throws for its receiver.
  "whether a receiver can be null": {
    change: ({ answers }) => ({
      accessOf: (receiver, key, isRead) => ({ ...answers.accessOf(receiver, key, isRead), mayBeNullish: false }),
    }),
    says: "o is null",
  },
  "the functions of a call": {
    change: () => ({ targetsOf: () => ({ functions: [], hasUnnamed: false, mayThrow: false }) }),
    says: "runs another function",
  },
  "what passes a test of instances": {
    change: (analysis) => ({
      instanceTest: () => ({
        passing: [{ form: "fields", layout: layoutNamed(analysis, "Vec") }],
        others: "fail",
      }),
    }),
    says: "p instanceof Point is true",
  },
};

describe("#10777 the run of a program against the answers", () => {
  let shapes: Analysis;
  beforeAll(async () => {
    shapes = await analysed(SHAPES);
  }, SLOW);

  it("holds with the answers of the analysis, and says at how many places a value could have broken a claim", () => {
    const checked = shapes.run();
    expect(checked).toMatchObject({ byFieldsAlone: 0, wrong: [], errors: [], stopped: false, thrown: undefined });
    expect(checked.places).toBeGreaterThan(25);
    // The run never gets into `if (p === v)`, so it reaches neither value of `total += 1` there. That place shows
    // nothing, and the one with the claims that the run has no value for (`issue-10777-census-run-limits.test.ts`).
    expect([checked.probes - checked.reached, checked.places - checked.placesChecked]).toEqual([2, 2]);
    expect(runSaid(checked)).toEqual({
      lines: [
        `run: at ${checked.placesChecked} of ${checked.places} places with a claim, a value could break it ` +
          `(${checked.reached} of ${checked.probes} values reached, ${checked.checked} of them telling); ` +
          "2 claims have no value to hold them against; 0 objects were told by their fields alone",
      ],
      failure: undefined,
    });
  });

  it.each(Object.keys(FALSE_CLAIMS))("reports a false claim of %s", (name) => {
    expectBroken(shapes, FALSE_CLAIMS[name]!);
  });

  it("looks at the first values of each place only, where it is told how many, and says how many came after", () => {
    // The first receiver of `o.tag` is the instance of A, of which the claim holds.
    const { change } = FALSE_CLAIMS["the prototype with a property"]!;
    const limited = shapes.run(change(shapes), { most: 1 });
    expect(limited).toMatchObject({ wrong: [], errors: [] });
    expect(limited.skipped).toBeGreaterThan(10);
    expect(runSaid(limited).lines[0]).toMatch(
      new RegExp(`fields alone; ${limited.skipped} values came after the most that a probe looks at$`),
    );
    expect(shapes.run().skipped).toBe(0);
  });

  it(
    "takes a value that a call throws for as the answer says, and reports it where the answer says that none throws",
    async () => {
      const throwing = await analysed(`
class K { constructor() { this.v = 1; } }
var arrow = () => 3;
export function run(reps: number): number {
  var t = new K().v;
  try { t += new (arrow as any)(); } catch (e) { t += 1; }
  try { (K as any)(); } catch (e) { t += 2; }
  try { (t as any)(); } catch (e) { t += 4; }
  return t + reps;
}`);
      expect(throwing.run()).toMatchObject({ wrong: [], errors: [] });
      const never: Change = ({ answers }) => ({
        targetsOf: (callee, isNew) => ({ ...answers.targetsOf(callee, isNew), mayThrow: false }),
      });
      expect(brokenIn(throwing, never).sort()).toEqual([
        "K is a function that a call throws for (1 times)",
        "arrow is a function that `new` throws for (1 times)",
        "t is number, no function (1 times)",
      ]);
    },
    SLOW,
  );

  it(
    "holds the value that an assignment or an update reads before it stores to the claim of it",
    async () => {
      const stores = await analysed(`
function Box(v) { this.v = v; this.label = "b"; }
export function run(reps: number): number {
  var box = new Box(1), text = "t", n = 0;
  for (var r = 0; r < reps; r++) { text += "u"; n++; box.label += "c"; --box.v; }
  return n + box.v + text.length + box.label.length;
}`);
      const checked = stores.run();
      expect(checked).toMatchObject({ wrong: [], errors: [], reached: checked.probes });
      /** The answers with one type for every value of some kinds. */
      const taken =
        (kinds: readonly string[], other: ValueType): Change =>
        ({ answers }) => ({
          typeOf: (value) => (kinds.includes(answers.typeOf(value).kind) ? other : answers.typeOf(value)),
        });
      const asBoolean = taken(["string"], { kind: "boolean", nullable: "never", kinds: ["Boolean"] });
      expect(brokenIn(stores, asBoolean)).toEqual(
        expect.arrayContaining([
          "text is string, no boolean (2 times)",
          '"u" is string, no boolean (2 times)',
          "box.label is string, no boolean (2 times)",
        ]),
      );
      const asString = taken(["int32", "number"], { kind: "string", nullable: "never", kinds: ["String"] });
      expect(brokenIn(stores, asString)).toEqual(
        expect.arrayContaining(["n is number, no string (2 times)", "box.v is number, no string (2 times)"]),
      );
    },
    SLOW,
  );

  it(
    "holds an object that a claim meets in its constructor to its layout when the run is over",
    async () => {
      // Each object is looked at before its constructor has stored its fields, and never after.
      const inside = await analysed(`
var last = null;
function Point(x, y) { if (this === last) last = null; this.x = x; this.y = y; }
function Vec(x, y) { this.x = x; this.y = y; }
export function run(reps: number): number { last = new Vec(reps, 1); new Point(reps, 2); return reps; }`);
      expect(inside.run()).toMatchObject({ wrong: [], errors: [] });
      const other = (name: string) => layoutNamed(inside, name === "Point" ? "Vec" : "Point");
      const atEnd = (name: string) =>
        `an object taken for ${name} was made by other code than its layouts name when the run is over (1 times)`;
      // `last` is an object of Vec that the run saw made: the claim of it breaks at once.
      const asValue = retyped("instance", (type) => ({
        ...type,
        layouts: type.layouts.map(({ name }) => other(name)),
      }));
      expect(brokenIn(inside, asValue).sort()).toEqual([
        atEnd("Vec"),
        "last is an object that was made by other code than its layouts name (1 times)",
      ]);
      const atAccess = moved((found) =>
        found.map((place) => (place.in === "field" ? { in: "field", at: other(place.at.name) } : place)),
      );
      expect(brokenIn(inside, atAccess).sort()).toEqual([atEnd("Point"), atEnd("Vec")]);
    },
    SLOW,
  );
});
