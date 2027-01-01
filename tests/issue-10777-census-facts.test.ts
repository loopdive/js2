// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts held against the answers (`scripts/lib/value-census/todays-facts.mts`), statement by
// statement. On programs that make the facts state every compared part, the two agree. A statement that the facts lack
// shows, and so does each field of a statement that is changed by hand: but for the fields that `stated-facts.mts`
// lists with the reason why no answer is held against them.
import { beforeAll, describe, expect, it } from "vitest";
import { factsSaid, NOT_HELD } from "../scripts/lib/value-census/checks.mts";
import { COMPARED, FIELDS, NOT_COMPARED, STATED_ALONE } from "../scripts/lib/value-census/stated-facts.mts";
import type { FieldType } from "../src/ir/analysis/object-flow/sealed-layouts.js";
import type { SealedArray, SealedFacts } from "../src/ir/classes/sealed-facts.js";
import type { ts } from "../src/ts-api.js";
import { CLASSES, PARTS } from "./helpers/census-programs.js";
import { type Analysis, analysed, SLOW } from "./helpers/value-census.js";

/** The prototype gets a number after the first instance: no value that every instance finds there for good. */
const LATER = `
function Point(x) { this.x = x; }
Point.prototype.norm = function () { return this.x; };
export function run(reps: number): number {
  var p = new Point(2), total = 0;
  Point.prototype.scale = 3;
  for (var r = 0; r < reps; r++) total += p.x * p.scale + p.norm();
  return total;
}
`;

/** The compared parts that state something at nodes of the program, but for the bodies. */
const STATING = [
  "accesses",
  "choices",
  "indexed",
  "constructions",
  "generalConstructions",
  "literals",
  "calls",
  "instanceTests",
  "definitions",
  "keptReads",
  "arrays.accesses",
] as const;
type Stating = (typeof STATING)[number];
type Statements = ReadonlyMap<ts.Node, unknown>;

const statedOf = (facts: SealedFacts, part: Stating): Statements =>
  part === "arrays.accesses" ? facts.arrays.accesses : facts[part];

/** The part of the facts with other statements. */
const withPart = (facts: SealedFacts, part: Stating, stated: Statements): Partial<SealedFacts> =>
  (part === "arrays.accesses" ? { arrays: { ...facts.arrays, accesses: stated } } : { [part]: stated }) as never;

type Change = (stated: never, node: ts.Node, facts: SealedFacts) => unknown;

const each = (facts: SealedFacts, part: Stating, change: Change): Partial<SealedFacts> =>
  withPart(
    facts,
    part,
    new Map([...statedOf(facts, part)].map(([node, stated]) => [node, change(stated as never, node, facts)])),
  );

type Part = Exclude<keyof typeof FIELDS, "constructors">;
type StatedAt<Name extends Stating> = Name extends "arrays.accesses"
  ? SealedArray
  : SealedFacts[Exclude<Name, "arrays.accesses">] extends ReadonlyMap<ts.Node, infer Stated>
    ? Stated
    : never;

const TEXT: FieldType = { kind: "string", nullable: "never" };

/** For each field of what a part states: a statement with another value there, which does not hold in the program. */
const FALSE: {
  readonly [Name in Part]: {
    readonly [Field in keyof (typeof FIELDS)[Name]]: (stated: StatedAt<Name>, node: ts.Node) => StatedAt<Name>;
  };
} = {
  accesses: {
    key: (access) => ({ ...access, key: "other" }),
    receivers: (access) => ({ ...access, receivers: [] }),
    hasOtherReceivers: (access) => ({ ...access, hasOtherReceivers: !access.hasOtherReceivers }),
    mayBeNullish: (access) => ({ ...access, mayBeNullish: !access.mayBeNullish }),
    getters: (access) => ({ ...access, getters: new Map() }),
    setters: (access) => ({ ...access, setters: new Map() }),
  },
  indexed: {
    named: (access) => ({ ...access, named: [] }),
    isAny: (access) => ({ ...access, isAny: !access.isAny }),
  },
  keptReads: {
    key: (kept) => ({ ...kept, key: "other" }),
    stores: (kept) => ({ ...kept, stores: [] }),
  },
  calls: {
    targets: (call) => ({ ...call, targets: [] }),
    lacksMethod: (call) => ({ ...call, lacksMethod: "on others" }),
    access: (call) => ({ ...call, access: undefined }),
    place: (call, node) => ({ ...call, place: node as ts.Expression }),
    mayBeNullish: (call) => ({ ...call, mayBeNullish: !call.mayBeNullish }),
    self: (call) => ({ ...call, self: "own" }),
    args: (call) => ({ ...call, args: "own" }),
    after: (call) => ({ ...call, after: call.targets[0]!.callable }),
  },
  constructions: {
    maker: (made) => ({ ...made, maker: { ...made.maker } }),
    callable: (made) => ({ ...made, callable: undefined }),
    isSteady: (made) => ({ ...made, isSteady: !made.isSteady }),
    mayReturnInstance: (made) => ({ ...made, mayReturnInstance: !made.mayReturnInstance }),
    isTemporary: (made) => ({ ...made, isTemporary: !made.isTemporary }),
  },
  instanceTests: {
    passing: (test) => ({ ...test, passing: [] }),
    areAllStructs: (test) => ({ ...test, areAllStructs: !test.areAllStructs }),
    others: (test) => ({ ...test, others: "maybe" }),
  },
  "arrays.accesses": {
    form: (array) => ({ ...array, form: array.form === "growing" ? "fixed" : "growing" }) as SealedArray,
    elements: (array) => ({ ...array, elements: array.elements === "value" ? "float64" : "value" }) as SealedArray,
    element: (array) => ({ ...array, element: TEXT }),
    leastLength: (array) => ({ ...array, leastLength: array.leastLength + 1 }),
    mayBeNullish: (array) => ({ ...array, mayBeNullish: !array.mayBeNullish }),
  },
  definitions: {
    method: (defined) => ({ ...defined, method: "defineProperties" }),
    self: (defined, node) => ({ ...defined, self: node as ts.Expression }),
    args: (defined) => ({ ...defined, args: [] }),
    each: (defined) => ({ ...defined, each: [] }),
    receivers: (defined) => ({ ...defined, receivers: [] }),
    hasOtherReceivers: (defined) => ({ ...defined, hasOtherReceivers: !defined.hasOtherReceivers }),
  },
};

