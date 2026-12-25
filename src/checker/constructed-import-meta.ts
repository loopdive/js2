// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `new import.meta(…)` and `new import.meta.C(…)`, valid in a Module (§13.3), which TypeScript's parser refuses. */
import { ts } from "../ts-api.js";

interface Span {
  readonly start: number;
  readonly end: number;
}

/** A source file with what a parse keeps on it and `ts` does not declare. */
export type ParsedFile = ts.SourceFile & {
  readonly externalModuleIndicator?: unknown;
  readonly parseDiagnostics?: readonly ts.Diagnostic[];
};

const EXPRESSION_EXPECTED = 1109;
const IMPORT_META = /import\s*\.\s*meta\b/y;

/** The `import.meta`s after a `new`: the parser expects an expression where they start. */
function refusedImportMetas({ text, parseDiagnostics = [] }: ParsedFile): Span[] {
  return parseDiagnostics.flatMap(({ code, start = 0 }) => {
    IMPORT_META.lastIndex = start;
    const match = code === EXPRESSION_EXPECTED && IMPORT_META.exec(text);
    return match ? [{ start, end: start + match[0].length }] : [];
  });
}

/** The node of the `import.meta` at `span`, with the place it has in `text`. */
function importMetaNode(text: string, { start, end }: Span): ts.Expression {
  const file = ts.createSourceFile("m.js", " ".repeat(start) + text.slice(start, end), ts.ScriptTarget.Latest, true);
  return (file.statements[0] as ts.ExpressionStatement).expression;
}

/** Puts `import.meta` where the parse of the masked text has a name. */
function unmask(source: ts.SourceFile, text: string, spans: readonly Span[]): void {
  const visit = (node: ts.Node): void => {
    const span = ts.isIdentifier(node) && spans.find(({ start }) => start === node.getStart(source));
    if (!span) {
      ts.forEachChild(node, visit);
      return;
    }
    const { pos, flags, parent } = node;
    const [slot] = Object.entries(parent).find(([, value]) => value === node)!;
    Object.assign(parent, { [slot]: Object.assign(importMetaNode(text, span), { pos, flags, parent }) });
  };
  visit(source);
}

/**
 * `ts.createSourceFile`, which reads a constructed `import.meta` too: a second parse has a name of the same length in
 * its place, so every position and the text of every function stay.
 */
export function parseConstructedImportMeta(...args: Parameters<typeof ts.createSourceFile>): ParsedFile {
  const source: ParsedFile = ts.createSourceFile(...args);
  const spans = refusedImportMetas(source);
  if (spans.length === 0) return source;
  const [fileName, text, ...options] = args;
  const masked = spans.reduce(
    (made, { start, end }) => made.slice(0, start) + "$".repeat(end - start) + made.slice(end),
    text,
  );
  const readable: ParsedFile = ts.createSourceFile(fileName, masked, ...options);
  unmask(readable, text, spans);
  // An `import.meta` makes a file a Module, and the checker asks the flags whether the file holds one.
  const { externalModuleIndicator, flags } = source;
  return Object.assign(readable, { text, externalModuleIndicator, flags });
}
