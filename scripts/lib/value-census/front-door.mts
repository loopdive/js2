// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) One program through its own front door, in a process of its own with the hook loaded (`hook.mts`): the
// command line of the compiler for a file, the harness of the benchmarks for a program of the speed guard or of Octane
// (`benchmark-door.mts`). Both write the compiler's own report of the compile, which the census is held against.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

export interface DoorOptions {
  /** For a file: the flags of the command line. */
  readonly flags: readonly string[];
  /** With it, the program is also run in Node. */
  readonly run?: Pick<RunOptions, "most">;
  readonly times: boolean;
}

export interface Compiled {
  readonly observed: Observed;
  /** How the compiler's own report counts the operations that need a type, by what the finished code knows of it. */
  readonly reported: PerformanceReport["types"];
}

/** Throws where the front door fails, with the end of what it wrote, and where it leaves no report. */
export function compileThrough(program: string, { flags, run, times }: DoorOptions): Compiled {
  const scratch = mkdtempSync(join(tmpdir(), "value-census-"));
  try {
    const out = join(scratch, "census.json");
    // The folder that the command line writes the module and its report to; the harness writes only a report.
    const written = join(scratch, "written");
    mkdirSync(written);
    const isFile = existsSync(program);
    const command = isFile
      ? [COMMAND_LINE, resolve(program), ...flags, "-o", written]
      : [BENCHMARK_DOOR, program, join(written, `program${REPORT}`)];
    const asked: Asked = { out, run: run && { ...run, drive: isFile ? "" : HARNESS_DRIVE }, times };
    const { status, stderr } = spawnSync(process.execPath, [MEMORY, "--import", "tsx", "--import", HOOK, ...command], {
      env: { ...process.env, [ASKED]: JSON.stringify(asked) },
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    if (status !== 0 || !existsSync(out)) throw new Error(`the compile failed\n${stderr.slice(-2000)}`);
    const report = readdirSync(written).find((name) => name.endsWith(REPORT));
    if (!report) throw new Error("the compile wrote no report of its own, which the census is held against");
    const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
    return { observed: read(out) as Observed, reported: (read(join(written, report)) as PerformanceReport).types };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
