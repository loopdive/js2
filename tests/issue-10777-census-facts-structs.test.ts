// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts held against the answers, beyond the single statements of
// `issue-10777-census-facts.test.ts`: what a struct says of all its instances, which bodies the facts have and for
// which call of a helper, and what `super(…)` runs.
import { beforeAll, describe, expect, it } from "vitest";
import { answersOf } from "../scripts/lib/value-census/answers.mts";
import type { ComparedOf, FIELDS } from "../scripts/lib/value-census/stated-facts.mts";
import { todaysFacts } from "../scripts/lib/value-census/todays-facts.mts";
import type { FieldType, SealedLayout } from "../src/ir/analysis/object-flow/sealed-layouts.js";
import type { SealedConstructor } from "../src/ir/classes/sealed-constructors.js";
import type { SealedView } from "../src/ir/classes/sealed-facts.js";
import type { ts } from "../src/ts-api.js";
import { CLASSES, INSTANCES, RAY } from "./helpers/census-programs.js";
import { type Analysis, analysed, SLOW, unplaced } from "./helpers/value-census.js";

/** A helper that makes a class with each call: the facts have a struct for each call of it. */
const HELPERS = `
function counter(step) {
  function Counter(start) { this.n = start; }
  Counter.prototype.next = function () { this.n += step; return this.n; };
  return Counter;
}
var ByOne = counter(1), ByTwo = counter(2);
export function run(reps: number): number {
  var a = new ByOne(0), b = new ByTwo(10), total = 0;
  for (var r = 0; r < reps; r++) total += a.next() + b.next();
  return total;
}
`;

/** A parent with code above one without, a parent without code and without a parent, and a function as the parent. */
const SUPERS = `
class A { constructor(a) { this.a = a; } }
class Empty extends A {}
class B extends Empty { constructor(a, b) { super(a); this.b = b; } }
class Bare {}
class C extends Bare { count = 1; constructor(c) { super(); this.c = c; } }
function F(f) { this.f = f; }
class D extends F { constructor(d) { super(d); this.d = d; } }
export function run(reps: number): number {
  var b = new B(1, 2), c = new C(3), d = new D(4), total = 0;
  for (var r = 0; r < reps; r++) total += b.a + b.b + c.c + c.count + d.d + d.f;
  return total;
}
`;

const UNRUN = "bodies: the facts have a body that none of their statements runs";
const LACKING = "the answers imply a statement, and the facts have none";

/** The layout with another type for one of its fields. */
const retyped = (layout: SealedLayout, name: string, type: Partial<FieldType>): SealedLayout => ({
  ...layout,
  fields: layout.fields.map((field) =>
    field.name === name ? { ...field, type: { ...field.type, ...type } as FieldType } : field,
  ),
});

type Said = Partial<SealedConstructor>;
type Field = keyof typeof FIELDS.constructors;
type Held = ComparedOf<typeof FIELDS.constructors>;

const VEC = "Vec { count: int32; x: number; y: int32; items: fixed array of int32; id: number }";
const asVec = (fields: string): string => `the struct is Vec { ${fields} }, and by the answers ${VEC}`;

