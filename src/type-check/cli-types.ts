// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) `js2wasm types <files>`: the types that the compiler can tell, without a compile.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { PerformanceReport } from "../ir/text/performance-report.js";
import { checkTypes } from "./check-types.js";
import { FetchedTypes } from "./fetched-types.js";
import { type LoadedProgram, loadProgram, readText } from "./program-files.js";
import { formatTypeReport, type TypeReport, typeReport } from "./type-report.js";

const USAGE = `Usage: js2wasm types <file.js> ... [options]

Show where the compiler can tell the types of a file and where it cannot, without compiling it.
Each file counts as a program with the ES modules it imports, and all of them are shown.

Options:
  --no-fetch          Do not fetch TypeScript declarations (@types) from npm for packages that have none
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

export async function typesCommand(args: readonly string[]): Promise<Outcome> {
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        performance: { type: "string" },
        "no-fetch": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) return { output: USAGE, exitCode: 0 };
    if (positionals.length === 0) throw new Error("no file given; see js2wasm types --help");
    if (values.performance && positionals.length > 1) throw new Error("--performance takes one file");
    const performance = values.performance ? readPerformance(values.performance) : undefined;
    const programs = await Promise.all(positionals.map((entry) => load(entry, !values["no-fetch"])));
    const reports = reportsOf(programs, performance);
    return {
      output: values.json ? `${JSON.stringify(reports, null, 2)}\n` : reports.map(formatTypeReport).join("\n"),
      exitCode: reports.some(({ syntaxErrors }) => syntaxErrors.length > 0) ? 1 : 0,
    };
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`);
    return { output: "", exitCode: 2 };
  }
}

interface EntryProgram extends LoadedProgram {
  /** As the command names it. */
  readonly entry: string;
}

async function load(entry: string, fetches: boolean): Promise<EntryProgram> {
  const types = new FetchedTypes();
  const loaded = (): LoadedProgram => loadProgram(resolve(entry), readText, types.folderOf);
  const first = loaded();
  const hasMore = fetches && (await types.fetch(first.undeclared).catch(reportFailure));
  return { entry, ...(hasMore ? loaded() : first) };
}

/** The types are known without them, only not as many. */
function reportFailure(error: Error): boolean {
  console.error(`Warning: ${error.message}`);
  return false;
}

/** Each file once: one that another of the programs imports is shown as that program uses it. */
function reportsOf(entries: readonly EntryProgram[], performance?: PerformanceReport): TypeReport[] {
  const programs = entries.map(({ entry, program, paths }) => {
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
