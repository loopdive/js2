// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of values on small programs: the answers of the analysis name one form wherever the finished
// code proves one, a place gets the worst answer to what it asks, and every compile is told the analysis of its own
// program. The answers themselves, the run of a program, today's facts, the spellings and the command have files of
// their own.
import { describe, expect, it } from "vitest";
import { reportSaid } from "../scripts/lib/value-census/checks.mts";
import { sumsOf, tableOf } from "../scripts/lib/value-census/table.mts";
import { type ObjectAnalysis, subscribeObjectAnalysis } from "../src/ir/classes/sealed-program.js";
import { BY_CALL, CONSTRUCTORS, PARTS, RAY } from "./helpers/census-programs.js";
import { analysed, OPTIONS, observed, rowAt, SLOW, said } from "./helpers/value-census.js";

/** Each use of an object that is more than a look at one property, and a key that the file does not spell. */
const USES = `
function Point(x, y) { this.x = x; this.y = y; }
var Settings = {};
Settings.slop = 0.5;
export function run(reps: number): number {
  var p = new Point(1, 2);
  var nums = [1, 2, 3];
  var total = 0;
  for (var k in p) total += k.length;
  for (var n of nums) total += n;
  if ("x" in p) total += 1;
  var copy = [...nums];
  var text = p + "";
  var key = reps % 2 ? "x" : "y";
  return total + p[key] + copy.length + text.length + Settings.slop;
}
`;

/** Calls and accesses that ask more than for the targets of a named function or the place of a spelled property. */
const ASKS = `
function Point(x) { this.x = x; }
function make() { return function () { return 1; }; }
var a = make(), b = make();
var table = { one: function () { return 1; }, two: function () { return 2; } };
var first = { get fn() { return a; } }, second = { get fn() { return a; } };
var set = new Set([1, 2]);
function sum(x, y) { return x + y; }
function fail(): string { throw new Error("no"); }
export function run(reps: number): number {
  var p = new Point(1), total = 0;
  for (var r = 0; r < reps; r++) {
    total += (r % 2 ? a : b)();
    total += (r % 2 ? first : second).fn();
    total += table[String(r)]();
    total += sum(...set);
    for (var v of set) total += v;
    try { total += p[fail()]; } catch (e) {}
  }
  return total;
}
`;

