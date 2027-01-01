// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The census of values on small programs, by the criteria of the issue: the answers of the analysis name one
// form wherever the finished code proves one, they hold on a real run, each check reports an answer that is changed by
// hand, a class gets the same answers however it is spelled, and the command fails where a check does.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Answers, answersOf } from "../scripts/lib/value-census/answers.mts";
import { type CensusRow, censusOf } from "../scripts/lib/value-census/census.mts";
import { factsSaid, reportSaid, runSaid } from "../scripts/lib/value-census/checks.mts";
import { observeCompiles } from "../scripts/lib/value-census/observe.mts";
import { checkAnswers } from "../scripts/lib/value-census/run-check.mts";
import { sameAnswers } from "../scripts/lib/value-census/spellings.mts";
import { todaysFacts } from "../scripts/lib/value-census/todays-facts.mts";
import { compile, requiredPreparedPerformanceReport } from "../src/test262/test262-prepared-entry.js";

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

/** The compiles of `sources`, in their order, as one observer sees them. */
async function observed(sources: readonly string[]) {
  const watch = observeCompiles();
  const results: Awaited<ReturnType<typeof compile>>[] = [];
  for (const source of sources) results.push(await compile(source, OPTIONS));
  const compiles = watch.stop();
  expect(results.map(({ success, errors }) => success || errors)).toEqual(sources.map(() => true));
  expect(compiles).toHaveLength(sources.length);
  return compiles.map((compiled, at) => ({ ...compiled, result: results[at]! }));
}

function analysisOf({ objects, program, result }: Awaited<ReturnType<typeof observed>>[number]) {
  const { types, isVector, facts } = objects!;
  const answers = answersOf(types, isVector);
  return {
    answers,
    rows: censusOf(objects!, program, answers),
    reported: requiredPreparedPerformanceReport(result)!.types,
    run: (changed: Answers = answers) => checkAnswers(types, changed, { drive: DRIVE }),
    facts: (changed: Answers = answers) => todaysFacts(types, facts, changed),
  };
}

const analysed = async (source: string) => analysisOf((await observed([source]))[0]!);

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
    "names one form wherever the finished code proves one, counts as the compiler's report does, and holds on a run",
    async () => {
      const { rows, reported, run, facts } = await analysed(CONSTRUCTORS);
      const proven = rows.filter(({ code }) => code === "proven");
      expect(proven.length).toBeGreaterThan(20);
      // What comes in through a typed export is the one value that only the finished code knows.
      expect(proven.filter(({ answer }) => answer !== "direct").map(({ why }) => why)).toEqual([
        "value from outside the file",
      ]);
      expect(reportSaid(rows, reported)).toEqual({ lines: [expect.stringContaining(`${proven.length} proven`)] });
      const checked = run();
      expect(runSaid(checked).failure).toBeUndefined();
      expect(checked).toMatchObject({ reached: checked.probes, wrong: [], errors: [], stopped: false });
      expect(checked.probes).toBeGreaterThan(40);
      expect(checked.checked).toBeGreaterThan(40);
      const compared = facts();
      expect(factsSaid(compared).failure).toBeUndefined();
      expect(compared.different).toEqual([]);
      expect(compared.stated).toBeGreaterThan(10);
    },
    SLOW,
  );

  it(
    "reports each answer that is changed by hand, in the run and against today's facts",
    async () => {
      const { answers, run, facts } = await analysed(CONSTRUCTORS);
      const changed: Record<string, Partial<Answers>> = {
        type: { typeOf: () => ({ kind: "string", nullable: "never" }) },
        access: { accessOf: () => ({ found: [{ in: "element", at: "String" }], unknown: [], mayBeNullish: false }) },
        targets: { targetsOf: () => ({ functions: [], hasUnnamed: false, mayThrow: false }) },
        test: { instanceTest: () => ({ passing: [], areAllStructs: true, others: "fail" }) },
      };
      for (const [name, change] of Object.entries(changed)) {
        const checked = run({ ...answers, ...change });
        expect(checked.wrong, name).not.toEqual([]);
        expect(checked.errors, name).toEqual([]);
        expect(runSaid(checked).failure, name).toContain("claims broken");
      }
      // Today's facts say where a property is and what a call runs: they notice those two.
      for (const name of ["access", "targets"]) {
        const compared = facts({ ...answers, ...changed[name] });
        expect(compared.different, name).not.toEqual([]);
        expect(factsSaid(compared).failure, name).toContain("differ from today's facts");
      }
    },
    SLOW,
  );

  it(
    "fails a run that is stopped, throws or makes the check throw, and a count that is not the report's",
    async () => {
      const { rows, reported, run } = await analysed(CONSTRUCTORS);
      const checked = run();
      expect(runSaid({ ...checked, stopped: true }).failure).toBe("the run was stopped at its time limit");
      expect(runSaid({ ...checked, thrown: "Error: no" }).failure).toBe("Error: no");
      expect(runSaid({ ...checked, errors: ["program.ts:1:0:3: the check threw"] }).failure).toBe(
        "the check threw at 1 places",
      );
      const { proven, guessed } = reported;
      const other = reportSaid(rows, { ...reported, proven: proven - 1, guessed: guessed + 1 });
      expect(other.failure).toBe(
        `the census and the compiler's report count differently: proven ${proven} against ${proven - 1}, guessed ${guessed} against ${guessed + 1}`,
      );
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
      const [declared, expressed, wrapped] = (await observed(Object.values(SPELLINGS))).map(analysisOf);
      const answers = said(declared!.rows);
      expect(answers).toContain("this.side = side: direct field");
      expect(answers).toContain("shapes[i].area(): direct target");
      for (const other of [expressed!, wrapped!]) {
        const { pairs, unpaired, different } = sameAnswers(declared!.rows, other.rows);
        expect({ unpaired, different }).toEqual({ unpaired: 0, different: [] });
        expect(pairs).toBe(answers.length);
      }
      for (const each of [declared, expressed, wrapped]) {
        expect(each!.run().wrong).toEqual([]);
        expect(each!.facts().different).toEqual([]);
      }
    },
    SLOW,
  );

  it("pairs the places of two spellings by their text, and lists those with another answer", () => {
    const row = (place: string, text: string, answer: CensusRow["answer"], code: CensusRow["code"]): CensusRow => ({
      place,
      text,
      code,
      answer,
      asks: "access",
      why: answer === "direct" ? "field" : "no layout",
      facts: "none",
    });
    const first = [
      row("a:1", "p.x", "direct", "proven"),
      row("a:2", "p.x", "direct", "proven"),
      row("a:3", "q()", "direct", "proven"),
      row("a:4", "s.z", "direct", "removed"),
    ];
    const second = [
      row("b:5", "p.x", "direct", "dynamic"),
      row("b:6", "p.x", "closed", "proven"),
      row("b:7", "r.y", "direct", "proven"),
      row("b:8", "s.z", "direct", "proven"),
    ];
    // The code proves `p.x` at a:1 and not at b:5. It has no `s.z` at a:4, so that pair says nothing of the code.
    expect(sameAnswers(first, second)).toEqual({
      pairs: 3,
      unpaired: 1,
      different: ["a:2 p.x: direct field, and at b:6: closed no layout"],
      codeDiffers: 1,
    });
    // A text that the two do not have equally often has no pair.
    expect(sameAnswers(first, second.slice(1))).toMatchObject({ pairs: 1, unpaired: 3 });
  });

  it(
    "gives each compile the analysis of its own program",
    async () => {
      const [first, second, third] = await observed([
        CONSTRUCTORS,
        "export function run(reps: number): number { return reps + 1; }",
        SPELLINGS.declared,
      ]);
      const filesOf = (compiled: typeof first) => [...compiled!.objects!.types.sources].map(({ fileName }) => fileName);
      expect(filesOf(first)).toContain(OPTIONS.fileName);
      // No object of the second program can have a layout: it is told that it has no facts, not those of the first.
      expect(second!.objects).toBeUndefined();
      expect(third!.objects).not.toBe(first!.objects);
      expect(third!.objects!.facts).not.toBe(first!.objects!.facts);
    },
    SLOW,
  );
});

