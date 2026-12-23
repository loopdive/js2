// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Source text with notes as trailing comments. A line keeps its code; its notes start in one column, and every
// note after the first gets a line of its own. The program may not hold the marker itself, so the first
// marker of a line is where its notes start, whatever they say.

import { ts } from "../../ts-api.js";

const MARKER = "//|";
const MAX_CODE_COLUMN = 60;

/** `annotateSource` undone, but for spaces at the end of an annotated line. */
export function stripAnnotations(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(MARKER))
    .map((line) => {
      const start = line.indexOf(MARKER);
      return start < 0 ? line : line.slice(0, start).trimEnd();
    })
    .join("\n");
}

/** The 1-based line behind which a note of each line stands: a line that ends inside a template literal has none. */
function noteLines(source: string): (line: number) => number {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest);
  const lineOf = (position: number): number => file.getLineAndCharacterOfPosition(position).line + 1;
  const ends = new Map<number, number>();
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const end = lineOf(node.end);
      for (let line = lineOf(node.getStart(file)); line < end; line++)
        ends.set(line, Math.max(end, ends.get(line) ?? 0));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const settle = (line: number): number => (ends.has(line) ? settle(ends.get(line)!) : line);
  return settle;
}

/** `notes` by 1-based source line. Line ends become `\n`. */
export function annotateSource(source: string, notes: ReadonlyMap<number, readonly string[]>): string {
  if (source.includes(MARKER)) throw new Error(`the source holds ${MARKER}, the marker of its annotations`);
  const lines = source.split(/\r?\n/);
  const lineFor = noteLines(source);
  const placed = new Map<number, string[]>();
  for (const [line, texts] of [...notes].sort(([a], [b]) => a - b))
    placed.set(lineFor(line), [...(placed.get(lineFor(line)) ?? []), ...texts]);
  const annotated = lines.filter((line, index) => placed.has(index + 1) && line.length <= MAX_CODE_COLUMN);
  const column = Math.max(0, ...annotated.map((line) => line.length)) + 1;
  return lines
    .flatMap((line, index) => {
      const [first, ...rest] = (placed.get(index + 1) ?? []).map((note) => note.replaceAll("\n", "\\n"));
      if (first === undefined) return [line];
      return [
        `${line.padEnd(column - 1)} ${MARKER} ${first}`,
        ...rest.map((note) => `${" ".repeat(column)}${MARKER} ${note}`),
      ];
    })
    .join("\n");
}
