// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The run of a program against what the answers say of the members of its classes: an accessor runs code of
// the program and is no value that an object holds, and a method is told by the code that made it, which no
// expression gives (`membersMade` in `scripts/lib/value-census/births.mts`). And the run where only code says what an
// object has: the check looks at no such object, as its look would run that code a second time
// (`scripts/lib/run-lookup.mts`).
import { beforeAll, describe, expect, it } from "vitest";
import { CODE, lookedUp, plainRead, TRAPPED } from "../scripts/lib/run-lookup.mts";
import { differsAtEnd, differsFromAll, holdsElement } from "../scripts/lib/run-values.mts";
import type { AccessAnswer } from "../scripts/lib/value-census/answers.mts";
import { runSaid } from "../scripts/lib/value-census/checks.mts";
import { ts } from "../src/ts-api.js";
import {
  brokenIn,
  type Change,
  expectBroken,
  type FalseClaim,
  layoutNamed,
  objectAt,
} from "./helpers/census-claims.js";
import { type Analysis, analysed, moved, nodeOf, type Place, SLOW, unplaced } from "./helpers/value-census.js";

/**
 * Accessors of a class and one that `bind` made, two methods with one text, a constructor that returns the object of a
 * literal, and a method of the language.
 */
const MEMBERS = `
class Hot {
  constructor(c) { this.c = c; }
  get f() { return this.c * 2; }
  set f(v) { this.c = v / 2; }
  level() { return 1; }
}
class Cold {
  constructor(c) { this.k = c; }
  level() { return 1; }
}
function Made() { return { v: 1 }; }
function level(o) { return o.level(); }
function double(n) { return n * 2; }
Object.defineProperty(Cold.prototype, "twice", { get: double.bind(null, 2) });
export function run(reps: number): number {
  var hot = new Hot(3), cold = new Cold(4), list = [1], total = 0;
  for (var r = 0; r < reps; r++) {
    hot.f = 8;
    total += hot.f + level(hot) + level(cold) + new Made().v + cold.twice;
    list.push(r);
  }
  return total + cold.k + list.length;
}
`;

/**
 * Objects of which only code says what they have: instances above which a proxy is, and those whose prototype comes
 * from outside the file and has a getter. Each trap counts its runs, and the program throws where one ran that the
 * program did not run itself; so does what drives it, for the getter.
 */
const TRAPS = `
function Point(x) { this.x = x; }
function Heir(y) { this.y = y; }
function Given(y) { this.y = y; }
var traps = 0;
var counting = {
  get: function (target, key) { traps++; return target[key]; },
  set: function (target, key, value, receiver) { traps++; return Reflect.set(target, key, value, receiver); },
  getOwnPropertyDescriptor: function (target, key) { traps += 100; return Reflect.getOwnPropertyDescriptor(target, key); },
  getPrototypeOf: function (target) { traps += 100; return Reflect.getPrototypeOf(target); }
};
Heir.prototype = new Proxy({ z: 3 }, counting);
var kept = new Point(3);
export function run(reps: number, given: any): number {
  Given.prototype = given;
  var p = new Point(2), h = new Heir(4), g = new Given(5), total = 0;
  for (var r = 0; r < reps; r++) total += p.x + h.y + h.z + g.w + kept.x;
  // The store in the constructor of Heir looks above its object, and so does each read of z.
  if (traps !== 1 + reps) throw new Error("the traps counted " + traps);
  return total;
}
`;
const GIVEN = {
  drive: `var reads = 0; run(2, { get w() { reads++; return 1; } }); if (reads !== 2) throw new Error("the getter ran " + reads + " times");`,
};
/** Code that the analysis does not see puts a proxy where it has an instance: any look into it throws. */
const PROXIED = {
  drive: `
var looked = function () { throw new Error("a look into the proxy"); };
kept = new Proxy(new Point(3), { getOwnPropertyDescriptor: looked, getPrototypeOf: looked, ownKeys: looked });
run(2, {});`,
};

