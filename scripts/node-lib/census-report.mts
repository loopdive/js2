// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The figures of a census of Node's `lib/` as Markdown: the table of files, and the blockers by how much they hold up. */
import type { NodeLibrary } from "./lib-source.mts";
import { TOP_LEVEL, WHOLE } from "./variants.mts";

export interface Blocker {
  readonly unit: string;
  /** The compile refused the program; otherwise it emitted one whose function aborts. */
  readonly refused: boolean;
  readonly detail: string;
}

export interface CensusRow {
  readonly file: string;
  readonly lines: number;
  /** The top-level statements with functions of their own. */
  readonly units: number;
  readonly blockers: readonly Blocker[];
}

/** `detail` without the compiler's own names and with the program's replaced, so that one gap has one text. */
export function blockerKind(detail: string): string {
  return detail
    .replace(/^ir\/from-ast: /, "")
    .replace(/<module-init>\w*/g, "…")
    .replace(/"[^"]*"|`[^`]*`|'[^']*'/g, (name) => `${name[0]}x${name[0]}`)
    .replace(/(class|identifier|function|binding|export) [A-Za-z_$][\w$]*(?= )/g, "$1 x")
    .replace(/ in …$/, "")
    .slice(0, 160);
}

const code = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");

const row = (cells: readonly (string | number)[]): string => `| ${cells.join(" | ")} |`;

function status(row: CensusRow): string {
  const whole = row.blockers.filter(({ unit }) => unit === WHOLE);
  if (whole.length === 0) return "compiles";
  return whole.some(({ refused }) => refused) ? "refused" : "aborts when it loads";
}

/** How many of the file's functions compile where the other ones are empty. */
function compilingUnits({ blockers, units }: CensusRow): string {
  if (blockers.length === 0) return `${units} / ${units}`;
  const held = new Set(blockers.map(({ unit }) => unit).filter((unit) => unit !== WHOLE));
  return held.has(TOP_LEVEL) ? `? / ${units}` : `${units - held.size} / ${units}`;
}

function fileTable(rows: readonly CensusRow[]): string[] {
  return [
    row(["file", "lines", "status", "first blocker", "functions that compile alone"]),
    row(["---", "---:", "---", "---", "---:"]),
    ...rows.map((file) => {
      const first = file.blockers.find(({ unit }) => unit === WHOLE)?.detail ?? "";
      return row([`\`${file.file}\``, file.lines, status(file), code(first).slice(0, 200), compilingUnits(file)]);
    }),
  ];
}

function ranking(library: NodeLibrary, modules: readonly string[], rows: readonly CensusRow[]): string[] {
  const kinds = new Map<string, { files: Set<string>; units: number; example: string }>();
  for (const { file, blockers } of rows)
    for (const kind of new Set(blockers.map(({ detail }) => blockerKind(detail)))) {
      const seen = blockers.filter(({ detail }) => blockerKind(detail) === kind);
      const known = kinds.get(kind) ?? { files: new Set(), units: 0, example: `\`${file}\`, ${seen.at(-1)!.unit}` };
      known.files.add(file);
      known.units += seen.filter(({ unit }) => unit !== WHOLE).length;
      kinds.set(kind, known);
    }
  const held = (files: ReadonlySet<string>) =>
    modules.filter((module) => library.loadClosure([module]).some(({ id }) => files.has(id))).length;
  return [
    row(["blocker", "modules held up", "files", "functions", "example"]),
    row(["---", "---:", "---:", "---:", "---"]),
    ...[...kinds]
      .map(([kind, { files, units, example }]) => ({ kind, modules: held(files), files: files.size, units, example }))
      .sort((a, b) => b.modules - a.modules || b.files - a.files || b.units - a.units)
      .map((entry) =>
        row([code(entry.kind), `${entry.modules} / ${modules.length}`, entry.files, entry.units, entry.example]),
      ),
  ];
}

export function renderCensus(library: NodeLibrary, modules: readonly string[], rows: readonly CensusRow[]): string {
  const order = library.loadClosure(modules).map(({ id }) => id);
  const sorted = rows.toSorted((a, b) => order.indexOf(a.file) - order.indexOf(b.file));
  return [...fileTable(sorted), "", ...ranking(library, modules, sorted)].join("\n");
}
