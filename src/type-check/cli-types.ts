// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) `js2wasm types <files>`: the types that the compiler can tell, without a compile.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { PerformanceReport } from "../ir/text/performance-report.js";
import { checkTypes } from "./check-types.js";
import { loadProgram } from "./program-files.js";
import { formatTypeReport, type TypeReport, typeReport } from "./type-report.js";

const USAGE = `Usage: js2wasm types <file.js> ... [options]

Show where the compiler can tell the types of a file and where it cannot, without compiling it.
Each file counts as a program with the ES modules it imports, and all of them are shown.

Options:
  --json              Print the report as JSON, an array with one entry per file of the programs
  --performance <f>   Rank names by the time that a real run lost at them: a <name>.performance.json
                      of this program that was written with --cpu-profile. Takes one file
  -h, --help          Print this help
`;

interface Outcome {
  readonly output: string;
  /** 1 for a file with a syntax error, 2 for a wrong command. */
  readonly exitCode: 0 | 1 | 2;
}

export function typesCommand(args: readonly string[]): Outcome {
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        performance: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) return { output: USAGE, exitCode: 0 };
    if (positionals.length === 0) throw new Error("no file given; see js2wasm types --help");
    if (values.performance && positionals.length > 1) throw new Error("--performance takes one file");
    const performance = values.performance ? readPerformance(values.performance) : undefined;
    const reports = reportsOf(positionals, performance);
    return {
      output: values.json ? `${JSON.stringify(reports, null, 2)}\n` : reports.map(formatTypeReport).join("\n"),
      exitCode: reports.some(({ syntaxErrors }) => syntaxErrors.length > 0) ? 1 : 0,
    };
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`);
    return { output: "", exitCode: 2 };
  }
}

/** Each file once: one that another of `entries` imports is shown as that program uses it. */
function reportsOf(entries: readonly string[], performance?: PerformanceReport): TypeReport[] {
  const programs = entries.map((entry) => {
    const { program, paths } = loadProgram(resolve(entry), (path) => readFileSync(path, "utf8"));
    const pathOf = (name: string): string => (name === program.entry ? entry : relative("", paths.get(name)!));
    const check = checkTypes(program)!;
    return [...check.keys()].map((name) => ({
      path: paths.get(name)!,
      isEntry: name === program.entry,
      report: () => typeReport(name, check, pathOf, performance),
    }));
  });
  const files = programs.flat();
  const imported = new Set(files.filter(({ isEntry }) => !isEntry).map(({ path }) => path));
  const shown = new Map(
    files.filter(({ path, isEntry }) => !isEntry || !imported.has(path)).map((file) => [file.path, file]),
  );
  return [...shown.values()].map(({ report }) => report());
}

function readPerformance(file: string): PerformanceReport {
  const report = JSON.parse(readFileSync(file, "utf8")) as PerformanceReport;
  if (report.functions?.some(({ time }) => time)) return report;
  throw new Error(`${file} has no measured times; compile with --cpu-profile, see docs/cli.md`);
}