/** The answers with other parts for every access. */
const accessesWith =
  (changed: Partial<AccessAnswer>): Change =>
  ({ answers }) => ({
    accessOf: (receiver, key, isRead) => ({ ...answers.accessOf(receiver, key, isRead), ...changed }),
  });

/** The accessors of each property as another kind of place in the same object. */
const accessorsAs = (other: "slot" | "prototype") =>
  moved((found) => found.map((place): Place => (place.in === "accessor" ? { in: other, at: place.at } : place)));

/** The object that the analysis has for a function of the program. */
const functionAt = (analysis: Analysis, is: (at: ts.Node) => boolean) => objectAt(analysis, "function", is);

/** Each claim that is false in `MEMBERS`, and what the run says of it. */
const FALSE_CLAIMS: Record<string, FalseClaim> = {
  "an accessor, as a value that its object keeps": {
    change: accessorsAs("prototype"),
    says: "hot is object with f in none of: prototype",
  },
  "an accessor, as a property that its object holds": {
    change: accessorsAs("slot"),
    says: "hot is object with f in none of: slot",
  },
  // The text of a function does not tell which it is: both methods read `level() { return 1; }`.
  "the method that a call runs, of two with one text": {
    change: (analysis) => {
      const ofCold = functionAt(
        analysis,
        (at) => ts.isMethodDeclaration(at) && ts.isClassDeclaration(at.parent) && at.parent.name?.text === "Cold",
      );
      return {
        targetsOf(callee, isNew) {
          const targets = analysis.answers.targetsOf(callee, isNew);
          return { ...targets, functions: targets.functions.filter((fn) => fn !== ofCold) };
        },
      };
    },
    says: "o runs another function",
  },
  "a function of the language, as one of the program": {
    change: (analysis) => {
      const double = functionAt(analysis, (at) => ts.isFunctionDeclaration(at) && at.name?.text === "double");
      return {
        targetsOf(callee, isNew) {
          const targets = analysis.answers.targetsOf(callee, isNew);
          return targets.functions.every((fn) => fn.isBuiltIn) ? { ...targets, functions: [double] } : targets;
        },
      };
    },
    says: "list runs another function",
  },
};

describe("#10777 the run of a program against the answers to the members of its classes", () => {
  let members: Analysis;
  beforeAll(async () => {
    members = await analysed(MEMBERS);
  }, SLOW);

  it("holds with the answers of the analysis", () => {
    // What `new Made()` gives is the object of the literal: the first code that gave an object made it.
    const checked = members.run();
    expect(checked).toMatchObject({ byFieldsAlone: 0, wrong: [], errors: [], reached: checked.probes });
    expect(checked.checked).toBe(checked.probes);
  });

  it.each(Object.keys(FALSE_CLAIMS))("reports a false claim of %s", (name) => {
    expectBroken(members, FALSE_CLAIMS[name]!);
  });

  it("reports each access that runs an accessor where the answer says that none does, and no other", () => {
    // The setter and the getter of the class, and the function that `bind` made of one of the program.
    expect(brokenIn(members, accessesWith({ canRunCode: false })).sort()).toEqual([
      "cold runs an accessor of the program for twice (2 times)",
      "hot runs an accessor of the program for f (2 times)",
      "hot runs an accessor of the program for f (2 times)",
    ]);
  });
});

/** What the run says of the accesses of `TRAPS` that get to a proxy, where an answer is wrong of them. */
const IN_PROXY = [
  "h looks up z in a proxy, which the answer does not leave open (2 times)",
  "this looks up y in a proxy, which the answer does not leave open (1 times)",
];

