// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9476: every compile reports what the compiler could not prove, by function, and takes the time of a real run.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PACKAGES } from "../scripts/package-modules/packages.mjs";
import { compile } from "../src/index.js";
import { withMeasuredTime } from "../src/ir/text/measured-time.js";
import type { PerformanceReport } from "../src/ir/text/performance-report.js";
import { functionsOf } from "./helpers/slow-spots.js";

// The path of every user, not the one that this repository's tests set (#9177).
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterAll(() => void vi.unstubAllEnvs());

const ROOT = resolve(import.meta.dirname, "..");
const PROGRAM = `interface Point {
  x: any;
}

export function read(p: any): any {
  return p.x;
}
export function add(a: number, b: number): number {
  return a + b;
}
`;

describe("#9476 the report of a compile", () => {
  it("names the function, the TypeScript line, the work and what is not proven", async () => {
    const { performanceReport: report } = await compile(PROGRAM, { fileName: "app.ts" });
    const read = report!.functions.find(({ name }) => name === "read")!;
    expect(read).toMatchObject({ line: 5, wasmFunctions: [{ name: expect.stringContaining("read") }] });
    expect(read.file).toMatch(/app\.ts$/);
    expect(read.places).toContainEqual(
      expect.objectContaining({
        line: 6,
        work: "looks up a property by name",
        reason: "the type of the parameter `p` is not proven",
      }),
    );
    expect(report!.unproven.map(({ name }) => name)).toContain("the parameter `p` in read");
    expect(report!.functions.find(({ name }) => name === "add")).toMatchObject({ placeCount: 0 });
  });

  it("leaves the module as it is, and can be turned off", async () => {
    const [withReport, without] = [
      await compile(PROGRAM, { fileName: "app.ts" }),
      await compile(PROGRAM, { fileName: "app.ts", performanceReport: false }),
    ];
    expect(without.performanceReport).toBeUndefined();
    expect(Buffer.from(withReport.binary).equals(Buffer.from(without.binary))).toBe(true);
  });

  it("calls methods, constructors and functions without a name as their source does", () => {
    const names = functionsOf(
      "a.js",
      `class My_List { constructor(v) { this.v = v; } get_it(o) { return o.x; } #p(o) { return o.y; }
  q(o) { return this.#p(o); } get val() { return this.v; } ["a-b"](o) { return o.z; } }
var o = {}; o.run = function (q) { return q.y; };
var Shape = class { area(o) { return o.x; } };
var list = new My_List(1);
console.log(list.get_it({ x: 1 }), list.q({}), list.val, list["a-b"]({}), o.run({ y: 2 }), new Shape().area({}));`,
    ).map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "new My_List",
        "My_List.get_it",
        "My_List.#p",
        "My_List.val",
        "My_List[…]",
        "o.run",
        "Shape.area",
      ]),
    );
  });

  it("takes a function of the source for no helper of the compiler, whatever its name", () => {
    const functions = functionsOf(
      "a.js",
      `function valueOf(a) { return a.x; }
function __numeric_x(n) { return n < 2 ? 1 : __numeric_x(n - 1); }
function f(o) { return valueOf(o) + __numeric_x(3); }
console.log(f({ x: 1 }), f({ x: "a" }));`,
    );
    const work = functions.flatMap(({ spots }) => spots.map((spot) => spot.work));
    expect(work).toContain("looks up a property by name");
    expect(work).not.toContain("calculates with values of unknown type");
  });

  it("counts lines as TypeScript does", () => {
    const [read] = functionsOf(
      "a.js",
      `var s = "a\u2028b";\nfunction read(p) { return p.x; }\nconsole.log(read({ x: 1 }), read(s));`,
    ).filter(({ name }) => name === "read");
    expect(read!.line).toBe(3);
    expect(read!.spots.every(({ line }) => line === 3)).toBe(true);
  });
});

describe("#9476 measured time", () => {
  it("finds the functions of a real run by their code, not by a name that others share", async () => {
    const { binary, performanceReport: report } = await compile(
      `const makers = [
  class { run(n: number): number { let s = 0; for (let i = 0; i < n; i++) s = (s * 31 + i) % 1000003; return s; } },
  class { run(n: number): number { return n; } },
];
export function main(n: number): number {
  return new makers[0]!().run(n) + new makers[1]!().run(n);
}`,
      { fileName: "app.ts" },
    );
    const { instance } = await WebAssembly.instantiate(binary, {});
    const exported = instance.exports.main as (n: number) => number;
    // A function of the host with the name of one of the program.
    function main(): number {
      let sum = exported(3e7);
      for (let i = 0; i < 1e8; i++) sum = (sum + i) % 7;
      return sum;
    }
    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    main();
    const { profile } = await session.post("Profiler.stop");
    session.disconnect();
    const { functions } = withMeasuredTime(report!, profile)!;
    expect(functions[0]).toMatchObject({ line: 2 });
    expect(functions[0]!.time).toBeGreaterThan(0.9);
    const otherBuild = {
      ...report!,
      functions: report!.functions.map((fn) => ({
        ...fn,
        wasmFunctions: fn.wasmFunctions.map(({ name, offset }) => ({ name, offset: offset + 1 })),
      })),
    };
    expect(withMeasuredTime(otherBuild, profile)).toBeUndefined();
  });
});

describe("#9476 the command", () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "performance-report-"));
    writeFileSync(join(folder, "app.ts"), PROGRAM);
  });
  afterAll(() => rmSync(folder, { recursive: true }));
  const command = (...args: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) => {
      const all = ["--import", "tsx", join(ROOT, "src/cli.ts"), join(folder, "app.ts"), ...args];
      const child = execFile(process.execPath, all, { cwd: ROOT }, (_, stdout, stderr) =>
        done({ status: child.exitCode!, stdout, stderr }),
      );
    });
  it("writes the report beside the module, unless told not to", async () => {
    const [silent, usual] = ["silent", "usual"].map((name) => join(folder, name)) as [string, string];
    const [off, on] = await Promise.all([command("-o", silent, "--no-performance-report"), command("-o", usual)]);
    expect([off.status, on.status]).toEqual([0, 0]);
    expect(existsSync(join(silent, "app.performance.json"))).toBe(false);
    expect(on.stdout).toMatch(
      /app\.performance\.json {2}\(types: \d+ % proven, \d+ % guessed, \d+ % dynamic; 1 of \d+ functions decide at run time/,
    );
    expect(JSON.parse(readFileSync(join(usual, "app.performance.json"), "utf8")).functions[0].name).toBe("read");
  }, 60_000);

  it("explains it as text, and refuses a profile of another program", async () => {
    const other = join(folder, "other.cpuprofile");
    writeFileSync(
      other,
      JSON.stringify({ nodes: [{ id: 1, callFrame: { functionName: "(root)", url: "", columnNumber: -1 } }] }),
    );
    const [text, refused] = await Promise.all([command("--explain"), command("--explain", "--cpu-profile", other)]);
    expect(text.stdout).toContain(
      "line 6: looks up a property by name, because the type of the parameter `p` is not proven",
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("has no time of this program");
  }, 60_000);
});

describe("#9476 the packages of the website", () => {
  it.each(PACKAGES.map(({ name }) => name))("%s has a report with measured times", (name) => {
    const path = join(ROOT, "website/public/packages", `${name}.performance.json`);
    const { functions, unproven }: PerformanceReport = JSON.parse(readFileSync(path, "utf8"));
    expect(functions[0]!.time).toBeGreaterThan(0);
    expect(functions[0]!.file).toMatch(/^node_modules\//);
    expect(unproven.length).toBeGreaterThan(0);
  });
});
