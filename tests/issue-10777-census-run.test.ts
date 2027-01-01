// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The run of a program against the answers of its analysis (`scripts/lib/value-census/run-check.mts`): honest
// answers hold, and an answer that is changed by hand into a claim that is false in the program is reported. What a
// run cannot show has a file of its own (`issue-10777-census-run-limits.test.ts`).
import { beforeAll, describe, expect, it } from "vitest";
import type { Answers, ValueType } from "../scripts/lib/value-census/answers.mts";
import { runSaid } from "../scripts/lib/value-census/checks.mts";
import type { AbstractObject } from "../src/ir/analysis/object-flow/objects.js";
import type { SealedLayout } from "../src/ir/analysis/object-flow/sealed-layouts.js";
import { ts } from "../src/ts-api.js";
import { type Analysis, analysed, moved, type Place, SLOW } from "./helpers/value-census.js";

/**
 * Two constructors with the same fields, arrays of three kinds, a property that one of two kinds of receiver finds on
 * its prototype and one that only its instances read, and a test of instances: for each kind of claim, a value that a
 * false one does not fit.
 */
const SHAPES = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
function Vec(x, y) { this.x = x; this.y = y; }
Vec.prototype.len = function () { return this.x + this.y; };
function Grid(n) { this.cells = new Float64Array(n); this.names = ["a", "bb"]; this.counts = [1, 2, 3]; }
Grid.prototype.sum = function () {
  var total = 0;
  for (var c of this.counts) total += c;
  for (var name of this.names) total += name.length;
  return total + this.cells[0] + this.counts[0] + this.names[0].length;
};
function A() { this.v = 1; }
A.prototype.tag = 5;
A.prototype.kind = "a";
function B() { this.w = 2; }
function read(o) { return o.tag; }
export function run(reps: number): number {
  var p = new Point(1, 2), v = new Vec(3, 4), g = new Grid(4), a = new A(), b = new B();
  var total = 0;
  for (var r = 0; r < reps; r++) {
    total += p.norm() + v.len() + g.sum() + read(a) + a.kind.length + (p instanceof Point ? 1 : 0);
    if (read(b) === undefined) total += 1;
    if (p === v) total += 1;
  }
  return total;
}
`;

type Change = (analysis: Analysis) => Partial<Answers>;
type TypeOf<Kind extends ValueType["kind"]> = Extract<ValueType, { readonly kind: Kind }>;

/** The answers with another type for each value whose type is of `kind`. */
const retyped =
  <Kind extends ValueType["kind"]>(kind: Kind, other: (type: TypeOf<Kind>, analysis: Analysis) => ValueType): Change =>
  (analysis) => ({
    typeOf(value) {
      const type = analysis.answers.typeOf(value);
      return type.kind === kind ? other(type as TypeOf<Kind>, analysis) : type;
    },
  });

/** The layout that the answers give the instances of a constructor. */
function layoutNamed({ known, answers }: Analysis, name: string): SealedLayout {
  for (const object of known.flow.objects()) {
    const form = answers.layoutOf(object);
    if (form?.form === "fields" && form.layout.name === name) return form.layout;
  }
  throw new Error(`the answers have no layout of ${name}`);
}

/** Of the two constructors with the same fields, the layout of the other one. */
const otherOf = (analysis: Analysis, name: string) => layoutNamed(analysis, name === "Point" ? "Vec" : "Point");

/** The object that the analysis has for what a function of the program has as its `prototype` from the start. */
function prototypeOf({ known: { flow } }: Analysis, name: string): AbstractObject {
  for (const object of flow.objects()) {
    const { at } = object.origin;
    const isOfFunction = typeof at !== "string" && ts.isFunctionDeclaration(at) && at.name?.text === name;
    if (isOfFunction && flow.madeWith(object, "prototype") === object) return object;
  }
  throw new Error(`the analysis has no prototype of ${name}`);
}

/** The places in arrays of the language with another kind of array. */
const relisted = (kind: Extract<Place, { in: "element" }>["at"]) =>
  moved((found) =>
    found.map((place) =>
      place.in === "element" && place.at !== "String" && place.at.form !== "typed"
        ? { in: "element", at: kind }
        : place,
    ),
  );

/** Each claim that is false in `SHAPES`, and what the run says of it. */
const FALSE_CLAIMS: Record<string, { readonly change: Change; readonly says: string }> = {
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
  "the kind of an array": {
    change: retyped("array", ({ nullable, kinds }) => ({
      kind: "array",
      form: "typed",
      elements: "float64",
      nullable,
      kinds,
    })),
    says: "this.counts is an array, no typed array of float64",
  },
  "the elements of an array": {
    change: retyped("array", (type) => (type.form === "typed" ? type : { ...type, elements: "number" })),
    says: "this.names has a at 0, in a",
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
  "the kind of array with an element": {
    change: relisted({ form: "typed", elements: "float64" }),
    says: "this.counts is an array with 0 in none of: element",
  },
  "the elements of the array with an element": {
    change: relisted({ form: "fixed", elements: "int32" }),
    says: "this.names is an array with 0 in none of: element",
  },
  "the functions of a call": {
    change: () => ({ targetsOf: () => ({ functions: [], hasUnnamed: false, mayThrow: false }) }),
    says: "runs another function",
  },
  "what passes a test of instances": {
    change: (analysis) => ({
      instanceTest: () => ({
        passing: [{ form: "fields", layout: layoutNamed(analysis, "Vec") }],
        areAllStructs: true,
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
    expect(checked.places).toBeGreaterThan(40);
    // The run never gets into `if (p === v)`: the one value there is not reached, and its place shows nothing.
    expect([checked.probes - checked.reached, checked.places - checked.placesChecked]).toEqual([1, 1]);
    expect(runSaid(checked)).toEqual({
      lines: [
        `run: at ${checked.placesChecked} of ${checked.places} places with a claim, a value could break it ` +
          `(${checked.reached} of ${checked.probes} values reached, ${checked.checked} of them telling); ` +
          "0 objects were told by their fields alone",
      ],
      failure: undefined,
    });
  });

  it.each(Object.keys(FALSE_CLAIMS))("reports a false claim of %s", (name) => {
    const { change, says } = FALSE_CLAIMS[name]!;
    const checked = shapes.run(change(shapes));
    expect(checked.wrong.join("\n")).toContain(says);
    expect(checked.errors).toEqual([]);
    expect(runSaid(checked).failure).toBe(`${checked.wrong.length} claims broken`);
  });

  it("looks at the first values of each place only, where it is told how many", () => {
    // The first receiver of `o.tag` is the instance of A, of which the claim holds.
    const { change } = FALSE_CLAIMS["the prototype with a property"]!;
    expect(shapes.run(change(shapes), { most: 1 })).toMatchObject({ wrong: [], errors: [] });
  });
});
