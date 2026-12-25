// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8980) The JavaScript form of a TypeScript program, with the way back to the places of its source. */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName, type ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import type { CompileError } from "../index.js";
import { hasStaticModifier } from "../codegen/ast-modifiers.js";
import { collectModuleInitPopulation, isModuleInitDefaultExport } from "../ir/modules/module-init.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { STARTUP_STATEMENT } from "../value-bridge-handles.js";

const TYPESCRIPT = /(?<!\.d)\.(m?)tsx?$/;

export const isTypeScriptName = (name: string): boolean => TYPESCRIPT.test(name);

/** The name of a file of the program in its JavaScript form. */
const javaScriptName = (name: string): string => name.replace(TYPESCRIPT, ".$1js");

/** One entry of a source map's `mappings`; `ts.decodeMappings` is not part of TypeScript's declared API. */
interface Mapping {
  readonly generatedLine: number;
  readonly generatedCharacter: number;
  readonly sourceLine?: number;
  readonly sourceCharacter?: number;
}
const { decodeMappings } = ts as unknown as { decodeMappings(mappings: string): Iterable<Mapping> };

/** Whether a declaration only says that something is there. */
export const isAmbient = (declaration: ts.Declaration): boolean =>
  declaration.getSourceFile().isDeclarationFile ||
  (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0;

interface StrippedSource {
  readonly fileName: string;
  readonly mappings: string;
}

export interface JavaScriptProgram {
  readonly files: Record<string, string>;
  readonly entry: string;
  readonly resolutions?: ProjectModuleResolutions;
  /** The key in `files` of a source that the checker calls `fileName`. */
  nameOf(fileName: string): string;
  /** `row` at the place in the user's source that the JavaScript form comes from; without a line it is the file's. */
  locate<Row extends Place>(row: Row): Row;
}

type Place = Partial<Pick<CompileError, "file" | "line" | "column">>;

type TextEdit = readonly [start: number, end: number, text: string];

/** `export { T } from "./up"` without `type`: only the checker knows that nothing is left of it in JavaScript. */
function typeExportEdits(statement: ts.Statement, checker: ts.TypeChecker): TextEdit[] {
  if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) return [];
  if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) return [];
  const isType = (specifier: ts.ExportSpecifier): boolean => {
    const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
    if (!symbol) return false;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return (target.flags & ts.SymbolFlags.Type) !== 0 && (target.flags & ts.SymbolFlags.Value) === 0;
  };
  return statement.exportClause.elements
    .filter((specifier) => !specifier.isTypeOnly && isType(specifier))
    .map((specifier) => [specifier.getStart(), specifier.getStart(), "type "]);
}

/** `export default (a) => …`: the IR path has no place for a function that only an export names, so give it a name. */
function defaultExportEdits(statement: ts.Statement): TextEdit[] {
  const hasPlace: boolean = isModuleInitDefaultExport(statement);
  if (!ts.isExportAssignment(statement) || statement.isExportEquals || hasPlace) return [];
  const name = `${VALUE_BRIDGE_PREFIX}default`;
  return [
    [statement.getStart(), statement.expression.getStart(), `const ${name} = `],
    [statement.getEnd(), statement.getEnd(), `; export { ${name} as default };`],
  ];
}

/** Whether the statements or the static class members of `source` do something when the program starts. */
export function runsAtStart(source: ts.SourceFile): boolean {
  const initializes = (member: ts.ClassElement): boolean =>
    ts.isClassStaticBlockDeclaration(member) ||
    (ts.isPropertyDeclaration(member) && hasStaticModifier(member) && member.initializer !== undefined);
  return (
    !source.isDeclarationFile &&
    (collectModuleInitPopulation(source).length > 0 ||
      source.statements.some((statement) => ts.isClassDeclaration(statement) && statement.members.some(initializes)))
  );
}

/** The source with the exports the IR path takes; every line stays where it is. */
function plainExports(source: ts.SourceFile, checker: ts.TypeChecker): string {
  const edits = source.statements.flatMap((statement) => [
    ...typeExportEdits(statement, checker),
    ...defaultExportEdits(statement),
  ]);
  let { text } = source;
  for (const [start, end, replacement] of edits.reverse()) {
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  const startsNothing =
    !source.isDeclarationFile && ts.isExternalModule(source) && collectModuleInitPopulation(source).length === 0;
  return startsNothing ? `${text}\n${STARTUP_STATEMENT}` : text;
}

function strip(source: ts.SourceFile, checker: ts.TypeChecker): { text: string; mappings: string } {
  const { outputText, sourceMapText } = ts.transpileModule(plainExports(source, checker), {
    fileName: source.fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      rewriteRelativeImportExtensions: true,
      sourceMap: true,
    },
  });
  const { mappings } = JSON.parse(sourceMapText!) as { mappings: string };
  return { text: outputText.replace(/\/\/# sourceMappingURL=.*\s*$/, ""), mappings };
}

function stripResolutions(resolutions: ProjectModuleResolutions): ProjectModuleResolutions {
  return Object.fromEntries(
    Object.entries(resolutions).map(([importer, edges]) => [
      javaScriptName(importer),
      Object.fromEntries(
        Object.entries(edges).map(([specifier, target]) => [
          specifier.startsWith(".") ? javaScriptName(specifier) : specifier,
          javaScriptName(target),
        ]),
      ),
    ]),
  );
}

/** The last mapping at or before a place (counted from 1) of the JavaScript form. */
function sourcePlace(mappings: string, line: number, column: number): Mapping | undefined {
  let found: Mapping | undefined;
  for (const mapping of decodeMappings(mappings)) {
    if (mapping.generatedLine > line - 1) break;
    if (mapping.generatedLine === line - 1 && mapping.generatedCharacter > column - 1) break;
    if (mapping.sourceLine !== undefined) found = mapping;
  }
  return found;
}

export function javaScriptProgram(
  files: Readonly<Record<string, string>>,
  entry: string,
  ast: MultiTypedAST,
  resolutions?: ProjectModuleResolutions,
): JavaScriptProgram {
  const sources = new Map(ast.sourceFiles.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const stripped = new Map<string, StrippedSource>();
  const output: Record<string, string> = {};
  const names = new Map(Object.keys(files).map((name) => [normalizeMultiFileName(name), javaScriptName(name)]));
  for (const [name, text] of Object.entries(files)) {
    const source = sources.get(normalizeMultiFileName(name));
    if (!source || !isTypeScriptName(name)) {
      output[name] = source ? plainExports(source, ast.checker) : text;
      continue;
    }
    const { text: javaScript, mappings } = strip(source, ast.checker);
    output[javaScriptName(name)] = javaScript;
    stripped.set(normalizeMultiFileName(javaScriptName(name)), { fileName: name, mappings });
  }
  return {
    files: output,
    entry: javaScriptName(entry),
    ...(resolutions ? { resolutions: stripResolutions(resolutions) } : {}),
    nameOf: (fileName) => names.get(normalizeMultiFileName(fileName))!,
    locate(row) {
      const source = row.file === undefined ? undefined : stripped.get(normalizeMultiFileName(row.file));
      if (!source) return row;
      if (row.line === undefined) return { ...row, file: source.fileName };
      const place = sourcePlace(source.mappings, row.line, row.column ?? 1);
      return {
        ...row,
        file: source.fileName,
        line: (place?.sourceLine ?? 0) + 1,
        column: (place?.sourceCharacter ?? 0) + 1,
      };
    },
  };
}
