// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The run of a program against what the answers say of its arrays (`scripts/lib/value-census/arrays.mts`):
// the kind that the code of an array gives it, what it holds when a claim meets it and when the run is over, and the
// keys that an access can have.
import { beforeAll, describe, expect, it } from "vitest";
import { type Answers, answersOf } from "../scripts/lib/value-census/answers.mts";
import type { ArrayKind } from "../src/ir/analysis/object-flow/array-forms.js";
import { ts } from "../src/ts-api.js";
import {
  brokenIn,
  expectBroken,
  type FalseClaim,
  layoutNamed,
  objectAt,
  rekinded,
  retyped,
} from "./helpers/census-claims.js";
import { INSTANCES } from "./helpers/census-programs.js";
import { type Analysis, analysed, moved, type Place, SLOW } from "./helpers/value-census.js";

/**
 * A typed array, two arrays that nothing changes, two that grow, of which one gets a number that is no int32 and the
 * other a text after the last look at it, a copy, which the run does not see made, and an array in a test of instances.
 */
const LISTS = `
function Grid(n) {
  this.cells = new Float64Array(n);
  this.names = ["a", "bb"];
  this.counts = [1, 2, 3];
  this.grown = [];
  this.log = [];
}
Grid.prototype.sum = function () {
  var total = 0;
  for (var c of this.counts) total += c;
  for (var name of this.names) total += name.length;
  for (var i = 0; i < 2; i++) total += this.counts[i];
  this.grown.push(total + 0.5);
  this.log.push(total);
  var copy = this.names.slice();
  for (var each of copy) total += each.length;
  return total + this.cells[0] + this.counts[0] + this.names[0].length + this.grown[0];
};
export function run(reps: number): number {
  var g = new Grid(4), list = [4, 5], total = 0;
  for (var r = 0; r < reps; r++) total += g.sum() + (list instanceof Grid ? 1 : 0);
  g.log.push("end");
  return total + list.length;
}
`;

/** The places in arrays of the language with another kind of array. */
const relisted = (kind: Extract<Place, { in: "element" }>["at"]) =>
  moved((found) =>
    found.map((place) =>
      place.in === "element" && place.at !== "String" && place.at.form !== "typed"
        ? { in: "element", at: kind }
        : place,
    ),
  );

/** The kind of an array that a literal makes, and that can grow. */
type List = Exclude<ArrayKind, { readonly form: "typed" | "dense" }>;

/** Every array that grows, as one of another kind, by what it holds. */
const regrown = (other: (elements: List["elements"]) => List) =>
  rekinded((kind) => (kind.form === "growing" ? other(kind.elements) : kind));

/** Each claim that is false in `LISTS`, and what the run says of it. */
const FALSE_CLAIMS: Record<string, FalseClaim> = {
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
  // The answers give the arrays of each code a kind, and the run knows the code of an array that it saw made. The
  // copy is of code that it did not see run: what it holds tells.
  "the elements of an array": {
    change: retyped("array", (type) => (type.form === "typed" ? type : { ...type, elements: "number" })),
    says: [
      "this.names was made as fixed array of value, and is met as a fixed array of number",
      "copy has a at 0, in a growing array of number",
    ],
  },
  "the kind of array with an element": {
    change: relisted({ form: "typed", elements: "float64" }),
    says: "this.counts is an array with 0 in none of: element (as an array, it is an array, no typed array of float64)",
  },
  "the elements of the array with an element": {
    change: relisted({ form: "fixed", elements: "int32" }),
    says:
      "this.names is an array with 0 in none of: element " +
      "(as an array, it was made as fixed array of value, and is met as a fixed array of int32)",
  },
  "the keys of an access": {
    change: ({ answers }) => ({
      keysOf: (access) => (ts.isElementAccessExpression(access) ? ["length"] : answers.keysOf(access)),
    }),
    says: "this.counts has the key 1, which the answer does not name",
  },
  // No answer contradicts another here, and each array is as its kind says when a claim meets it.
  "an array that changes, as one that nothing changes": {
    change: regrown((elements) => ({ form: "fixed", elements })),
    says: "makes a fixed array of value that no longer holds the 0 elements that it was made with when the run is over",
  },
  "what an array holds when the run is over": {
    change: regrown((elements) => ({ form: "growing", elements: elements === "value" ? "number" : elements })),
    says: "makes a growing array of number that holds end at 2 when the run is over",
  },
  "an array that passes a test of instances": {
    change: (analysis) => {
      const object = objectAt(analysis, "array", (at) => at.getText() === "[4, 5]");
      const kind: ArrayKind = { form: "fixed", elements: "int32" };
      return {
        instanceTest: () => ({ passing: [{ form: "array", kind, object }], others: "fail" }),
      };
    },
    says: "list instanceof Grid is false",
  },
};

