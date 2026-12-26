// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) A type check as data for other programs and as lines of text: `js2wasm types`.
import { withoutRoot } from "../checker/multi-file-paths.js";
import type { PerformanceReport } from "../ir/text/performance-report.js";
import type { CheckedConstructor, CheckedPlace, FilePlace, ProgramCheck, Range, TypeState } from "./check-types.js";
import { Lines } from "./lines.js";
import { guessRestsOn, isDeclared, unknownCauses } from "./unknown-causes.js";
import { type CostlyNames, costlyNames } from "./unused-types.js";

type Counts = Readonly<Record<TypeState, number>>;

/** Lines and columns count from 1. */
interface Place {
  readonly line: number;
  readonly column: number;
  readonly text: string;
}

/** `file` is there where it is another one than that of the report. */
interface Origin extends Place {
  readonly file?: string;
}

export interface TypeReport {
  readonly schemaVersion: 1;
  readonly file: string;
  readonly syntaxErrors: readonly (Place & { readonly message: string })[];
  /** Names and results of functions; expressions. */
  readonly counts: { readonly names: Counts; readonly expressions: Counts };
  readonly guessRestsOn: string;
  /** What makes types unknown, the one that most expressions depend on first; `from` is no place for a built-in. */
  readonly causes: readonly {
    readonly reason: string;
    readonly from?: Origin;
    readonly names: number;
    readonly expressions: number;
  }[];
  /** The names and results without exactly one known type, in the order of the text. */
  readonly names: readonly (Place & {
    readonly kind: CheckedPlace["kind"];
    readonly state: TypeState;
    readonly type: string;
    readonly reason?: string;
    readonly from?: Origin;
  })[];
  /** The constructors whose objects cannot have fixed fields. */
  readonly looseConstructors: readonly (Place & {
    readonly name: string;
    readonly reason: string;
  })[];
  /** With a performance report whose times were measured. */
  readonly costly?: CostlyNames;
}

const MAX_TEXT = 60;

/** Of the file `name` of the program. `pathOf` gives the path to show for a file. */
export function typeReport(
  name: string,
  program: ProgramCheck,
  pathOf: (name: string) => string,
  performance?: PerformanceReport,
): TypeReport {
  const check = program.get(name)!;
  const lines = new Lines(check.text);
  const place = (range: Range): Place => placeIn(lines, range);
  const from = (origin?: FilePlace): Origin | undefined => {
    if (!origin) return undefined;
    if (origin.file === name) return place(origin);
    return {
      file: pathOf(origin.file),
      ...placeIn(new Lines(program.get(origin.file)!.text), origin),
    };
  };
  const names = check.places.filter(isDeclared);
  const isLoose = (each: CheckedConstructor): each is Required<CheckedConstructor> => each.refused !== undefined;
  return {
    schemaVersion: 1,
    file: pathOf(name),
    syntaxErrors: check.syntaxProblems.map((problem) => ({
      ...place(problem),
      message: problem.message,
    })),
    counts: {
      names: countStates(names),
      expressions: countStates(check.places.filter((each) => !isDeclared(each))),
    },
    guessRestsOn: guessRestsOn(check),
    causes: unknownCauses(check).map((cause) => ({
      ...cause,
      from: from(cause.from),
    })),
    names: names
      .filter(({ state }) => state !== "one")
      .map(({ kind, name, state, type, unknown, ...range }) => ({
        ...place(range),
        text: excerpt(name ?? "function"),
        kind,
        state,
        type,
        reason: unknown?.reason,
        from: from(unknown?.from),
      })),
    looseConstructors: check.constructors.filter(isLoose).map(({ name, refused, ...range }) => ({
      ...place(range),
      name,
      reason: refused,
    })),
    costly: performance && costlyNames(program.size > 1 ? ofFile(name, performance) : performance, check, lines),
  };
}

const ofFile = (name: string, report: PerformanceReport): PerformanceReport => ({
  ...report,
  functions: report.functions.filter(({ file }) => withoutRoot(file) === withoutRoot(name)),
});

function placeIn(lines: Lines, { start, end }: Range): Place {
  const { line, character } = lines.positionAt(start);
  return {
    line: line + 1,
    column: character + 1,
    text: excerpt(lines.text.slice(start, end)),
  };
}

const excerpt = (text: string): string => {
  const line = text.replace(/\s+/g, " ");
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line;
};

