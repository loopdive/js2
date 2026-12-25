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
import { mayImportNodeModule } from "../node-library/shipped-modules.js";
import { ts } from "../ts-api.js";
import { type BridgedExport, callableExports } from "../value-bridge-exports.js";
import { handleBridge, takesOnlyNumbers } from "../value-bridge-handles.js";
import { relocateSourceMap, type SourceMapV3 } from "../emit/sourcemap.js";
import { defineText, type EditedText, type Place } from "./edited-text.js";
import { isTypeScriptName, javaScriptProgram, type JavaScriptProgram, runsAtStart } from "./javascript-program.js";
import { joinPage, PAGE_ENTRY, pageUse } from "./page-program.js";
import { failResult, generateDts } from "../compiler/output.js";
import { sourceEarlyErrors } from "../compiler/prepared-pipeline-boundary.js";
import { programNeeds } from "./program-needs.js";
import { forwardedOptions, LEGACY, type Lack, refusedOptions, unsupported } from "./options.js";
import { otherResults } from "./result-types.js";
import { lockdownLibrary, provideSes } from "./ses-package.js";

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

/** The name by which the checker, which drops the root, and the caller mean the same file. */
const withoutRoot = (name: string): string => name.replace(/^(?:\.{0,2}\/)+/, "");

function placeIn(source: ts.SourceFile, position: number) {
  const { line, character } = source.getLineAndCharacterOfPosition(position);
  return { line: line + 1, column: character + 1, file: source.fileName };
}

/** What the caller asked for and this path does not have. */
function requestLacks({ files }: IrPathProgram, options: CompileOptions): Lack[] {
  const reasons: string[] = [];
  const target = requestedCompileTarget(options);
  if (target === "wasi") reasons.push("the target 'wasi'");
  if (options.jsStringBuiltins && target === "linear") reasons.push("'jsStringBuiltins' with linear memory");
  if (Object.keys(files).some((name) => name.endsWith(".cts"))) reasons.push(".cts files");
  if (Object.entries(files).some(([name, text]) => isValueBridgeFile(name) || text.includes(VALUE_BRIDGE_PREFIX))) {
    reasons.push(`names with '${VALUE_BRIDGE_PREFIX}'`);
  }
  return [...refusedOptions(options), ...reasons.map((what) => ({ what }))];
}

/** The checker's errors in the sources `judged` names, as the legacy compiler grades them. */
function checkerErrors(
  { diagnostics, checker }: MultiTypedAST,
  judged: (source: ts.SourceFile) => boolean,
): CompileError[] {
  return diagnostics
    .filter(({ file, category }) => file && category === ts.DiagnosticCategory.Error && judged(file))
    .map((diagnostic) => ({
      ...placeIn(diagnostic.file!, diagnostic.start ?? 0),
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      severity: diagnosticSeverity(diagnostic, checker),
      code: diagnostic.code,
    }));
}

/** Whether the program is one text of the user's own. A project of one file can be a CommonJS file or a package's. */
const isLoneText = ({ files, resolutions }: IrPathProgram): boolean => !resolutions && Object.keys(files).length === 1;

/**
 * (#9363) The errors of a program that is no JavaScript, or undefined. The gates are the legacy compiler's: syntax and
 * types of each TypeScript source, syntax alone of a lone JavaScript text. JavaScript in a graph of files is tolerated:
 * a CommonJS file there may return at its top level.
 */
