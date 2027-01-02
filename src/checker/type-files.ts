// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11106) The files that a program takes only types from. Its JavaScript form does not have them. */
import { evaluationOrder } from "../shared/evaluation-order.js";
import { isImportExpression } from "../shared/import-calls.js";
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import type { RequestsModule } from "../shared/module-requests.js";
import { nodesOf } from "../shared/syntax-nodes.js";
import { ts } from "../ts-api.js";
import { normalizeMultiFileName, type LinkedFiles, programResolver } from "./multi-file-paths.js";

/** The code of a program, and what its statements load: as the checker knows it, or as the syntax tells. */
export interface ProgramCode {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly requests: RequestsModule;
  /** What the `import()` calls of a file with a computed specifier may name. */
  computedModules(source: ts.SourceFile): readonly ts.SourceFile[];
}

/** The files that a file names, by their normalized names. */
interface Mentions {
  readonly forTypes: readonly string[];
  readonly atRunTime: readonly string[];
}

/** Whether JavaScript has nothing where `literal` names a module. Undefined: the syntax does not say that it names one. */
function namesTypes({ parent }: ts.StringLiteralLike, requests: RequestsModule): boolean | undefined {
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return !requests(parent);
  if (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) return true;
  return ts.isExternalModuleReference(parent) || isImportExpression(parent) ? false : undefined;
}

/** What a source names. Any text that is one of its specifiers counts, as it may reach a `require` by another name. */
function mentionsIn({ requests, computedModules }: ProgramCode, program: LinkedFiles) {
  const { resolved, resolveImport } = programResolver(program);
  return (source: ts.SourceFile): Mentions => {
    const file = normalizeMultiFileName(source.fileName);
    const given = resolved.get(file) ?? new Map<string, string>();
    const literals = nodesOf(source, ts.isStringLiteralLike);
    const ofSyntax = literals.filter((literal) => namesTypes(literal, requests) !== undefined);
    const specifiers = new Set([...given.keys(), ...ofSyntax.map(({ text }) => text)]);
    const mentions = literals.filter(({ text }) => specifiers.has(text));
    const spelled = new Set(mentions.map(({ text }) => text));
    const targets = (forTypes: boolean): string[] =>
      mentions
        .filter((literal) => (namesTypes(literal, requests) === true) === forTypes)
        .flatMap((literal) => resolveImport(literal, file)?.resolvedFileName ?? []);
    const unspelled = [...given].filter(([specifier]) => !spelled.has(specifier)).map(([, target]) => target);
    const byComputing = computedModules(source).map(({ fileName }) => normalizeMultiFileName(fileName));
    return { forTypes: targets(true), atRunTime: [...targets(false), ...unspelled, ...byComputing] };
  };
}

/**
 * The files, by their normalized names, that JavaScript would not load: each is named for its types, or by such a file, and
 * nothing that is loaded names it otherwise. A file that no other one names stays, as the program may find it by itself.
 */
export function typeFiles(code: ProgramCode, program: LinkedFiles & { readonly entry: string }): ReadonlySet<string> {
  const sources = new Map(code.sourceFiles.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const inSource = mentionsIn(code, program);
  const known = new Map<string, Mentions>();
  const mentions = (file: string): Mentions => {
    const source = sources.get(file);
    if (!known.has(file)) known.set(file, source ? inSource(source) : { forTypes: [], atRunTime: [] });
    return known.get(file)!;
  };
  const typed = [...sources].filter(([, source]) => !isJavaScriptSyntax(source)).map(([file]) => file);
  const forTypes = sources.size > 1 ? typed.flatMap((file) => mentions(file).forTypes) : [];
  if (forTypes.length === 0) return new Set();
  const atRunTime = (file: string): readonly string[] => mentions(file).atRunTime;
  const named = new Set(evaluationOrder(forTypes, (file) => [...mentions(file).forTypes, ...atRunTime(file)]));
  const others = [...sources.keys()].filter((file) => !named.has(file));
  const loaded = new Set(evaluationOrder([normalizeMultiFileName(program.entry), ...others], atRunTime));
  return new Set([...named].filter((file) => !loaded.has(file)));
}