/** For each compared field of what the facts say of a struct: what does not hold for `Vec`, and what that shows as. */
const FALSE_STRUCTS: {
  readonly [Name in Held]: readonly { what: string; change(maker: SealedConstructor): Said; says: string }[];
} = {
  layout: [
    {
      what: "a field less",
      change: ({ layout }) => ({ layout: { ...layout, fields: layout.fields.slice(1) } }),
      says: asVec("x: number; y: int32; items: fixed array of int32; id: number"),
    },
    {
      what: "a text in a field of numbers",
      change: ({ layout }) => ({ layout: retyped(layout, "y", { kind: "string" }) }),
      says: asVec("count: int32; x: number; y: string; items: fixed array of int32; id: number"),
    },
    {
      what: "a field that can be undefined",
      change: ({ layout }) => ({ layout: retyped(layout, "y", { nullable: "undefined" }) }),
      says: asVec("count: int32; x: number; y: int32 or undefined; items: fixed array of int32; id: number"),
    },
    {
      what: "another kind of array in a field",
      change: ({ layout }) => ({ layout: retyped(layout, "items", { form: "typed", elements: "float64" } as never) }),
      says: asVec("count: int32; x: number; y: int32; items: typed array of float64; id: number"),
    },
  ],
  context: [
    {
      what: "for one call of a helper",
      change: () => ({ context: {} as never }),
      says: "no object has the layout of the struct Vec",
    },
  ],
  kept: [
    {
      what: "no value of the prototype",
      change: () => ({ kept: new Map() }),
      says: "sum of Vec is in lookup, and by the answers kept",
    },
    {
      what: "another value of the prototype",
      change: ({ kept }) => ({ kept: new Map([...kept.keys()].map((key) => [key, kept.get("toString")!])) }),
      says: "constructors: Vec keeps another value under sum than its instances find above",
    },
  ],
  accessors: [
    {
      what: "no accessors",
      change: () => ({ accessors: new Map() }),
      says: "len of Vec is in lookup, and by the answers accessor",
    },
    {
      what: "the setter as the getter",
      change: ({ accessors }) => ({
        accessors: new Map([...accessors].map(([key, { get, set }]) => [key, { get: set, set: get }])),
      }),
      says: "constructors: Vec has other accessors under len than the answers find",
    },
  ],
};

/** The fields of a struct that no answer is held against, each with another value. */
const UNHELD: { readonly [Name in Exclude<Field, Held>]: (maker: SealedConstructor) => Said } = {
  isLiteral: ({ isLiteral }) => ({ isLiteral: !isLiteral }),
  hasOnePrototype: ({ hasOnePrototype }) => ({ hasOnePrototype: !hasOnePrototype }),
  privateElements: ({ layout }) => ({ privateElements: new Set([layout.declaration as ts.ClassElement]) }),
};

const FALSE_CASES = (Object.keys(FALSE_STRUCTS) as Held[]).flatMap((field) =>
  FALSE_STRUCTS[field].map((each) => ({ field, ...each })),
);