function sourceErrors(ast: MultiTypedAST, program: IrPathProgram, options: CompileOptions): CompileError[] | undefined {
  const judgesJavaScript = isLoneText(program);
  const judged = (source: ts.SourceFile): boolean =>
    isTypeScriptSource(source) || (judgesJavaScript && source === ast.entryFile);
  const fails = (source: ts.SourceFile): boolean =>
    isTypeScriptSource(source)
      ? sourceFailsCompileGates(source, ast, options)
      : sourceFailsToParse(source, ast, options);
  const sources = ast.sourceFiles.filter(judged);
  if (!sources.some(fails)) return undefined;
  const early = sources.flatMap((source) =>
    sourceEarlyErrors(source, options).map((error) => ({ ...error, file: source.fileName })),
  );
  return [...checkerErrors(ast, judged), ...early];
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
function programLacks(
  ast: MultiTypedAST,
  lost: readonly ts.Symbol[],
  joined: { readonly page?: ReadonlySet<string>; readonly library?: readonly string[] },
  options: CompileOptions,
): Lack[] {
  const isFunction = (symbol: ts.Symbol): boolean =>
    ast.checker.getTypeOfSymbolAtLocation(symbol, ast.entryFile).getCallSignatures().length > 0;
  const functions = options.hostBridge === "off" ? [] : lost.filter(isFunction);
  const exports = functions.map((symbol) => ({
    what: `the export '${symbol.name}', which takes or returns more than data,`,
    at: declarationOf(symbol, ast),
  }));
  return [...programNeeds(ast, joined), ...exports];
}

/** Joins the value bridge to the program and answers the new entry, which ends with `more`. */
function addBridge(
  program: JavaScriptProgram,
  targets: readonly BridgedExport[],
  ast: MultiTypedAST,
  more: string,
  options: CompileOptions,
): string {
  const directory = program.entry.slice(0, program.entry.lastIndexOf("/") + 1);
  const { bridge, entry } = handleBridge(
    targets,
    { program: `./${program.entry.slice(directory.length)}`, bridge: `./${VALUE_BRIDGE_PREFIX}values.js` },
    (pattern) => ast.sourceFiles.some((source) => pattern.test(source.text)),
    requestedCompileTarget(options) === "linear" ? "memory" : options.jsStringBuiltins ? "mailbox" : "packs",
  );
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}values.js`] = bridge;
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}entry.ts`] = entry + more;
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

/** `program` with the Node modules it imports. Their texts load only for a program that may import one. */
async function withNodeModules(program: IrPathProgram): Promise<IrPathProgram> {
  if (!mayImportNodeModule(program.files)) return program;
  const { joinNodeModules } = await import("../node-library/module-files.js");
  return { ...program, ...joinNodeModules(program) };
}

interface DefinedProgram {
  readonly files: Record<string, string>;
  /** The place in the user's text, whose file has the name the user gave it. */
  locate<Row extends Place>(row: Row): Row;
}

/** The program with the values of `define` in its sources. */
function definedProgram(files: IrPathProgram["files"], define: CompileOptions["define"]): DefinedProgram {
  const defined = Object.entries(files).map(([name, original]): [string, EditedText] => [
    name,
    define ? defineText(original, define) : { text: original },
  ]);
  const placed = new Map(defined.map(([name, { locate }]) => [withoutRoot(name), { name, locate }]));
  return {
    files: Object.fromEntries(defined.map(([name, { text }]) => [name, text])),
    locate(row) {
      const source = row.file === undefined ? undefined : placed.get(withoutRoot(row.file));
      return source ? { ...(source.locate?.(row) ?? row), file: source.name } : row;
    },
  };
}

/** The source map of the JavaScript form, for the user's files. Code a file got appended has no place in them, nor has a Node module. */
function userSourceMap(json: string, files: IrPathProgram["files"], locate: DefinedProgram["locate"]): string {
  const ends = new Map(
    Object.entries(files).map(([name, text]) => [
      name,
      ts.getLineAndCharacterOfPosition({ text } as ts.SourceFileLike, text.length),
    ]),
  );
  const map = relocateSourceMap(
    JSON.parse(json) as SourceMapV3,
    ({ file, line, column }) => {
      if (isValueBridgeFile(file)) return undefined;
      const place = locate({ file, line: line + 1, column: column + 1 });
      const position = { file: place.file, line: place.line - 1, column: place.column - 1 };
      const end = ends.get(place.file);
      const isUsers = end && !(end.line === position.line && end.character === position.column);
      return isUsers ? position : undefined;
    },
    new Map(Object.entries(files)),
  );
  return JSON.stringify(map);
}

