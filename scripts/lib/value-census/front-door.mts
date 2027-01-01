// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) One program through its own front door, in a process of its own with the hook loaded (`hook.mts`): the
// command line of the compiler for a file, the harness of the benchmarks for a program of the speed guard or of Octane
// (`benchmark-door.mts`). Both write the compiler's own report of the compile, which the census is held against: what
// such a compile left is read here too.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { benchmarkNamed } from "../../../benchmarks/speed-guard/programs.mjs";
import type { PerformanceReport } from "../../../src/ir/text/performance-report.ts";
import { ASKED, type Asked, type Observed } from "./asked.mts";
import type { RunOptions } from "./run-check.mts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const HOOK = join(HERE, "hook.mts");
const BENCHMARK_DOOR = join(HERE, "benchmark-door.mts");
const COMMAND_LINE = join(HERE, "../../../src/cli.ts");
/** What a compile of the largest programs needs. */
const MEMORY = "--max-old-space-size=8192";
/** What runs a benchmark of the harness once it is loaded. A bundle runs when it is loaded. */
const HARNESS_DRIVE = "octane_run(1);octane_teardown();";
/** How the command line ends the name of the report that it writes beside a module. */
const REPORT = ".performance.json";

/** The front door of a program; undefined where it is neither a file nor a benchmark by its name. */
export const doorOf = (program: string): "command line" | "harness" | undefined =>
  existsSync(program) ? "command line" : benchmarkNamed(program) ? "harness" : undefined;

export interface DoorOptions {
  /** For a file: the flags of the command line. */
  readonly flags: readonly string[];
  /** With it, the program is also run in Node. */
  readonly run?: Omit<RunOptions, "drive">;
  readonly times: boolean;
}

export interface Compiled {
  readonly observed: Observed;
  /** How the compiler's own report counts the operations that need a type, by what the finished code knows of it. */
  readonly reported: PerformanceReport["types"];
}

/**
 * What a compile that ended well left: its census in the file `out`, and the compiler's own report in the folder
 * `written`. Throws where the census is missing or has failed, and where no report is left.
 */
export function leftBy(out: string, written: string): Compiled {
  if (!existsSync(out)) throw new Error("the compile ended without a census");
  const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
  const observed = read(out) as Observed;
  if (observed.failure) throw new Error(`the census failed: ${observed.failure}`);
  const report = readdirSync(written).find((name) => name.endsWith(REPORT));
  if (!report) throw new Error("the compile wrote no report of its own, which the census is held against");
  return { observed, reported: (read(join(written, report)) as PerformanceReport).types };
}

/** Throws where the front door fails, with the end of what it wrote, and where `leftBy` does. */
export function compileThrough(program: string, { flags, run, times }: DoorOptions): Compiled {
  const scratch = mkdtempSync(join(tmpdir(), "value-census-"));
  try {
    const out = join(scratch, "census.json");
    // The folder that the command line writes the module and its report to; the harness writes only a report.
    const written = join(scratch, "written");
    mkdirSync(written);
    const isFile = doorOf(program) === "command line";
    const command = isFile
      ? [COMMAND_LINE, resolve(program), ...flags, "-o", written]
      : [BENCHMARK_DOOR, program, join(written, `program${REPORT}`)];
    const asked: Asked = { out, run: run && { ...run, drive: isFile ? "" : HARNESS_DRIVE }, times };
    const { status, signal, stderr } = spawnSync(
      process.execPath,
      [MEMORY, "--import", "tsx", "--import", HOOK, ...command],
      {
        env: { ...process.env, [ASKED]: JSON.stringify(asked) },
        encoding: "utf8",
        maxBuffer: 1 << 28,
      },
    );
    const ended = signal ? `was killed (${signal})` : `failed (status ${status})`;
    if (status !== 0) throw new Error(`the compile ${ended}\n${stderr.slice(-2000)}`);
    return leftBy(out, written);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
