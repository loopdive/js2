// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The command of the census (`scripts/value-census.mts`): the arguments that it takes, what it prints and
// writes for a program, and the status that it ends with. A program of the benchmarks is only named here: their texts
// are fetched, so the census of one is a measurement of the issue, and no test.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Profiler } from "node:inspector";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { doorOf, leftBy } from "../scripts/lib/value-census/front-door.mts";
import { Misuse, optionsOf } from "../scripts/lib/value-census/options.mts";
import { timesOf } from "../scripts/lib/value-census/time-command.mts";
import { timesLine } from "../scripts/lib/value-census/times.mts";
import { SLOW } from "./helpers/value-census.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const COMMAND = resolve(import.meta.dirname, "../scripts/value-census.mts");
const folder = mkdtempSync(join(tmpdir(), "value-census-test-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function fileWith(name: string, text: string): string {
  const file = join(folder, name);
  writeFileSync(file, text);
  return file;
}

const POINTS = `
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.norm = function () { return this.x * this.x + this.y * this.y; };
var points = [new Point(1, 2), new Point(3, 4)];
var total = 0;
for (var i = 0; i < points.length; i++) total += points[i].norm();
console.log(total);
`;
const good = fileWith("good.js", POINTS);
const COUNTED = `${good}\n  the census and the compiler's report both count`;

describe("#10777 the arguments of the census", () => {
  it("are files and programs of the benchmarks, with the flags that the website compiles with unless others are given", () => {
    expect(optionsOf([good])).toEqual({
      programs: [good],
      door: { flags: ["--target", "wasi", "-O", "--ir", "--skip-semantic-diagnostics"], run: undefined, times: false },
      why: false,
      spellings: false,
      json: undefined,
    });
    const all = [good, "richards", "--run", "--most", "5", "--seconds", "9", "--times", "--why", "--spellings"];
    expect(optionsOf([...all, "--json", "out.json"])).toEqual({
      programs: [good, "richards"],
      door: { flags: expect.any(Array), run: { most: 5, seconds: 9 }, times: true },
      why: true,
      spellings: true,
      json: "out.json",
    });
    expect(optionsOf([good, "--run"])!.door.run).toEqual({ most: undefined, seconds: undefined });
    // What stands after `--flags` is for the compiler, also where the census has a flag of that name.
    expect(optionsOf([good, "--flags", "--target", "wasi", "--why"])).toMatchObject({
      door: { flags: ["--target", "wasi", "--why"] },
      why: false,
    });
    expect([optionsOf(["--help"]), optionsOf([good, "-h", "--nope"])]).toEqual([undefined, undefined]);
    expect(["richards", "acorn-wasmgc", good, "nope"].map(doorOf)).toEqual([
      "harness",
      "harness",
      "command line",
      undefined,
    ]);
  });

  const MISUSES: readonly (readonly [string, readonly string[]])[] = [
    ["--nope: not known, or without its value", ["--nope", good]],
    ["--json: not known, or without its value", [good, "--json"]],
    ["--json: not known, or without its value", [good, "--json", "--run"]],
    ["--most is for --run", [good, "--most", "3"]],
    ["--most takes a whole number above 0", [good, "--run", "--most", "none"]],
    ["--seconds takes a whole number above 0", [good, "--run", "--seconds", "0"]],
    ["--seconds takes a whole number above 0", [good, "--run", "--seconds", "1.5"]],
    ["too few programs", [good, "--spellings"]],
    ["too few programs", ["--why"]],
    ["a program is named twice", [good, good]],
    ["nope.js: neither a file nor a program of the benchmarks", [good, "nope.js"]],
    [
      "--flags is for files: a program of the benchmarks is compiled as its harness does",
      ["richards", "--flags", "-O"],
    ],
  ];
  it.each(MISUSES)("are refused with '%s'", (message, args) => {
    expect(() => optionsOf(args)).toThrow(new Misuse(message));
  });
});

describe("#10777 where a command spent its time", () => {
  const frame = (functionName: string, file: string): Profiler.ProfileNode["callFrame"] => ({
    functionName,
    scriptId: "0",
    url: file && new URL(`../src/${file}`, import.meta.url).href,
    lineNumber: 0,
    columnNumber: 0,
  });
  /** Seconds at each sample, by the function that runs at it. */
  const SAMPLED: readonly (readonly [id: number, seconds: number])[] = [
    [3, 8],
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 4],
    [5, 5],
    [6, 6],
    [7, 7],
  ];
  const profile: Profiler.Profile = {
    // A profile can list a function before the one that called it, and the first sample is of such a one.
    nodes: [
      { id: 3, callFrame: frame("step", "ir/analysis/object-flow/flow.ts") },
      { id: 2, callFrame: frame("sealedFacts", "ir/classes/sealed-facts.ts"), children: [3] },
      { id: 1, callFrame: frame("compile", "compiler.ts"), children: [2, 4] },
      { id: 4, callFrame: frame("expression", "ir/analysis/object-flow/known-types.ts") },
      { id: 5, callFrame: frame("(garbage collector)", "") },
      { id: 6, callFrame: frame("(idle)", "") },
      // The top of a module runs when the compiler is loaded.
      { id: 7, callFrame: frame("", "ir/classes/sealed-facts.ts") },
    ],
    startTime: 0,
    endTime: 0,
    samples: SAMPLED.map(([id]) => id),
    timeDeltas: SAMPLED.map(([, seconds]) => seconds * 1e6),
  };

  it("is counted for the compiler, the flow and the facts by the functions that called the one on top", () => {
    const times = timesOf(profile);
    expect(times).toEqual({
      all: 30_000,
      compiler: 18_000,
      collector: 5000,
      flow: 15_000,
      facts: 13_000,
      factsInFlow: 11_000,
    });
    expect(timesLine(times)).toBe(
      "times: the compiler ran 18.0 s of the command's 30.0 s (collector 5.0 s); of the compiler's time, " +
        "the flow 15.0 s (83 %), stating today's facts 13.0 s (72 %), 11.0 s of that in the flow",
    );
  });
});