describe("#10777 the command of the census", () => {
  const COMMAND = resolve(import.meta.dirname, "../scripts/value-census.mts");
  const folder = mkdtempSync(join(tmpdir(), "value-census-test-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const fileWith = (name: string, text: string): string => {
    const file = join(folder, name);
    writeFileSync(file, text);
    return file;
  };
  const census = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", COMMAND, ...args], { encoding: "utf8" });
  const good = fileWith(
    "good.js",
    `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
var points = [new Point(1, 2), new Point(3, 4)];
var total = 0;
for (var i = 0; i < points.length; i++) total += points[i].norm();
console.log(total);
`,
  );
  const COUNTED = `${good}\n  the census and the compiler's report both count`;

  it("ends with status 2 for arguments that it does not know", () => {
    const misuses = [
      ["--nope", good],
      [good, "--json"],
      [good, "--most", "3"],
      [good, "--run", "--most", "none"],
      [good, "--spellings"],
      [],
    ];
    for (const args of misuses) {
      const { status, stderr } = census(...args);
      expect({ args, status }).toEqual({ args, status: 2 });
      expect(stderr).toContain("usage:");
    }
  });

  it(
    "ends with status 0 for a program whose checks hold, and writes what it found",
    () => {
      const json = join(folder, "census.json");
      const { status, stdout } = census(good, "--run", "--json", json);
      expect(status).toBe(0);
      expect(stdout).toMatch(/^program +places +code/);
      expect(stdout).toContain(COUNTED);
      expect(stdout).toMatch(/run: (\d+) of \1 values with a claim were reached/);
      const written = JSON.parse(readFileSync(json, "utf8"));
      expect(Object.keys(written)).toEqual([good]);
      expect(written[good].observed.census.rows.length).toBeGreaterThan(10);
      expect(written[good].reported.proven).toBeGreaterThan(5);
    },
    SLOW,
  );

  it(
    "ends with status 1 for a program that does not compile, and still counts the others",
    () => {
      const broken = fileWith("broken.js", "function (");
      const { status, stdout, stderr } = census(broken, good);
      expect(stderr).toContain(`${broken}: Error: the compile failed`);
      expect(status).toBe(1);
      expect(stdout).toContain(COUNTED);
    },
    SLOW,
  );
});
