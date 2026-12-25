// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8980) The package's way into the Prepared whole-program path: `compile` without `ir: false`.
 *
 * That path compiles JavaScript and exports number functions. So TypeScript loses its types here, after the checker has
 * read what the exports take and return, and the value bridge (`value-bridge-handles.ts`) carries everything else.
 */
import { analyzeMultiSource, type MultiTypedAST } from "../checker/index.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { applyOptimize, diagnosticSeverity, sourceFailsCompileGates, sourceFailsToParse } from "../compiler.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import { isValueBridgeFile, VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { rejectRemovedOptions, requestedCompileTarget } from "../target-profile.js";
import { compileMulti, requiredPreparedUnsupportedCode } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { type BridgedExport, callableExports } from "../value-bridge-exports.js";
import { handleBridge, takesOnlyNumbers } from "../value-bridge-handles.js";
import { applyDefineSubstitutions } from "../compiler/define-substitution.js";
import { isTypeScriptName, javaScriptProgram, type JavaScriptProgram, runsAtStart } from "./javascript-program.js";
import { failResult, generateDts } from "../compiler/output.js";
import { sourceEarlyErrors } from "../compiler/prepared-pipeline-boundary.js";
import { programNeeds } from "./program-needs.js";
import { forwardedOptions, LEGACY, type Lack, refusedOptions, unsupported } from "./options.js";
import { otherResults } from "./result-types.js";

export interface IrPathProgram {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** The import edges of a package graph that was resolved on disk. */
  readonly resolutions?: ProjectModuleResolutions;
}

function entryRow(file: string, message: string, severity: "error" | "warning"): CompileError {
  return { message, line: 1, column: 1, severity, file };
}

const isTypeScriptSource = ({ fileName }: ts.SourceFile): boolean => isTypeScriptName(fileName);

const withoutRoot = (name: string): string => name.replace(/^(?:\.{0,2}\/)+/, "");

/** A place of the checked program for a message, in the file's name as the caller gave it: the checker drops its root. */
function placeIn(files: IrPathProgram["files"], source: ts.SourceFile, position: number) {
  const { line, character } = source.getLineAndCharacterOfPosition(position);
  const file = Object.keys(files).find((name) => withoutRoot(name) === withoutRoot(source.fileName)) ?? source.fileName;
  return { line: line + 1, column: character + 1, file };
}

/** What the caller asked for and this path does not have. */
function requestLacks({ files }: IrPathProgram, options: CompileOptions): Lack[] {
  const reasons: string[] = [];
  const target = requestedCompileTarget(options);
  if (target === "wasi") reasons.push("the target 'wasi'");
  if (Object.keys(files).some((name) => name.endsWith(".cts"))) reasons.push(".cts files");
  if (Object.entries(files).some(([name, text]) => isValueBridgeFile(name) || text.includes(VALUE_BRIDGE_PREFIX))) {
    reasons.push(`names with '${VALUE_BRIDGE_PREFIX}'`);
  }
  return [...refusedOptions(options), ...reasons.map((what) => ({ what }))];
}

/** The checker's errors in the sources `judged` names, as the legacy compiler grades them. */
function checkerErrors(
  { diagnostics, checker }: MultiTypedAST,
  files: IrPathProgram["files"],
  judged: (source: ts.SourceFile) => boolean,
): CompileError[] {
  return diagnostics
    .filter(({ file, category }) => file && category === ts.DiagnosticCategory.Error && judged(file))
    .map((diagnostic) => ({
      ...placeIn(files, diagnostic.file!, diagnostic.start ?? 0),
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      severity: diagnosticSeverity(diagnostic, checker),
      code: diagnostic.code,
    }));
}

/**
 * (#9363) The errors of a program that is no JavaScript, or undefined. The gates are the legacy compiler's: syntax and
 * types of each TypeScript source, syntax alone of a lone JavaScript text. JavaScript in a graph of files is tolerated:
 * a CommonJS file there may return at its top level.
 */
function sourceErrors(
  ast: MultiTypedAST,
  { resolutions }: IrPathProgram,
  files: IrPathProgram["files"],
  options: CompileOptions,
): CompileError[] | undefined {
  const isLoneText = !resolutions && Object.keys(files).length === 1;
  const judged = (source: ts.SourceFile): boolean =>
    isTypeScriptSource(source) || (isLoneText && source === ast.entryFile);
  const fails = (source: ts.SourceFile): boolean =>
    isTypeScriptSource(source)
      ? sourceFailsCompileGates(source, ast, options)
      : sourceFailsToParse(source, ast, options);
  const sources = ast.sourceFiles.filter(judged);
  if (!sources.some(fails)) return undefined;
  const early = sources.flatMap((source) =>
    sourceEarlyErrors(source, options).map((error) => ({ ...error, file: placeIn(files, source, 0).file })),
  );
  return [...checkerErrors(ast, files, judged), ...early];
}

/** The program's callable exports, under names of their own; without the bridge only those that take numbers. */
function programExports({ entryFile, checker, sourceFiles }: MultiTypedAST, options: CompileOptions): BridgedExport[] {
  const targets = callableExports(entryFile, checker, !isTypeScriptName(entryFile.fileName)).map((target, index) => ({
    ...target,
    localName: `${VALUE_BRIDGE_PREFIX}e${index}`,
  }));
  if (options.hostBridge === "off") return targets.filter(takesOnlyNumbers);
  const mayAnswerOther = otherResults(checker, sourceFiles);
  return targets.map((target) => ({ ...target, mayAnswerOther: mayAnswerOther(target) }));
}

const declarationOf = (symbol: ts.Symbol, { entryFile }: MultiTypedAST): ts.Node =>
  symbol.declarations?.[0] ?? entryFile;

function lostExports({ entryFile, checker }: MultiTypedAST, kept: readonly BridgedExport[]): ts.Symbol[] {
  const module = checker.getSymbolAtLocation(entryFile);
  const names = new Set(kept.map(({ exportName }) => exportName));
  const isValue = (symbol: ts.Symbol): boolean => {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return (target.flags & ts.SymbolFlags.Value) !== 0;
  };
  return (module ? checker.getExportsOfModule(module) : []).filter(
    (symbol) => !names.has(symbol.name) && isValue(symbol),
  );
}

/** What the checked program needs beyond its answers, and its exports that take or return more than data. */
function programLacks(ast: MultiTypedAST, lost: readonly ts.Symbol[], options: CompileOptions): Lack[] {
  const isFunction = (symbol: ts.Symbol): boolean =>
    ast.checker.getTypeOfSymbolAtLocation(symbol, ast.entryFile).getCallSignatures().length > 0;
  const functions = options.hostBridge === "off" ? [] : lost.filter(isFunction);
  const exports = functions.map((symbol) => ({
    what: `the export '${symbol.name}', which takes or returns more than data,`,
    at: declarationOf(symbol, ast),
  }));
  return [...programNeeds(ast), ...exports];
}

/** Joins the value bridge to the program and answers the new entry. */
function addBridge(program: JavaScriptProgram, targets: readonly BridgedExport[], ast: MultiTypedAST): string {
  const directory = program.entry.slice(0, program.entry.lastIndexOf("/") + 1);
  const { bridge, entry } = handleBridge(
    targets,
    { program: `./${program.entry.slice(directory.length)}`, bridge: `./${VALUE_BRIDGE_PREFIX}values.js` },
    (pattern) => ast.sourceFiles.some((source) => pattern.test(source.text)),
  );
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}values.js`] = bridge;
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}entry.ts`] = entry;
  return `${directory}${VALUE_BRIDGE_PREFIX}entry.ts`;
}