describe("#10777 what a compile leaves for the census", () => {
  /** The folders of a compile with the census and the report that it wrote, where it wrote them. */
  const left = (census: string | undefined, report: object | undefined) => {
    const scratch = mkdtempSync(join(folder, "left-"));
    const [out, written] = [join(scratch, "census.json"), join(scratch, "written")];
    mkdirSync(written);
    if (census !== undefined) writeFileSync(out, census);
    if (report) writeFileSync(join(written, "program.performance.json"), JSON.stringify(report));
    return () => leftBy(out, written);
  };

  it("is read with the compiler's own report, and refused without a census, with one that failed, or without a report", () => {
    const types = { proven: 3, guessed: 1, dynamic: 2 };
    expect(left("{}", { types })()).toEqual({ observed: {}, reported: types });
    expect(left(undefined, { types })).toThrow("the compile ended without a census");
    expect(left('{"failure":"Error: at the end"}', { types })).toThrow("the census failed: Error: at the end");
    expect(left("{}", undefined)).toThrow("the compile wrote no report of its own, which the census is held against");
  });
});

describe("#10777 the command of the census", () => {
  /** A run of the command holds the worker for seconds, and the runs of this file together for more than a minute. */
  const census = async (...args: string[]) => {
    await yieldToRpc();
    return spawnSync(process.execPath, ["--import", "tsx", COMMAND, ...args], { encoding: "utf8" });
  };

  it("ends with status 2 for arguments that it does not take, and says what it takes when it is asked", async () => {
    const misused = await census(good, "--most", "3");
    expect([misused.status, misused.stdout]).toEqual([2, ""]);
    expect(misused.stderr).toContain("--most is for --run\nusage: pnpm run census:values -- <program>...");
    const asked = await census("--help");
    expect([asked.status, asked.stdout.startsWith("usage: pnpm run census:values")]).toEqual([0, true]);
  });

  it(
    "ends with status 0 for a program whose checks hold, and prints and writes what it found",
    async () => {
      const json = join(folder, "census.json");
      const { status, stdout } = await census(good, "--run", "--most", "1000", "--times", "--why", "--json", json);
      expect(status).toBe(0);
      expect(stdout).toMatch(/^program +places +code/);
      expect(stdout).toContain(COUNTED);
      expect(stdout).toMatch(
        /\n {2}today's facts state \d+ accesses, .* the answers differ at 0 and say more at \d+\n/,
      );
      expect(stdout).toMatch(
        /\n {2}run: at (\d+) of \1 places with a claim, a value could break it \((\d+) of \2 values/,
      );
      expect(stdout).toMatch(/\n {2}times: the compiler ran \d+\.\d s of the command's \d+\.\d s/);
      expect(stdout).toContain("\na form in the answers, not proven in the code\n");
      const written = JSON.parse(readFileSync(json, "utf8"));
      expect(Object.keys(written)).toEqual([good]);
      const { census: found, times } = written[good].observed;
      expect(found.rows.length).toBeGreaterThan(10);
      expect(found.run.checked).toBeGreaterThan(10);
      expect(times.compiler).toBeGreaterThan(0);
      expect(written[good].reported.proven).toBeGreaterThan(5);
    },
    SLOW,
  );

  it(
    "ends with status 1 for each program that fails, says why, and still counts the others",
    async () => {
      const broken = fileWith("broken.js", "function (");
      const throwing = fileWith("throwing.js", `${POINTS}throw new Error("at the end");`);
      const endless = fileWith("endless.js", `${POINTS}for (;;) total++;`);
      const plain = fileWith("plain.js", "var total = 1 + 2;\nconsole.log(total);");
      const { status, stdout, stderr } = await census(
        broken,
        throwing,
        endless,
        plain,
        good,
        "--run",
        "--seconds",
        "2",
      );
      expect(status).toBe(1);
      expect(stderr).toContain(`${broken}: Error: the compile failed (status 1)`);
      expect(stderr).toContain(`${throwing}: the program threw Error: at the end`);
      expect(stderr).toContain(`${endless}: the run was stopped at its time limit`);
      expect(stderr).toContain(`${plain}: the compile ran no analysis of its objects`);
      expect(stderr).not.toContain(`${good}: `);
      expect(stdout).toContain(COUNTED);
    },
    SLOW,
  );

  it(
    "holds the other programs against the first as its spellings, and fails for one with no place in common",
    async () => {
      const expressed = fileWith("expressed.js", POINTS.replace("function Point(", "var Point = function ("));
      const apart = fileWith("apart.js", "function Q(v) { this.v = v; }\nvar q = new Q(3);\nconsole.log(q.v);");
      const { status, stdout, stderr } = await census(good, expressed, apart, "--spellings");
      expect(stdout).toMatch(
        new RegExp(
          `\\n${expressed} against ${good}: \\d+ places paired by their text, ` +
            `\\d+ of ${good} and \\d+ of ${expressed} without a pair; 0 with another answer`,
        ),
      );
      expect(stdout).toContain(`\n${apart} against ${good}: 0 places paired by their text`);
      expect(stderr).toContain(`no place of ${apart} is paired with one of ${good}`);
      expect(stderr).not.toContain(`places of ${expressed} have another answer`);
      expect(status).toBe(1);
    },
    SLOW,
  );

  it(
    "hands what stands after --flags to the compiler",
    async () => {
      // The compiler refuses a target of the JavaScript host.
      const { status, stderr } = await census(good, "--flags", "--target", "gc");
      expect(stderr).toContain(`${good}: Error: the compile failed (status`);
      expect(stderr).toContain("js-host-mode");
      expect(status).toBe(1);
    },
    SLOW,
  );
});
