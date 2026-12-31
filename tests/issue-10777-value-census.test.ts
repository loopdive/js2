// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of values on small programs, by the criteria of the issue: the answers of the analysis name one
// form wherever the finished code proves one, they hold on a real run, a run and today's facts each report an answer
// that is changed by hand, and a class gets the same answers however it is spelled.
import { describe, expect, it } from "vitest";
import { type Answers, answersOf } from "../scripts/lib/value-census/answers.mts";
import { type CensusRow, censusOf } from "../scripts/lib/value-census/census.mts";
import { observeCompiles } from "../scripts/lib/value-census/observe.mts";
import { checkAnswers } from "../scripts/lib/value-census/run-check.mts";
import { todaysFacts } from "../scripts/lib/value-census/todays-facts.mts";
import { compile } from "../src/test262/test262-prepared-entry.js";

/** As the harness of the benchmarks compiles. `performanceReport` keeps the places of the operations in the code. */
const OPTIONS = {
  fileName: "program.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  validate: false,
  inferModuleStrictArguments: false,
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  performanceReport: true,
} as const;

const DRIVE = "run(2);";
const SLOW = 120_000;

async function analysed(source: string) {
  const watch = observeCompiles();
  const result = await compile(source, OPTIONS);
  const { objects, program } = watch.stop().at(-1)!;
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const { types, isVector, facts } = objects!;
  const answers = answersOf(types, isVector);
  return {
    answers,
    rows: censusOf(objects!, program, answers).rows,
    run: (changed: Answers = answers) => checkAnswers(types, changed, DRIVE),
    facts: (changed: Answers = answers) => todaysFacts(types, facts!, changed),
  };
}

const CONSTRUCTORS = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
function Circle(center, radius) { this.center = center; this.radius = radius; }
Circle.prototype.area = function () { return 3 * this.radius * this.radius; };
function sum(points) {
  var total = 0;
  for (var i = 0; i < points.length; i++) total += points[i].norm();
  return total;
}
export function run(reps: number): number {
  var points = [new Point(1, 2), new Point(3, 4)];
  var circle = new Circle(points[0], 2);
  var total = 0;
  for (var r = 0; r < reps; r++) total += sum(points) + circle.area() + (circle instanceof Circle ? 1 : 0);
  return total;
}
`;

const USES = `
export function run(reps: number): number {
  var shapes = [new Square("a", 2), new Square("b", 3)];
  var total = 0;
  for (var r = 0; r < reps; r++) for (var i = 0; i < shapes.length; i++) total += shapes[i].area() + shapes[i].name.length;
  return total;
}
`;
const CLASSES = `
class Shape { constructor(name) { this.name = name; } area() { return 0; } }
class Square extends Shape { constructor(name, side) { super(name); this.side = side; } area() { return this.side * this.side; } }
`;
/** The three spellings that the bundles of "Are We Fast Yet" have, and that the finished code proves differently. */
const SPELLINGS = {
  declared: `${CLASSES}${USES}`,
  expressed: `${CLASSES.replace(/class (\w+)/g, "var $1 = class").replace(/\}\n/g, "};\n")}${USES}`,
  wrapped: `
var __commonJS = (cb, mod) => function __require() { return mod || (0, cb[Object.keys(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports; };
var require_shapes = __commonJS({ "shapes.js"(exports, module) {${CLASSES}module.exports = { Square };
} });
var { Square } = require_shapes();
${USES}`,
};

const said = (rows: readonly CensusRow[]): string[] =>
  rows.map(({ text, answer, why }) => `${text}: ${answer} ${why}`).sort();

describe("#10777 the census of values", () => {
  it(
    "names one form wherever the finished code proves one, and holds on a run",
    async () => {
      const { rows, run, facts } = await analysed(CONSTRUCTORS);
      const proven = rows.filter(({ code }) => code === "proven");
      expect(proven.length).toBeGreaterThan(20);
      // What comes in through a typed export is the one value that only the finished code knows.
      expect(proven.filter(({ answer }) => answer !== "direct").map(({ why }) => why)).toEqual([
        "value from outside the file",
      ]);
      const { probes, reached, wrong, thrown } = run();
      expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
      expect(reached).toBe(probes);
      expect(probes).toBeGreaterThan(40);
      const { stated, different } = facts();
      expect(different).toEqual([]);
      expect(stated).toBeGreaterThan(10);
    },
    SLOW,
  );

  it(
    "reports each answer that is changed by hand",
    async () => {
      const { answers, run, facts } = await analysed(CONSTRUCTORS);
      const changed: Record<string, Partial<Answers>> = {
        type: { typeOf: () => ({ kind: "string", nullable: "never" }) },
        access: { accessOf: () => ({ found: [{ in: "element", at: "String" }], unknown: [], mayBeNullish: false }) },
        targets: { targetsOf: () => ({ functions: [], hasUnnamed: false, mayThrow: false }) },
        test: { instanceTest: () => ({ passing: [], areAllStructs: true, others: "fail" }) },
      };
      for (const [name, change] of Object.entries(changed))
        expect(run({ ...answers, ...change }).wrong, name).not.toEqual([]);
      // Today's facts say where a property is and what a call runs: they notice those two.
      for (const name of ["access", "targets"])
        expect(facts({ ...answers, ...changed[name] }).different, name).not.toEqual([]);
    },
    SLOW,
  );

  it(
    "asks a call through `call` for the function that runs",
    async () => {
      const { rows, run, facts } = await analysed(`
function Shape(name) { this.name = name; }
function Square(name, side) { Shape.call(this, name); this.side = side; }
Square.prototype.area = function () { return this.side * this.side; };
${USES}`);
      expect(said(rows)).toContain("Shape.call(this, name): direct target");
      expect(run().wrong).toEqual([]);
      expect(facts().different).toEqual([]);
    },
    SLOW,
  );

  it(
    "gives a class the same answers however it is spelled",
    async () => {
      const [declared, expressed, wrapped] = await Promise.all(Object.values(SPELLINGS).map(analysed));
      const answers = said(declared!.rows);
      expect(answers).toContain("this.side = side: direct field");
      expect(answers).toContain("shapes[i].area(): direct target");
      expect(said(expressed!.rows)).toEqual(answers);
      expect(said(wrapped!.rows)).toEqual(expect.arrayContaining(answers));
      for (const each of [declared, expressed, wrapped]) {
        expect(each!.run().wrong).toEqual([]);
        expect(each!.facts().different).toEqual([]);
      }
    },
    SLOW,
  );
});
