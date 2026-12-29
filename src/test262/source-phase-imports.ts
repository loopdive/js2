// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9365) `import source x from "m"` (§16.2.2), which TypeScript's parser does not know. A host provider
 * exports the source object. Ordinary JavaScript modules have none, so request a missing export from the original
 * module to preserve loading and the link-time SyntaxError (§16.2.1.7.3.1).
 */
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { providedSpecifier, SOURCE_BINDING, sourceProvider } from "../shared/contracts/module-source.js";
import { ts } from "../ts-api.js";

/** An export name that no module is likely to use. */
const NO_SOURCE = `"the source of a JavaScript module"`;

/** The texts, by normalized name, of those `sources` with such a declaration; every line stays where it is. */
export function withoutSourceImports(sources: readonly ts.SourceFile[]): ReadonlyMap<string, string> {
  const texts = new Map<string, string>();
  const providers = new Set(sources.map(({ fileName }) => providedSpecifier(fileName)));
  for (const source of sources) {
    // From the last declaration to the first, so that each keeps its offsets.
    const text = source.statements.reduceRight((rewritten, statement) => {
      const isImport = ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement);
      return isImport ? withoutSourceImport(rewritten, statement.getStart(source), providers) : rewritten;
    }, source.text);
    if (text !== source.text) texts.set(normalizeMultiFileName(source.fileName), text);
  }
  return texts;
}

/** `text`, where the import declaration at `start` is rewritten if it is one of the source phase. */
function withoutSourceImport(text: string, start: number, providers: ReadonlySet<string | undefined>): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text, undefined, start);
  const reads = (word: string): boolean => {
    scanner.scan();
    return scanner.getTokenText() === word;
  };
  if (!reads("import") || !reads("source")) return text;
  const phase = { start: scanner.getTokenStart(), end: scanner.getTokenEnd() };
  scanner.scan();
  const end = scanner.getTokenEnd();
  if (!scanner.isIdentifier() || !reads("from") || scanner.scan() !== ts.SyntaxKind.StringLiteral) return text;
  const name = scanner.getTokenValue();
  const supplied = providers.has(name);
  const rest = supplied
    ? text.slice(end, scanner.getTokenStart()) +
      JSON.stringify(sourceProvider(name)) +
      text.slice(scanner.getTokenEnd())
    : text.slice(end);
  return `${text.slice(0, phase.start)}{ ${supplied ? SOURCE_BINDING : NO_SOURCE} as${text.slice(phase.end, end)} }${rest}`;
}