describe("#10777 the run of a program against the answers to its arrays", () => {
  let lists: Analysis;
  beforeAll(async () => {
    lists = await analysed(LISTS);
  }, SLOW);

  it("holds with the answers of the analysis", () => {
    const checked = lists.run();
    expect(checked).toMatchObject({ byFieldsAlone: 0, wrong: [], errors: [], reached: checked.probes });
  });

  it.each(Object.keys(FALSE_CLAIMS))("reports a false claim of %s", (name) => {
    expectBroken(lists, FALSE_CLAIMS[name]!);
  });

  it("takes any number for an element of a growing array of int32", () => {
    // The kind says how the array holds most of its numbers, and the others have a place of their own.
    const asInt32 = regrown((elements) => ({ form: "growing", elements: elements === "number" ? "int32" : elements }));
    expect(lists.answers.layoutOf(objectAt(lists, "array", (at) => at.getText() === "[]"))).toMatchObject({
      kind: { form: "growing", elements: "number" },
    });
    expect(brokenIn(lists, asInt32)).toEqual([]);
  });
});

/** Every array that a literal makes with elements of one kind, as an array of another. */
const reheld = (from: List["elements"], to: List["elements"]) =>
  rekinded((kind) =>
    kind.form !== "typed" && kind.form !== "dense" && kind.elements === from ? { ...kind, elements: to } : kind,
  );

/** Each claim that is false in `INSTANCES`, and what the run says of it. */
const FALSE_INSTANCES: Record<string, FalseClaim> = {
  "the instances in an array, as numbers": {
    change: reheld("instance", "int32"),
    says: [
      "points is an array with 0 in none of: element (as an array, it has object at 0, in a fixed array of int32)",
      "makes a fixed array of int32 that holds object at 0 when the run is over",
    ],
  },
  "an array that also holds null, as one of instances alone": {
    change: reheld("instance-or-null", "instance"),
    says: [
      "mixed is an array with 1 in none of: element (as an array, it has null at 1, in a fixed array of instance)",
      "makes a fixed array of instance that holds null at 1 when the run is over",
    ],
  },
};

describe("#10777 the run of a program against the answers to its arrays of instances", () => {
  let instances: Analysis;
  beforeAll(async () => {
    instances = await analysed(INSTANCES);
  }, SLOW);

  /** What the arrays of the program hold by the answers: the two literals, and the field of a box. */
  const heldBy = (answers: Answers): unknown[] => {
    const literal = (text: string) => {
      const form = answers.layoutOf(objectAt(instances, "array", (at) => at.getText() === text));
      return form?.form === "array" && form.kind.elements;
    };
    const { type } = layoutNamed({ ...instances, answers }, "Box").fields[0]!;
    return [
      literal("[new Point(1, 2), new Point(3, 4)]"),
      literal("[new Point(5, 6), null]"),
      type.kind === "array" && type.elements,
    ];
  };

  it("holds with the answers of the analysis, which give such an array a kind of its own", () => {
    const checked = instances.run();
    expect(checked).toMatchObject({ byFieldsAlone: 0, wrong: [], errors: [], reached: checked.probes });
    expect(heldBy(instances.answers)).toEqual(["instance", "instance-or-null", "instance"]);
  });

  it("gives the array that kind only where its objects are held as references, which whoever asks decides", () => {
    const { known, isVector } = instances;
    expect(heldBy(answersOf(known, isVector, () => false))).toEqual(["value", "value", "value"]);
    // An array is one of references only where all that it holds are.
    const onlyBoxes = answersOf(known, isVector, (_object, { name }) => name === "Box");
    expect(heldBy(onlyBoxes)).toEqual(["value", "value", "value"]);
  });

  it.each(Object.keys(FALSE_INSTANCES))("reports a false claim of %s", (name) => {
    expectBroken(instances, FALSE_INSTANCES[name]!);
  });
});
