// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9199) `import x from "./x.js"⏎with { … }`: §16.2.2 allows a line break before `with`, and TypeScript's parser ends
 * the declaration there and reads a `with` statement. Module code is strict, so it can hold no such statement.
 */
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";

/**
 * The texts, by normalized name, of those `sources` with such a `with`: the break moves behind it, which keeps every later
 * offset and line.
 */
export function attributesOnTheirLine(sources: readonly ts.SourceFile[]): ReadonlyMap<string, string> {
  const texts = new Map<string, string>();
  for (const source of sources) {
    const text = withBreaksMoved(source);
    if (text !== source.text) texts.set(normalizeMultiFileName(source.fileName), text);
  }
  return texts;
}

function withBreaksMoved(source: ts.SourceFile): string {
  let { text } = source;
  for (const [index, statement] of source.statements.entries()) {
    const declaration = source.statements[index - 1];
    if (!ts.isWithStatement(statement) || !declaration) continue;
    if (!ts.isImportDeclaration(declaration) && !ts.isExportDeclaration(declaration)) continue;
    if (declaration.moduleSpecifier?.end !== declaration.end) continue;
    const start = statement.getStart(source);
    const gap = text.slice(declaration.end, start);
    text = `${text.slice(0, declaration.end)}with${gap}${text.slice(start + "with".length)}`;
  }
  return text;
}