/**
 * The program compiled on the IR path, or an error for each thing it asks for and this path lacks. Who names the path
 * (`ir: true`) gets the program without what only parts of it need: that code throws when it is reached.
 */
export async function compileOnIrPath(given: IrPathProgram, options: CompileOptions): Promise<CompileResult> {
  rejectRemovedOptions(options);
  const { program: provided, refused: refusedSes, usesSes } = provideSes(given, options);
  const { files, locate: undefine } = definedProgram(provided.files, options.define);
  const placeOf = (at: ts.Node) => undefine(placeIn(at.getSourceFile(), at.getStart()));
  const lackRows = (lacks: readonly Lack[]): CompileError[] =>
    lacks.map((lack) => ({
      ...entryRow(given.entry, unsupported(lack), "error"),
      ...(lack.at && placeOf(lack.at)),
    }));
  const refused = [
    ...lackRows(requestLacks(given, options)),
    ...refusedSes.map(({ file, message }) => entryRow(file, message, "error")),
  ];
  if (refused.length > 0) return failResult(refused);
  const program = await withNodeModules({ ...provided, files });
  const ast = analyzeMultiSource(
    program.files,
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
  const refusal = sourceErrors(ast, program, options);
  if (refusal) return failResult(refusal.map(undefine));

  const targets = programExports(ast, options);
  const lost = lostExports(ast, targets);
  const library = usesSes ? lockdownLibrary(ast.sourceFiles) : undefined;
  const { joined: page, warnings } = pageUse(ast, options.platform === "web");
  const joined = { page: page?.globals, library: library?.library.globals };
  const lacks = options.ir ? [] : programLacks(ast, lost, joined, options);
  if (lacks.length > 0) return failResult(lackRows(lacks));
  const javaScript = javaScriptProgram(program.files, program.entry, ast, program.resolutions);
  const locate: DefinedProgram["locate"] = (row) => undefine(javaScript.locate(row));
  if (page) joinPage(javaScript, page);
  const entry =
    page || ts.isExternalModule(ast.entryFile)
      ? addBridge(javaScript, targets, ast, page ? PAGE_ENTRY : "", options)
      : javaScript.entry;
  const result = await compileMulti(
    javaScript.files,
    entry,
    {
      allowJs: true,
      enforceJsEarlyErrors: isLoneText(given),
      ...forwardedOptions(options),
      ...(javaScript.resolutions ? { projectResolutions: javaScript.resolutions } : {}),
      ...(library && { realmLibraries: [library] }),
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      unsupportedCode: "throw",
      exceptionKindExport: true,
      hostServices: true,
    },
    (place) => (isValueBridgeFile(place.file) ? {} : locate(place)),
  );
  const compiled: CompileResult = {
    ...result,
    sourceMap: result.sourceMap && userSourceMap(result.sourceMap, given.files, locate),
    errors: [
      ...checkerErrors(ast, isTypeScriptSource).map(undefine),
      ...lost.map((symbol) => ({
        ...entryRow(
          program.entry,
          `The IR path does not export '${symbol.name}', only functions that carry data. ${LEGACY}`,
          "warning",
        ),
        ...placeOf(declarationOf(symbol, ast)),
      })),
      ...result.errors.map(locate),
      ...unsupportedWarnings(result, program.entry),
      ...warnings.map(({ at, message }) => ({ ...entryRow(program.entry, message, "warning"), ...placeOf(at) })),
    ],
    // The bridge adds a statement and exports of its own.
    hasMain: targets.some(({ exportName }) => exportName === "main"),
    hasTopLevelStatements: ast.sourceFiles.some(runsAtStart),
    dts: generateDts({ sourceFile: ast.entryFile }, { asyncFunctions: { has: (name) => isAsync(ast, name) } }),
  };
  return applyOptimize(compiled, options, ast.entryFile);
}
