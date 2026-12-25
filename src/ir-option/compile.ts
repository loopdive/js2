// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8980) `compile(source, { ir: true })`: the package's way into the Prepared whole-program path.
 *
 * That path compiles JavaScript and exports number functions. So TypeScript loses its types here, after the checker has
 * read what the exports take and return, and the value bridge (`value-bridge-handles.ts`) carries everything else.
 */
import { analyzeMultiSource, type MultiTypedAST } from "../checker/index.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { applyOptimize, diagnosticSeverity, sourceFailsCompileGates } from "../compiler.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { rejectRemovedOptions, requestedCompileTarget, resolveCompileTargetProfile } from "../target-profile.js";
import { compileMulti, requiredPreparedUnsupportedCode } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { type BridgedExport, callableExports } from "../value-bridge-exports.js";
import { handleBridge, JOBS_EXPORTS, QUEUES_JOBS, takesOnlyNumbers } from "../value-bridge-handles.js";
import { missesLibraryGlobal } from "../compiler/realm-library-supply.js";
import { RUNS_LATER, TIME_LIBRARIES } from "../compiler/timer-library.js";
import { applyDefineSubstitutions } from "../compiler/define-substitution.js";
import { isTypeScriptName, javaScriptProgram, type JavaScriptProgram, runsAtStart } from "./javascript-program.js";
import { joinPage, PAGE_ENTRY, pageUse } from "./page-program.js";
import { failResult, generateDts } from "../compiler/output.js";
import { startsWithMain } from "./command-main.js";
import { hostNeeds } from "./host-needs.js";
import { forwardedOptions, type Lack, refusedOptions, unsupported } from "./options.js";
import { otherResults } from "./result-types.js";
import { joinSystem, missesSystem, systemUse, type SystemUse } from "./system-program.js";
import { suspendsAtAwait } from "../ir/async/generator-selection.js";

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
  // Its C ABI, input and output: only who names the path gets linear memory without them.
  if (target === "linear" && !options.ir) reasons.push("all of the target 'linear'");
  if (Object.keys(files).some((name) => name.endsWith(".cts"))) reasons.push(".cts files");
  if (Object.values(files).some((text) => text.includes(VALUE_BRIDGE_PREFIX))) {
    reasons.push(`names with '${VALUE_BRIDGE_PREFIX}'`);
  }
  return [...refusedOptions(options), ...reasons.map((what) => ({ what }))];
}

/** The checker's errors in the TypeScript sources, as the default path grades them; `setImmediate` is Node's, but here. */
function typeErrors(ast: MultiTypedAST, system: SystemUse | undefined): CompileError[] {
  return ast.diagnostics
    .filter(({ file, category }) => file && category === ts.DiagnosticCategory.Error && isTypeScriptName(file.fileName))
    .filter((diagnostic) => !missesLibraryGlobal(TIME_LIBRARIES, diagnostic) && !(system && missesSystem(diagnostic)))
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

const isWasiCommand = (options: CompileOptions): boolean => resolveCompileTargetProfile(options).environment === "wasi";

/** A WASI host shares numbers only with a command, as the direct path's commands do. */
const hasBridge = (options: CompileOptions): boolean => options.hostBridge !== "off" && !isWasiCommand(options);

/** The program's callable exports, under names of their own; without the bridge only those that take numbers. */
function programExports({ entryFile, checker, sourceFiles }: MultiTypedAST, options: CompileOptions): BridgedExport[] {
  const targets = callableExports(entryFile, checker, !isTypeScriptName(entryFile.fileName)).map((target, index) => ({
    ...target,
    localName: `${VALUE_BRIDGE_PREFIX}e${index}`,
  }));
  if (!hasBridge(options)) return targets.filter(takesOnlyNumbers);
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

const isFunction = ({ flags }: ts.Symbol): boolean => (flags & ts.SymbolFlags.Function) !== 0;

/**
 * What the checked program asks for beyond its answers: things of the host, exports that take or return no data, and
 * an importer that waits for a module, as the bridge would have to for `bridged`.
 */
function programLacks(
  ast: MultiTypedAST,
  lost: readonly ts.Symbol[],
  bridged: boolean,
  options: CompileOptions,
  system: SystemUse | undefined,
): string[] {
  const awaiting = ast.sourceFiles.filter(
    (source) => !source.isDeclarationFile && source.statements.some(suspendsAtAwait),
  );
  const isImported = (source: ts.SourceFile): boolean => bridged || source !== ast.entryFile;
  const functions = hasBridge(options) ? lost.filter(isFunction) : [];
  return [
    ...hostNeeds(ast, system),
    ...functions.map(({ name }) => `the export '${name}'`),
    ...(awaiting.some(isImported) ? ["'await' at the top level of a module that is imported or has exports"] : []),
  ];
}

/** A file {@link addBridge} made, which has no place in the user's source. */
const isBridgeFile = (file: string): boolean => file.slice(file.lastIndexOf("/") + 1).startsWith(VALUE_BRIDGE_PREFIX);

/** Whether the program's own code has the word. */
const names = ({ sourceFiles }: MultiTypedAST, word: RegExp): boolean =>
  sourceFiles.some(({ isDeclarationFile, text }) => !isDeclarationFile && word.test(text));

/** Joins the value bridge to the program and answers the new entry, which ends with `more`. */
function addBridge(
  program: JavaScriptProgram,
  targets: readonly BridgedExport[],
  ast: MultiTypedAST,
  { isCommand, callsMain, more }: { readonly isCommand: boolean; readonly callsMain: boolean; readonly more: string },
): string {
  const directory = program.entry.slice(0, program.entry.lastIndexOf("/") + 1);
  const { bridge, entry } = handleBridge(
    targets,
    { program: `./${program.entry.slice(directory.length)}`, bridge: `./${VALUE_BRIDGE_PREFIX}values.js` },
    (pattern) => names(ast, pattern),
    isCommand ? { callsMain } : undefined,
  );
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}values.js`] = bridge;
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}entry.ts`] = entry + more;
  return `${directory}${VALUE_BRIDGE_PREFIX}entry.ts`;
}