function countStates(places: readonly CheckedPlace[]): Counts {
  const counts = { one: 0, several: 0, guessed: 0, unknown: 0, unused: 0 };
  for (const { state } of places) counts[state]++;
  return counts;
}

const guesses = ({ names, expressions }: TypeReport["counts"]): number => names.guessed + expressions.guessed;

const LISTED = 20;
/** Of the time of the program. */
const SMALLEST_SHOWN = 0.001;

/** One `file:line:column: message` for each finding, which editors and agents can follow. */
export function formatTypeReport(report: TypeReport): string {
  const { file, counts, syntaxErrors } = report;
  const at = ({ line, column, file: other = file }: Origin): string => `${other}:${line}:${column}`;
  if (syntaxErrors.length > 0) return syntaxErrors.map((error) => `${at(error)}: error: ${error.message}\n`).join("");
  const origin = ({ line, column, from }: TypeReport["names"][number]): string =>
    from && (from.file || from.line !== line || from.column !== column)
      ? `, from ${from.file ? `${from.file}:` : ""}${from.line}:${from.column} \`${from.text}\``
      : "";
  const sections = [
    names(report, at, origin),
    listed(
      "Where unknown types come from",
      report.causes.map(
        ({ reason, from, names, expressions }) =>
          `${from ? at(from) : file}: ${reason}${from ? ` \`${from.text}\`` : ""}: ` +
          `${expressions} expressions and ${names} names depend on it`,
      ),
    ),
    listed(
      "Objects without fixed fields",
      report.looseConstructors.map((made) => `${at(made)}: ${made.name}: ${made.reason}`),
    ),
    ...(report.costly ? costs(report.costly) : []),
    guesses(counts) > 0 ? [`A guess ${report.guessRestsOn}`] : [],
    ["Types known", `  names and results: ${share(counts.names)}`, `  expressions: ${share(counts.expressions)}`],
  ];
  return `${sections
    .filter((section) => section.length > 0)
    .map((section) => section.join("\n"))
    .join("\n\n")}\n`;
}

function names(
  report: TypeReport,
  at: (place: Origin) => string,
  origin: (name: TypeReport["names"][number]) => string,
): string[] {
  const found = report.names
    .filter(({ state }) => state !== "unused")
    .map((each) => {
      const what = `${at(each)}: ${each.kind} \`${each.text}\``;
      const type = each.state === "unknown" ? "unknown" : each.type;
      if (each.state === "several") return `${what}: ${type}`;
      return `${what}: ${type} (${each.state === "guessed" ? "a guess: " : ""}${each.reason}${origin(each)})`;
    });
  return found.length > 0 ? ["Names without one known type", ...found.map((line) => `  ${line}`)] : [];
}

function listed(title: string, rows: readonly string[]): string[] {
  if (rows.length === 0) return [];
  const more = rows.length > LISTED ? [`  and ${rows.length - LISTED} more`] : [];
  return [title, ...rows.slice(0, LISTED).map((row) => `  ${row}`), ...more];
}

function costs({ names, others }: CostlyNames): string[][] {
  const known = ([first]: CostlyNames["names"][number]["types"]): string => {
    if (!first) return "no type found";
    if (first.state === "guessed") return `a guess is ${first.type}`;
    return first.state === "unknown" ? "unknown" : `the source shows ${first.type}`;
  };
  const isShown = ({ time }: { readonly time: number }): boolean => time >= SMALLEST_SHOWN;
  return [
    listed(
      "Measured time at places that do not use a type (estimated within each function)",
      names
        .filter(isShown)
        .map(
          ({ what, time, types, lines }) => `${percent(time)}  ${what}: ${known(types)} (lines ${lines.join(", ")})`,
        ),
    ),
    listed(
      "Measured time at other slow places",
      others.filter(isShown).map(({ work, time }) => `${percent(time)}  ${work}`),
    ),
  ];
}

const percent = (part: number): string => `${(part * 100).toFixed(1)} %`.padStart(6);

/** Code that never runs says nothing. */
function share({ one, several, guessed, unknown, unused }: Counts): string {
  const all = one + several + guessed + unknown;
  const of = (count: number): string => `${all === 0 ? 0 : Math.round((count / all) * 100)} %`;
  return `${of(one)} one type, ${of(several)} one of several, ${of(guessed)} guessed, ${of(unknown)} unknown (${all}), ${unused} never reached`;
}