describe("#10777 today's facts against the answers, struct by struct", () => {
  let classes: Analysis;
  /** What the comparison says while a struct of the facts says something else, which it takes back. */
  const saysWith = ({ facts, compare }: Analysis, name: string, change: (maker: SealedConstructor) => Said) => {
    const maker = facts.constructors.find(({ layout }) => layout.name === name)!;
    const real = { ...maker };
    Object.assign(maker, change(maker));
    try {
      return unplaced(compare().different);
    } finally {
      Object.assign(maker, real);
    }
  };
  beforeAll(async () => {
    classes = await analysed(CLASSES);
  }, SLOW);

  it.each(FALSE_CASES)("report a struct with a false $field: $what", ({ change, says }) => {
    expect(saysWith(classes, "Vec", change)).toContain(says);
    expect(classes.compare().different).toEqual([]);
  });

  it.each(Object.keys(UNHELD) as (keyof typeof UNHELD)[])("hold no answer against the %s of a struct", (field) => {
    expect(saysWith(classes, "Vec", UNHELD[field])).toEqual([]);
  });

  it("hold the bodies to what the statements of the facts run", () => {
    const { facts, compare, known, underToday } = classes;
    const unrun = "bodies: a statement of the facts runs code that they have no body for";
    expect(unplaced(compare({}, { bodies: new Map([...facts.bodies].slice(1)) }).different)).toContain(unrun);
    expect(unplaced(compare({}, { calls: new Map() }).different)).toContain(UNRUN);
    // A body without a context is lowered with the facts of the whole program: the two are one statement.
    const apart = todaysFacts(known, { ...facts, accesses: new Map() }, underToday);
    expect(unplaced(apart.different)).toContain(
      "bodies: a body without a context has other accesses than the whole program",
    );
  });

  it(
    "match each struct to the objects of one call of the helper that makes its class",
    async () => {
      const helpers = await analysed(HELPERS);
      expect(helpers.facts.constructors.map(({ layout, context }) => [layout.name, context !== undefined])).toEqual([
        ["Counter", true],
        ["Counter", true],
      ]);
      expect(helpers.compare()).toMatchObject({ different: [], more: [] });
      const [, { context }] = helpers.facts.constructors;
      for (const other of [undefined, context])
        expect(saysWith(helpers, "Counter", () => ({ context: other }))).toContain(
          "no object has the layout of the struct Counter",
        );
    },
    SLOW,
  );

  it(
    "compare a body for one call of a helper in the context of that call",
    async () => {
      const ray = await analysed(RAY);
      const honest = ray.compare();
      expect(honest).toMatchObject({ different: [], more: [] });
      const inContext = [...ray.facts.bodies].filter(([{ context }]) => context);
      expect(inContext).toHaveLength(2);
      for (const [callable, view] of inContext) {
        const saysOf = (stated: Partial<SealedView>): string[] =>
          unplaced(
            ray.compare({}, { bodies: new Map(ray.facts.bodies).set(callable, { ...view, ...stated }) }).different,
          );
        expect(view.accesses.size).toBeGreaterThan(0);
        expect(saysOf({ accesses: new Map() })).toEqual([`accesses: ${LACKING}`]);
        expect(saysOf({ calls: new Map() })).toEqual([`calls: ${LACKING}`, UNRUN]);
      }
      const counted = [ray.facts, ...inContext.map(([, view]) => view)].map(({ accesses }) => accesses.size);
      expect(honest.stated.accesses).toBe(counted.reduce((sum, count) => sum + count));
    },
    SLOW,
  );

  it(
    "hold an array of instances against the answers asked with today's structs, which alone are references",
    async () => {
      const { known, isVector, compare } = await analysed(INSTANCES);
      expect(compare()).toMatchObject({ different: [], more: [] });
      // Asked with no struct, the answers give the arrays no kind of their own.
      expect(unplaced(compare(answersOf(known, isVector, () => false)).different)).toEqual(
        expect.arrayContaining([
          "the struct is Box { list: fixed array of instance }, and by the answers Box { list: fixed array of value }",
          "arrays.accesses: elements is instance in the facts, and value by the answers",
          "arrays.accesses: elements is instance-or-null in the facts, and value by the answers",
        ]),
      );
    },
    SLOW,
  );

  it(
    "hold what super(…) runs against the class that the answers name above",
    async () => {
      const supers = await analysed(SUPERS);
      const { facts, compare } = supers;
      expect(compare()).toMatchObject({ different: [], more: [] });
      const calls = [...facts.calls];
      const stated = calls.filter(([node]) => node.getText().startsWith("super("));
      // The function above `D` takes no direct call.
      expect(stated.map(([node, { targets, after }]) => [node.getText(), targets.length, after !== undefined])).toEqual(
        [
          ["super(a)", 1, false],
          ["super()", 0, true],
        ],
      );
      const others = calls.filter((call) => !stated.includes(call));
      expect(unplaced(compare({}, { calls: new Map(others) }).different)).toEqual(
        expect.arrayContaining([`calls: ${LACKING}`, `calls: ${LACKING}`]),
      );
      const [[above, withCode], [bare, withNone]] = stated as [(typeof stated)[number], (typeof stated)[number]];
      const swapped = new Map([...others, [above, { ...withCode, targets: [] }], [bare, { ...withNone, ...withCode }]]);
      expect(unplaced(compare({}, { calls: swapped }).different)).toEqual(
        expect.arrayContaining([
          "calls: targets is {} in the facts, and {constructor(a) { this.a = a; }: []} by the answers",
          "calls: targets is {constructor(a) { this.a = a; }: []} in the facts, and {} by the answers",
        ]),
      );
    },
    SLOW,
  );
});
