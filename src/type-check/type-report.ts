// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) A type check as data for other programs and as lines of text: `js2wasm types`.
import type { PerformanceReport } from "../ir/text/performance-report.js";
import type { CheckedConstructor, CheckedPlace, Range, TypeCheck, TypeState } from "./check-types.js";
import { Lines } from "./lines.js";
import { isDeclared, unknownCauses } from "./unknown-causes.js";
import { type CostlyNames, costlyNames } from "./unused-types.js";

type Counts = Readonly<Record<TypeState, number>>;

/** Lines and columns count from 1. */
interface Place {
  readonly line: number;
  readonly column: number;
  readonly text: string;
}

export interface TypeReport {
  readonly schemaVersion: 1;
  readonly file: string;
  readonly syntaxErrors: readonly (Place & { readonly message: string })[];
  /** Names and results of functions; expressions. */
  readonly counts: { readonly names: Counts; readonly expressions: Counts };
  /** What makes types unknown, the one that most expressions depend on first; `from` is no place for a built-in. */
  readonly causes: readonly {
    readonly reason: string;
    readonly from?: Place;
    readonly names: number;
    readonly expressions: number;
  }[];
  /** The names and results without exactly one known type, in the order of the text. */
  readonly names: readonly (Place & {
    readonly kind: CheckedPlace["kind"];
    readonly state: TypeState;
    readonly type: string;
    readonly reason?: string;
    readonly from?: Place;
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

export function typeReport(file: string, text: string, check: TypeCheck, performance?: PerformanceReport): TypeReport {
  const lines = new Lines(text);
  const place = ({ start, end }: Range): Place => {
    const { line, character } = lines.positionAt(start);
    return {
      line: line + 1,
      column: character + 1,
      text: excerpt(text.slice(start, end)),
    };
  };
  const from = (range?: Range): Place | undefined => range && place(range);
  const names = check.places.filter(isDeclared);
  const isLoose = (each: CheckedConstructor): each is Required<CheckedConstructor> => each.refused !== undefined;
  return {
    schemaVersion: 1,
    file,
    syntaxErrors: check.syntaxProblems.map((problem) => ({
      ...place(problem),
      message: problem.message,
    })),
    counts: {
      names: countStates(names),
      expressions: countStates(check.places.filter((each) => !isDeclared(each))),
    },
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
    costly: performance && costlyNames(performance, check, lines),
  };
}

const excerpt = (text: string): string => {
  const line = text.replace(/\s+/g, " ");
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line;
};

function countStates(places: readonly CheckedPlace[]): Counts {
  const counts = { one: 0, several: 0, unknown: 0, unused: 0 };
  for (const { state } of places) counts[state]++;
  return counts;
}

const LISTED = 20;
/** Of the time of the program. */
const SMALLEST_SHOWN = 0.001;

/** One `file:line:column: message` for each finding, which editors and agents can follow. */
export function formatTypeReport(report: TypeReport): string {
  const { file, counts, syntaxErrors } = report;
  const at = ({ line, column }: Place): string => `${file}:${line}:${column}`;
  if (syntaxErrors.length > 0) return syntaxErrors.map((error) => `${at(error)}: error: ${error.message}\n`).join("");
  const origin = ({ line, column, from }: TypeReport["names"][number]): string =>
    from && (from.line !== line || from.column !== column) ? `, from ${from.line}:${from.column} \`${from.text}\`` : "";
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
    ["Types known", `  names and results: ${share(counts.names)}`, `  expressions: ${share(counts.expressions)}`],
  ];
  return `${sections
    .filter((section) => section.length > 0)
    .map((section) => section.join("\n"))
    .join("\n\n")}\n`;
}

function names(
  report: TypeReport,
  at: (place: Place) => string,
  origin: (name: TypeReport["names"][number]) => string,
): string[] {
  const found = report.names
    .filter(({ state }) => state === "unknown" || state === "several")
    .map((each) => {
      const what = `${at(each)}: ${each.kind} \`${each.text}\``;
      return each.state === "several" ? `${what}: ${each.type}` : `${what}: unknown (${each.reason}${origin(each)})`;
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
function share({ one, several, unknown, unused }: Counts): string {
  const all = one + several + unknown;
  const of = (count: number): string => `${all === 0 ? 0 : Math.round((count / all) * 100)} %`;
  return `${of(one)} one type, ${of(several)} one of several, ${of(unknown)} unknown (${all}), ${unused} never reached`;
}
