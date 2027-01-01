// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts held against the answers (`scripts/lib/value-census/todays-facts.mts`): on a program that
// makes the facts state each of their parts, the two agree, and the comparison reports a statement of any part, and an
// answer, that is changed by hand.
import { beforeAll, describe, expect, it } from "vitest";
import { factsSaid } from "../scripts/lib/value-census/checks.mts";
import { STATING, type StatingPart } from "../scripts/lib/value-census/stated-facts.mts";
import type { SealedAccess, SealedFacts } from "../src/ir/classes/sealed-facts.js";
import { type Analysis, analysed, moved, SLOW } from "./helpers/value-census.js";

/**
 * A struct, an object that stays general (the loop over its names), a global with a kept property, a key that is one
 * of two names, a key that is any name, a call that a text answers too, and a test of instances.
 */
const PARTS = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.toString = function () { return "p" + this.x; };
function Loose(v) { this.v = v; }
var Settings = {};
Settings.slop = 0.5;
function get(o, k) { return o[k]; }
function any(v, n) { return v[n]; }
export function run(reps: number): number {
  var p = new Point(1, 2), list = [1, 2, 3], loose = new Loose(4);
  var values = [p, "text"];
  var total = 0;
  for (var name in loose) total += name.length;
  for (var r = 0; r < reps; r++) {
    total += get(p, "x") + get(p, "y") + any(list, r % 3) + any(p, r % 2 ? "x" : "y");
    total += values[r % 2].toString().length + Settings.slop + (p instanceof Point ? 1 : 0);
  }
  return total;
}
`;

const each = <Node, Stated>(stated: ReadonlyMap<Node, Stated>, change: (stated: Stated) => Stated): Map<Node, Stated> =>
  new Map([...stated].map(([node, statement]) => [node, change(statement)]));

const nullish = (access: SealedAccess): SealedAccess => ({ ...access, mayBeNullish: !access.mayBeNullish });
const NULLISH = "the answer and the facts do not agree on whether null or undefined gets there";

type Compared = Exclude<StatingPart, "mixedCalls">;

/** The statements of one part changed by hand into what does not hold in `PARTS`, and what the comparison says. */
const FALSE_FACTS: Record<Compared, { change(facts: SealedFacts): Partial<SealedFacts>; readonly says: string }> = {
  accesses: { change: ({ accesses }) => ({ accesses: each(accesses, nullish) }), says: NULLISH },
  choices: { change: ({ choices }) => ({ choices: each(choices, (names) => each(names, nullish)) }), says: NULLISH },
  indexed: {
    change: ({ indexed }) => ({
      indexed: each(indexed, (access) => ({ ...access, named: access.named.map(nullish) })),
    }),
    says: NULLISH,
  },
  keptReads: {
    change: ({ keptReads }) => ({ keptReads: each(keptReads, (kept) => ({ ...kept, key: "other" })) }),
    says: "other is kept in a global, and the answer is in: ",
  },
  calls: {
    change: ({ calls }) => ({ calls: each(calls, (call) => ({ ...call, targets: [] })) }),
    says: "the answers name a function that the facts do not call",
  },
  constructions: {
    change: ({ constructions, constructors }) => ({
      constructions: each(constructions, (made) => ({
        ...made,
        maker: constructors.find((maker) => maker !== made.maker)!,
      })),
    }),
    says: "makes no instance of the struct",
  },
  generalConstructions: {
    change: ({ generalConstructions, constructions }) => ({
      generalConstructions: each(generalConstructions, () => [...constructions.values()][0]!.callable!),
    }),
    says: "the facts run one constructor directly, and the answers name another or several",
  },
  instanceTests: {
    change: ({ instanceTests }) => ({
      instanceTests: each(instanceTests, (test) => ({ ...test, others: test.others === "none" ? "fail" : "none" })),
    }),
    says: "other values: ",
  },
};

/** Answers changed by hand into what the facts do not say of `PARTS`. */
const FALSE_ANSWERS: Record<string, { change(analysis: Analysis): Parameters<Analysis["compare"]>[0]; says: string }> =
  {
    "where a property is": {
      change: moved(() => [{ in: "element", at: "String" }]),
      says: "x is in field, not element",
    },
    // The global has a layout of its own.
    "the layout with a field": {
      change: moved((found, _key, { facts }) =>
        found.map((place) => {
          if (place.in !== "field" || place.at.name !== "Point") return place;
          const other = facts.constructors.find(({ layout }) => layout.declaration !== place.at.declaration)!;
          return { in: "field", at: other.layout };
        }),
      ),
      says: "x is a field of Record<string, any>, which is another layout than the struct's",
    },
    "the functions of a call": {
      change: () => ({ targetsOf: () => ({ functions: [], hasUnnamed: false, mayThrow: false }) }),
      says: "the facts call a function that the answers do not name",
    },
    "what passes a test of instances": {
      change: () => ({ instanceTest: () => ({ passing: [], areAllStructs: true, others: "fail" }) }),
      says: "a struct passes, which is none of the objects that pass in the answers",
    },
  };

describe("#10777 today's facts against the answers", () => {
  let parts: Analysis;
  beforeAll(async () => {
    parts = await analysed(PARTS);
  }, SLOW);

  it("agree on a program that states every part, and say which part is only counted", () => {
    const compared = parts.compare();
    expect(compared).toMatchObject({ different: [], withoutReceiver: 0 });
    expect(Object.keys(compared.stated)).toEqual([...STATING]);
    expect(Object.values(compared.stated).every((count) => count > 0)).toBe(true);
    expect(compared.notCompared).toEqual({ mixedCalls: expect.stringContaining("not how each of them is called") });
    const { accesses, calls } = compared.stated;
    expect(factsSaid(compared)).toEqual({
      lines: [
        `today's facts state ${accesses} accesses, 2 choices, 2 indexed, 1 keptReads, ${calls} calls, ` +
          "1 mixedCalls (not compared), 1 constructions, 1 generalConstructions, 1 instanceTests; " +
          `0 accesses have no receiver to ask the flow for; the answers differ at 0 and say more at ${compared.more.length}`,
      ],
      failure: undefined,
    });
  });

  it.each(Object.keys(FALSE_FACTS) as Compared[])("report a false statement among the %s", (part) => {
    const { change, says } = FALSE_FACTS[part];
    const compared = parts.compare({}, change(parts.facts));
    expect(compared.different.join("\n")).toContain(says);
    expect(compared.stated).toEqual(parts.compare().stated);
    expect(factsSaid(compared).failure).toBe(
      `the answers differ from today's facts at ${compared.different.length} places`,
    );
  });

  it.each(Object.keys(FALSE_ANSWERS))("report a false answer to %s", (name) => {
    const { change, says } = FALSE_ANSWERS[name]!;
    const compared = parts.compare(change(parts));
    expect(compared.different.join("\n")).toContain(says);
    expect(factsSaid(compared).lines.length).toBeGreaterThan(1);
  });
});