describe("#10777 the run of a program where only code says what an object has", () => {
  let traps: Analysis;
  beforeAll(async () => {
    traps = await analysed(TRAPS);
  }, SLOW);
  it("runs no trap of a proxy and no getter a second time, and holds with the answers of the analysis", () => {
    const checked = traps.run({}, GIVEN);
    expect(checked).toMatchObject({ wrong: [], errors: [], thrown: undefined });
    expect(runSaid(checked).failure).toBeUndefined();
  });

  it("has an access above an instance as one that can run code, where its prototype comes from outside", () => {
    const { known, answers } = traps;
    for (const text of ["g.w", "h.z"]) {
      const access = nodeOf(traps, text, ts.isPropertyAccessExpression);
      const answer = answers.accessOf(known.expression(access.expression), access.name.text, true);
      expect(answer, text).toMatchObject({ found: [], unknown: ["refused: unknown prototype"], canRunCode: true });
    }
    const own = nodeOf(traps, "p.x", ts.isPropertyAccessExpression);
    expect(answers.accessOf(known.expression(own.expression), "x", true)).toMatchObject({ canRunCode: false });
  });

  it("reports each access that runs code where the answer says that none does, and looks into no proxy for it", () => {
    expect(brokenIn(traps, accessesWith({ canRunCode: false }), GIVEN).sort()).toEqual([
      "g runs an accessor of the program for w (2 times)",
      ...IN_PROXY,
    ]);
  });

  it("reports an access that gets to a proxy where the answer leaves nothing open", () => {
    expectBroken(traps, { change: accessesWith({ unknown: [] }), says: IN_PROXY }, GIVEN);
  });

  it("reports a proxy that gets to a claim, and does not look into it", () => {
    const checked = traps.run({}, PROXIED);
    expect(unplaced(checked.wrong)).toEqual(["kept is a proxy, of which the answers claim nothing (2 times)"]);
    expect(runSaid(checked).failure).toBe("1 claims broken");
  });

  it("runs no code of a value to see what it has above itself, what an array holds, or whether it is an int32", () => {
    let ran = 0;
    const ranFor = <T>(given: T): T => {
      ran++;
      return given;
    };
    const counting: ProxyHandler<object> = {
      get: (target, key, receiver) => ranFor(Reflect.get(target, key, receiver)),
      getOwnPropertyDescriptor: (target, key) => ranFor(Reflect.getOwnPropertyDescriptor(target, key)),
      getPrototypeOf: (target) => ranFor(Reflect.getPrototypeOf(target)),
      ownKeys: (target) => ranFor(Reflect.ownKeys(target)),
    };
    const getter = { get: () => ran++, configurable: true };
    const point = [layoutNamed(traps, "Point")];
    const fixed = { form: "fixed", elements: "int32" } as const;
    // An object that does not have the field itself finds it above: there a value is one, and code gives none.
    expect(differsFromAll(point, { x: 1 }, true)).toBeUndefined();
    expect(differsFromAll(point, Object.create({ x: 1 }), true)).toBeUndefined();
    expect(differsFromAll(point, Object.create({ x: "one" }), true)).toBe("has one in x, which is int32");
    for (const above of [Object.defineProperty({}, "x", getter), new Proxy({ x: 1 }, counting)])
      expect(differsFromAll(point, Object.create(above), true)).toBe("has no x of its own, which code above it gives");

    expect(differsAtEnd(fixed, [1, 2], [1, 2])).toBeUndefined();
    expect(differsAtEnd(fixed, Object.defineProperty([1, 2], 1, getter))).toBe(
      "holds Symbol(what only code gives) at 1",
    );
    // The language makes a number of an object by its code, and of a symbol or a big integer it throws.
    const counted = { valueOf: () => ran++ };
    expect([1, -0, 1.5, "1", counted, Symbol("one"), 1n].map((value) => holdsElement(fixed, value))).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);

    const deep = Object.create(Object.create(new Proxy({ x: 1 }, counting), { y: { value: 2 } }));
    expect(lookedUp(deep, "y")).toMatchObject({ isOwn: false, has: { value: 2 } });
    expect(lookedUp(deep, "x")).toBe(TRAPPED);
    expect([plainRead(deep, "y"), plainRead(deep, "x"), plainRead({}, "x")]).toEqual([2, CODE, undefined]);
    expect(plainRead(Object.defineProperty({}, "x", getter), "x")).toBe(CODE);
    expect(ran).toBe(0);
  });
});
