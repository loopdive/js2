// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8980) `compile(source, { ir: true })`: the package's way into the Prepared whole-program path.
 *
 * That path compiles JavaScript and exports number functions. So TypeScript loses its types here, after the checker has
 * read what the exports take and return, and the value bridge (`value-bridge-handles.ts`) carries everything else.
 */
import { analyzeMultiSource, type MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName, type ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { applyOptimize, diagnosticSeverity, sourceFailsCompileGates } from "../compiler.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import { isValueBridgeFile, VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { rejectRemovedOptions, requestedCompileTarget } from "../target-profile.js";
import { compileMulti, requiredPreparedUnsupportedCode } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { type BridgedExport, callableExports } from "../value-bridge-exports.js";
import { handleBridge, takesOnlyNumbers } from "../value-bridge-handles.js";
import { relocateSourceMap, type SourceMapV3 } from "../emit/sourcemap.js";
import { defineText, type EditedText, type Place } from "./edited-text.js";
import { isTypeScriptName, javaScriptProgram, type JavaScriptProgram } from "./javascript-program.js";
import { failResult, generateDts } from "../compiler/output.js";
import { hostNeeds } from "./host-needs.js";
import { forwardedOptions, type Lack, refusedOptions, unsupported } from "./options.js";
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

/** What the caller asked for and this path does not have. */
function requestLacks({ files }: IrPathProgram, options: CompileOptions): Lack[] {
  const reasons: string[] = [];
  const target = requestedCompileTarget(options);
  if (target === "wasi") reasons.push("the target 'wasi'");
  // Its C ABI, input and output: only who names the path gets linear memory without them.
  if (target === "linear" && !options.ir) reasons.push("all of the target 'linear'");
  if (Object.keys(files).some((name) => name.endsWith(".cts"))) reasons.push(".cts files");
  if (Object.entries(files).some(([name, text]) => isValueBridgeFile(name) || text.includes(VALUE_BRIDGE_PREFIX))) {
    reasons.push(`names with '${VALUE_BRIDGE_PREFIX}'`);
  }
  return [...refusedOptions(options), ...reasons.map((what) => ({ what }))];
}

/** The checker's errors in the TypeScript sources, as the default path grades them. */
function typeErrors(ast: MultiTypedAST): CompileError[] {
  return ast.diagnostics
    .filter(({ file, category }) => file && category === ts.DiagnosticCategory.Error && isTypeScriptName(file.fileName))
    .map((diagnostic) => {
      const { line, character } = diagnostic.file!.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      return {
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
        line: line + 1,
        column: character + 1,
        severity: diagnosticSeverity(diagnostic, ast.checker),
        code: diagnostic.code,
        file: diagnostic.file!.fileName,
      };
    });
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

/** What the checked program asks for beyond its answers: things of the host, and exports that take or return no data. */
function programLacks(ast: MultiTypedAST, lost: readonly ts.Symbol[], options: CompileOptions): string[] {
  const functions = options.hostBridge === "off" ? [] : lost.filter(({ flags }) => flags & ts.SymbolFlags.Function);
  return [...hostNeeds(ast), ...functions.map(({ name }) => `the export '${name}'`), ...moduleGenerators(ast)];
}

/** (#9042) The generator declarations at the top of a module: calling one throws until a module graph gives them a prototype. */
const moduleGenerators = ({ sourceFiles }: MultiTypedAST): string[] =>
  sourceFiles
    .filter(ts.isExternalModule)
    .flatMap(({ statements }) => [...statements])
    .filter((statement) => ts.isFunctionDeclaration(statement) && statement.asteriskToken !== undefined)
    .map((generator) => `the generator '${(generator as ts.FunctionDeclaration).name?.text ?? "default"}' of a module`);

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
      message: `This code throws an error when it is reached: the IR path does not support it (${reason}).`,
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
  const placed = new Map(defined.map(([name, { locate }]) => [normalizeMultiFileName(name), { name, locate }]));
  return {
    files: Object.fromEntries(defined.map(([name, { text }]) => [name, text])),
    locate(row) {
      const source = row.file === undefined ? undefined : placed.get(normalizeMultiFileName(row.file));
      return source ? { ...(source.locate?.(row) ?? row), file: source.name } : row;
    },
  };
}

/** The source map of the JavaScript form, for the user's files. Code a file got appended has no place in them. */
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
      return end?.line === position.line && end.character === position.column ? undefined : position;
    },
    new Map(Object.entries(files)),
  );
  return JSON.stringify(map);
}

/**
 * The program compiled on the IR path. Where it is the default and nobody named it (`ir` left out), a request it lacks
 * something for comes back as `lacks`, for the direct path to serve. An error in the program does not.
 */
export async function compileOnIrPath(
  program: IrPathProgram,
  options: CompileOptions,
): Promise<CompileResult | { readonly lacks: readonly string[] }> {
  rejectRemovedOptions(options);
  const refused = requestLacks(program, options);
  if (refused.length > 0) {
    if (!options.ir) return { lacks: refused.map(({ what }) => what) };
    return failResult(refused.map((lack) => entryRow(program.entry, unsupported(lack), "error")));
  }
  const { files, locate: undefine } = definedProgram(program.files, options.define);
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
  const errors = typeErrors(ast).map(undefine);
  const fails = (source: ts.SourceFile): boolean =>
    isTypeScriptName(source.fileName) && sourceFailsCompileGates(source, ast, options);
  if (ast.sourceFiles.some(fails)) return failResult(errors);

  const targets = programExports(ast, options);
  const lost = lostExports(ast, targets);
  const lacks = options.ir ? [] : programLacks(ast, lost, options);
  if (lacks.length > 0) return { lacks };
  const javaScript = javaScriptProgram(files, program.entry, ast, program.resolutions);
  const locate: DefinedProgram["locate"] = (row) => undefine(javaScript.locate(row));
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
    },
    (place) => (isValueBridgeFile(place.file) ? {} : locate(place)),
  );
  const own: CompileResult = {
    ...result,
    sourceMap: result.sourceMap && userSourceMap(result.sourceMap, program.files, locate),
    errors: [
      ...errors,
      ...lost.map(({ name }) =>
        entryRow(program.entry, `The IR path does not export '${name}', only functions that carry data.`, "warning"),
      ),
      ...result.errors.map(locate),
      ...unsupportedWarnings(result, program.entry),
    ],
    dts: generateDts({ sourceFile: ast.entryFile }, { asyncFunctions: { has: (name) => isAsync(ast, name) } }),
  };
  return applyOptimize(own, options, ast.entryFile);
}