/** The parts whose statement is one thing: another one of the program in its place. */
const OTHER: {
  readonly [Name in Exclude<Stating, Part>]: (stated: StatedAt<Name>, node: ts.Node, facts: SealedFacts) => unknown;
} = {
  choices: (names) => new Map([...names].slice(1)),
  generalConstructions: (_callable, _node, { constructions }) => [...constructions.values()][0]!.callable,
  literals: (maker, _node, { constructors }) => constructors.find((other) => other !== maker),
};

/** What the comparison says of a body that no statement of the facts runs. */
const UNRUN = "bodies: the facts have a body that none of their statements runs";

const FIELD_CASES = (Object.keys(FALSE) as Part[]).flatMap((part) =>
  Object.keys(FALSE[part]).map((field) => ({
    part,
    field,
    change: (FALSE[part] as Record<string, Change>)[field]!,
    reason: (FIELDS[part] as Record<string, string>)[field]!,
  })),
);

describe("#10777 today's facts against the answers, statement by statement", () => {
  let programs: readonly Analysis[];
  /** The first of the programs that states the part, with how many statements. */
  const stating = (part: string): { program: Analysis; count: number } => {
    const [found] = programs.flatMap((program) => {
      const count = program.compare().stated[part] ?? 0;
      return count > 0 ? [{ program, count }] : [];
    });
    return found!;
  };
  beforeAll(async () => {
    programs = [await analysed(CLASSES), await analysed(PARTS)];
  }, SLOW);

  it("agree on programs that between them state every compared part", () => {
    const compared = programs.map((program) => program.compare());
    expect(compared.map(({ different, more }) => [different, more])).toEqual(programs.map(() => [[], []]));
    const parts = new Set(compared.flatMap(({ stated }) => Object.keys(stated)));
    expect([...parts].filter((part) => !NOT_COMPARED.has(part)).sort()).toEqual([...STATING, "bodies"].sort());
    expect(STATING.filter((part) => !stating(part))).toEqual([]);
  });

  it.each(STATING)("show each statement of the %s that the facts lack, where the answers imply them", (part) => {
    const { program, count } = stating(part);
    const { different } = program.compare({}, withPart(program.facts, part, new Map()));
    const lacking = `${part}: the answers imply a statement, and the facts have none`;
    expect(different.filter((line) => line.endsWith(lacking))).toHaveLength(part in STATED_ALONE ? 0 : count);
  });

  it.each(FIELD_CASES.filter(({ reason }) => reason === COMPARED))("report a false $field of the $part", (at) => {
    const { program } = stating(at.part);
    const { different } = program.compare({}, each(program.facts, at.part, at.change));
    expect(different.filter((line) => line.includes(`${at.part}: ${at.field} is `))).not.toEqual([]);
  });

  // What a call runs after it (`after`) is such a field: with another one, nothing runs the fields of the class.
  it.each(FIELD_CASES.filter(({ reason }) => reason !== COMPARED))(
    "hold no answer against the $field of the $part, and list it with the reason",
    ({ part, field, change, reason }) => {
      const { program } = stating(part);
      const { different } = program.compare({}, each(program.facts, part, change));
      expect(different.filter((line) => !line.endsWith(UNRUN))).toEqual([]);
      expect(NOT_HELD.split("\n")).toContain(`  ${part}.${field}: ${reason}`);
    },
  );

  it.each(Object.keys(OTHER) as (keyof typeof OTHER)[])("report other %s than the answers imply", (part) => {
    const { program } = stating(part);
    const { different } = program.compare({}, each(program.facts, part, OTHER[part] as Change));
    expect(different.filter((line) => line.includes(`${part}: `))).not.toEqual([]);
  });

  it("say what the facts state and which of it is only counted, and fail where the answers differ", () => {
    const [classes] = programs;
    expect(factsSaid(classes!.compare())).toEqual({
      lines: [
        expect.stringMatching(
          /^today's facts state \d+ accesses, 1 definitions, .*, 1 addends \(not compared\), \d+ bodies, 1 arrays\.accesses; the answers differ at 0 and say more at 0$/,
        ),
      ],
      failure: undefined,
    });
    const changed = classes!.compare({}, { definitions: new Map() });
    expect(factsSaid(changed)).toEqual({
      lines: [expect.stringMatching(/; the answers differ at 1 and say more at 0$/), `  ${changed.different[0]}`],
      failure: "the answers differ from today's facts at 1 places",
    });
    expect(NOT_HELD.split("\n")).toContain(`  keptReads: ${STATED_ALONE.keptReads}`);
  });

  it(
    "count what the answers say more of a struct than the facts do, and do not fail for it",
    async () => {
      const compared = (await analysed(LATER)).compare();
      expect(compared).toMatchObject({
        different: [],
        more: [expect.stringMatching(/: scale of Point is in a slot$/)],
      });
      expect(factsSaid(compared)).toEqual({
        lines: [expect.stringMatching(/; the answers differ at 0 and say more at 1$/)],
        failure: undefined,
      });
    },
    SLOW,
  );
});