/** A warning for each piece of code that throws because this path cannot compile it. */
function unsupportedWarnings(result: CompileResult, entry: string): CompileError[] {
  return (requiredPreparedUnsupportedCode(result) ?? [])
    .filter(({ kind }) => kind === "code")
    .map(({ file = entry, line = 1, column = 1, reason }) => ({
      message: `This code throws an error when it is reached: the IR path does not support it (${reason}). ${LEGACY}`,
      line,
      column,
      severity: "warning",
      file,
    }));
}

function isAsync(ast: MultiTypedAST, name: string): boolean {
  return ast.entryFile.statements.some(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === name &&
      statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword),
  );
}

/**
 * The program compiled on the IR path, or an error for each thing it asks for and this path lacks. Who names the path
 * (`ir: true`) gets the program without what only parts of it need: that code throws when it is reached.
 */
export async function compileOnIrPath(program: IrPathProgram, options: CompileOptions): Promise<CompileResult> {
  rejectRemovedOptions(options);
  const placeOf = (at: ts.Node) => placeIn(program.files, at.getSourceFile(), at.getStart());
  const failed = (lacks: readonly Lack[]): CompileResult =>
    failResult(
      lacks.map((lack) => ({
        ...entryRow(program.entry, unsupported(lack), "error"),
        ...(lack.at && placeOf(lack.at)),
      })),
    );
  const refused = requestLacks(program, options);
  if (refused.length > 0) return failed(refused);
  const { define } = options;
  const files = Object.fromEntries(
    Object.entries(program.files).map(([name, text]) => [name, define ? applyDefineSubstitutions(text, define) : text]),
  );
  const ast = analyzeMultiSource(
    files,
    program.entry,
    undefined,
    {
      allowJs: true,
      skipSemanticDiagnostics: options.skipSemanticDiagnostics,
      platform: options.platform,
      emulateNode: options.emulateNode,
    },
    program.resolutions,
  );
  const refusal = sourceErrors(ast, program, files, options);
  if (refusal) return failResult(refusal);

  const targets = programExports(ast, options);
  const lost = lostExports(ast, targets);
  const lacks = options.ir ? [] : programLacks(ast, lost, options);
  if (lacks.length > 0) return failed(lacks);
  const javaScript = javaScriptProgram(files, program.entry, ast, program.resolutions);
  const entry = ts.isExternalModule(ast.entryFile) ? addBridge(javaScript, targets, ast) : javaScript.entry;
  const result = await compileMulti(
    javaScript.files,
    entry,
    {
      allowJs: true,
      ...forwardedOptions(options),
      ...(javaScript.resolutions ? { projectResolutions: javaScript.resolutions } : {}),
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      unsupportedCode: "throw",
      exceptionKindExport: true,
    },
    (place) => (isValueBridgeFile(place.file) ? {} : javaScript.locate(place)),
  );
  const own: CompileResult = {
    ...result,
    errors: [
      ...checkerErrors(ast, files, isTypeScriptSource),
      ...lost.map((symbol) => ({
        ...entryRow(
          program.entry,
          `The IR path does not export '${symbol.name}', only functions that carry data. ${LEGACY}`,
          "warning",
        ),
        ...placeOf(declarationOf(symbol, ast)),
      })),
      ...result.errors.map((error) => javaScript.locate(error)),
      ...unsupportedWarnings(result, program.entry),
    ],
    // The bridge adds a statement and exports of its own.
    hasMain: targets.some(({ exportName }) => exportName === "main"),
    hasTopLevelStatements: ast.sourceFiles.some(runsAtStart),
    dts: generateDts({ sourceFile: ast.entryFile }, { asyncFunctions: { has: (name) => isAsync(ast, name) } }),
  };
  return applyOptimize(own, options, ast.entryFile);
}