describe("#10777 the census of values", () => {
  it(
    "names one form wherever the finished code proves one, and counts as the compiler's report does",
    async () => {
      const { rows, reported } = await analysed(CONSTRUCTORS);
      const proven = rows.filter(({ code }) => code === "proven");
      expect(proven.length).toBeGreaterThan(20);
      // What comes in through a typed export is the one value that only the finished code knows.
      expect(proven.filter(({ answer }) => answer !== "direct").map(({ why }) => why)).toEqual([
        "value from outside the file",
      ]);
      expect(new Set(rows.map(({ file }) => file))).toEqual(new Set([OPTIONS.fileName]));
      expect(reportSaid(rows, reported)).toEqual({ lines: [expect.stringContaining(`${proven.length} proven`)] });
      const { proven: count, guessed } = reported;
      expect(reportSaid(rows, { ...reported, proven: count - 1, guessed: guessed + 1 }).failure).toBe(
        `the census and the compiler's report count differently: proven ${count} against ${count - 1}, guessed ${guessed} against ${guessed + 1}`,
      );
    },
    SLOW,
  );

  it(
    "gives a place the worst answer to what it asks, and says which use of an object has no form",
    async () => {
      const answers = said((await analysed(USES)).rows);
      for (const line of [
        "for (var k in p) total += k.length;: closed properties that are listed",
        '"x" in p: closed properties that are listed',
        'p + "": closed object that is converted',
        "p[key]: closed key that is not spelled",
        // The loop over its names costs every instance its layout.
        "this.x = x: closed refused: for-in",
        "for (var n of nums) total += n;: direct array",
        "[...nums]: direct array",
        "copy.length: direct element",
        "Settings.slop: direct field",
      ])
        expect(answers).toContain(line);
    },
    SLOW,
  );

  it(
    "asks a call for the read of its callee and for what it spreads, and counts two functions of one text as one",
    async () => {
      const answers = said((await analysed(ASKS)).rows);
      for (const line of [
        "(r % 2 ? a : b)(): direct target",
        // One function, which the read gets from one of two getters.
        "(r % 2 ? first : second).fn(): several 2 accessors",
        "table[String(r)](): closed key that is not spelled",
        "sum(...set): closed dynamic that is iterated",
        "for (var v of set) total += v;: closed dynamic that is iterated",
        // No key gets to the access, so it never runs.
        "p[fail()]: unreached",
      ])
        expect(answers).toContain(line);
    },
    SLOW,
  );

  it(
    "says at each place whether today's facts state something there: for all its runs, in a body for some calls, or not",
    async () => {
      const statedAt = async (program: string, texts: readonly string[]) => {
        const { rows } = await analysed(program);
        return texts.map((text) => [...new Set(rows.filter((row) => row.text === text).map(({ facts }) => facts))]);
      };
      // An access, an access of an array, a construction, an `instanceof`; no key that is spelled, and a value.
      const parts = [
        "this.x",
        "values[r % 2]",
        "new Point(1, 2)",
        "p instanceof Point",
        "v[n]",
        "name.length",
        "r % 3",
      ];
      expect(await statedAt(PARTS, parts)).toEqual([["all"], ["all"], ["all"], ["all"], ["all"], ["none"], ["none"]]);
      // The constructor of both classes is one function: what it calls is stated for each call of the helper.
      const ray = ["p.dot(r.to)", "this.initialize.apply(this, arguments)"];
      expect(await statedAt(RAY, ray)).toEqual([["all"], ["body"]]);
    },
    SLOW,
  );

  it(
    "tells each compile the analysis of its own program, and a program without one that it has none",
    async () => {
      const told: (ObjectAnalysis | undefined)[] = [];
      const stop = subscribeObjectAnalysis((analysis) => void told.push(analysis));
      const NO_OBJECTS = "export function run(reps: number): number { return reps + 1; }";
      const [first, second, third] = await observed([CONSTRUCTORS, NO_OBJECTS, BY_CALL]);
      stop();
      // A compile can ask more than once. What it is told last is its own, and never that of the compile before.
      const inTurn = told.filter(
        (analysis, at) => at === 0 || (analysis === undefined) !== (told[at - 1] === undefined),
      );
      expect(inTurn.map((analysis) => analysis !== undefined)).toEqual([true, false, true]);
      expect([first!.analysis === told[0], second!.analysis, third!.analysis === told.at(-1)]).toEqual([
        true,
        undefined,
        true,
      ]);
      const layouts = ({ facts }: ObjectAnalysis) => facts.constructors.map(({ layout }) => layout.name);
      expect([layouts(told[0]!), layouts(told.at(-1)!)]).toEqual([["Point", "Circle"], ["Square"]]);
      const files = [...told[0]!.known.sources].map(({ fileName }) => fileName);
      expect(files).toContain(OPTIONS.fileName);
      // A listener that has stopped hears no more.
      const heard = told.length;
      await observed([CONSTRUCTORS]);
      expect(told).toHaveLength(heard);
    },
    SLOW,
  );

  it("counts the places by what the code proves and what the answers name, without the code that was left out", () => {
    const sums = sumsOf([
      rowAt("a:1", "p.x", "direct", "proven"),
      rowAt("a:2", "p.y", "direct", "dynamic"),
      rowAt("a:3", "q.z", "closed", "proven"),
      rowAt("a:4", "r()", "several", "guessed"),
      rowAt("a:5", "s.w", "direct", "removed"),
    ]);
    expect(sums).toMatchObject({ places: 4, code: 2, direct: 2, several: 1, closed: 1, onlyCode: 1, onlyAnswer: 2 });
    const [head, program, all] = tableOf(new Map([["one.js", sums]])).split("\n");
    expect(head).toMatch(/^program +places +code +one form/);
    expect(program).toMatch(/^one\.js +4 +2 \(50 %\) +2 \(50 %\)/);
    expect(all!.replace(/^all {3}/, "one.js")).toBe(program);
  });
});