/** Adds the exports that run the program's jobs to the entry. */
function addJobsExports({ files }: JavaScriptProgram, entry: string): void {
  const name = `${VALUE_BRIDGE_PREFIX}jobs.ts`;
  files[entry.slice(0, entry.lastIndexOf("/") + 1) + name] = JOBS_EXPORTS.source;
  files[entry] += `\nexport { ${JOBS_EXPORTS.names} } from "./${name}";\n`;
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
  const isCommand = isWasiCommand(options);
  const system = isCommand ? systemUse(ast) : undefined;
  const errors = typeErrors(ast, system);
  const fails = (source: ts.SourceFile): boolean =>
    isTypeScriptName(source.fileName) && sourceFailsCompileGates(source, ast, options);
  if (ast.sourceFiles.some(fails)) return failResult(errors);

  const targets = programExports(ast, options);
  const callsMain = isCommand && startsWithMain(ast);
  const lost = lostExports(ast, targets).filter(({ name }) => !(callsMain && name === "main"));
  // A module without a function for the outside starts by itself.
  const hasFunctions = targets.length > 0 || callsMain || lost.some(isFunction);
  const isModule = ts.isExternalModule(ast.entryFile);
  const bridged = isModule && hasFunctions;
  const lacks = options.ir ? [] : programLacks(ast, lost, bridged, options, system);
  if (lacks.length > 0) return { lacks };
  const plain = javaScriptProgram(files, program.entry, ast, program.resolutions);
  const javaScript = system ? joinSystem(plain, system) : plain;
  const page = pageUse(ast);
  if (page) joinPage(javaScript, page);
  const runsLater = names(ast, RUNS_LATER);
  const isEnteredAgain = runsLater && !isCommand;
  // The exports for the host go into a program without a bridge itself, which makes a module of a script: a module may
  // await at its top level, and the top-level bindings of a script that another file runs have no storage.
  const hasBridgeEntry = page !== undefined || bridged;
  const entry = hasBridgeEntry
    ? addBridge(javaScript, targets, ast, { isCommand, callsMain, more: page ? PAGE_ENTRY : "" })
    : javaScript.entry;
  if (isEnteredAgain || (hasBridgeEntry && (runsLater || names(ast, QUEUES_JOBS)))) addJobsExports(javaScript, entry);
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
      hostServices: true,
    },
    (place) => (isBridgeFile(place.file) ? {} : javaScript.locate(place)),
  );
  const own: CompileResult = {
    ...result,
    errors: [
      ...errors,
      ...lost.map(({ name }) =>
        entryRow(program.entry, `The IR path does not export '${name}', only functions that carry data.`, "warning"),
      ),
      ...result.errors.map((error) => javaScript.locate(error)),
      ...unsupportedWarnings(result, program.entry),
    ],
    // The bridge adds a statement and exports of its own.
    hasMain: callsMain || targets.some(({ exportName }) => exportName === "main"),
    hasTopLevelStatements: ast.sourceFiles.some(runsAtStart),
    dts: generateDts({ sourceFile: ast.entryFile }, { asyncFunctions: { has: (name) => isAsync(ast, name) } }),
  };
  return applyOptimize(own, options, ast.entryFile);
}
