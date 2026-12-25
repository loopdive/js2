// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `new import.meta(…)` and `new import.meta.C(…)`, valid in a Module (§13.3), which TypeScript's parser refuses. */
import { ts } from "../ts-api.js";
import { parseNewerLetters, replaceAll, type StandIn } from "./newer-identifier-letters.js";

/** A source file with what a parse keeps on it and `ts` does not declare. */
export type ParsedFile = ts.SourceFile & {
  readonly externalModuleIndicator?: unknown;
  readonly parseDiagnostics?: readonly ts.Diagnostic[];
};

const EXPRESSION_EXPECTED = 1109;
const IMPORT_META = /import\s*\.\s*meta\b/y;

/** A name for each `import.meta` after a `new`: the parser expects an expression where they start. */
function refusedImportMetas({ text, parseDiagnostics = [] }: ParsedFile): StandIn[] {
  return parseDiagnostics.flatMap(({ code, start = 0 }) => {
    IMPORT_META.lastIndex = start;
    const match = code === EXPRESSION_EXPECTED && IMPORT_META.exec(text);
    return match ? [{ start, end: start + match[0].length, text: "$".repeat(match[0].length) }] : [];
  });
}

/** The node of the `import.meta` that `standIn` replaces, with the place it has in `text`. */
function importMetaNode(text: string, { start, end }: StandIn): ts.Expression {
  const file = ts.createSourceFile("m.js", " ".repeat(start) + text.slice(start, end), ts.ScriptTarget.Latest, true);
  return (file.statements[0] as ts.ExpressionStatement).expression;
}

/** Puts `import.meta` where `source` has a stand-in. */
function restoreImportMetas(source: ts.SourceFile, text: string, standIns: readonly StandIn[]): void {
  const visit = (node: ts.Node): void => {
    const standIn = ts.isIdentifier(node) && standIns.find(({ start }) => start === node.getStart(source));
    if (!standIn) {
      ts.forEachChild(node, visit);
      return;
    }
    const { pos, flags, parent } = node;
    const [slot] = Object.entries(parent).find(([, value]) => value === node)!;
    Object.assign(parent, { [slot]: Object.assign(importMetaNode(text, standIn), { pos, flags, parent }) });
  };
  visit(source);
}

/**
 * The parse of a user text that reads a constructed `import.meta` too: a second parse has a name of the same length in
 * its place, so every position and the text of every function stay.
 */
export function parseConstructedImportMeta(...args: Parameters<typeof ts.createSourceFile>): ParsedFile {
  const source: ParsedFile = parseNewerLetters(...args);
  const standIns = refusedImportMetas(source);
  if (standIns.length === 0) return source;
  const [fileName, text, ...options] = args;
  const readable = parseNewerLetters(fileName, replaceAll(text, standIns), ...options);
  restoreImportMetas(readable, text, standIns);
  // An `import.meta` makes a file a Module, and the checker asks the flags whether the file holds one.
  const { externalModuleIndicator, flags } = source;
  return Object.assign(readable, { text, externalModuleIndicator, flags });
}
