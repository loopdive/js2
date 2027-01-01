// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { withJsHost } from "../runtime/platform/embedder/js-host.js";
import { joinJsHost } from "./js-host.js";
import { planIntl } from "./direct-intl.js";
import { joinDirectDom } from "./direct-dom.js";
/**
 * (#8980) The package's way into the Prepared whole-program path, behind `compile`.
 *
 * That path compiles JavaScript and exports number functions. So TypeScript loses its types here, after the checker has
 * read what the exports take and return, and the value bridge (`value-bridge-handles.ts`) carries everything else.
 */
import { SHARED_BYTES_CAPABILITY } from "../shared/contracts/shared-bytes.js";
import { analyzeMultiSource, type MultiTypedAST } from "../checker/index.js";
import { planFixedWidthTypes } from "../checker/fixed-width-types.js";
import { misplacedDecorators, olderDecoratorErrors } from "../checker/older-decorators.js";
import { normalizeMultiFileName, type ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { llvmObjects } from "./build-store.js";
import { applyOptimize, diagnosticSeverity, sourceFailsCompileGates, sourceFailsToParse } from "../compiler.js";
import type { CompileError, CompileOptions, CompileResult, ImportIntent } from "../index.js";
import { isValueBridgeFile, VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { isWasiVersion, wasiFormat } from "../wasi/contracts/wasi-version.js";
import { isWasiCommand, linearMemoryOf, rejectRemovedOptions, requestedCompileTarget } from "../target-profile.js";
import {
  compileMulti,
  linearResult,
  requiredPreparedPerformanceReport,
  type Test262CompileOptions,
} from "../test262/test262-prepared-entry.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { isNodeLibraryFile } from "../node/contracts/node-library-files.js";
import { nodeLocation, virtualFilename } from "../shared/contracts/virtual-filename.js";
import { privateFileError } from "../node/library/private-files.js";
import { withNodeModules } from "../node/library/with-node-modules.js";
import { withReactor, type WasiReactor } from "../compiler/joined-reactor.js";
import { asksForEngine, withEngine } from "../compiler/joined-engine.js";
import { runTimeCode } from "../compiler/run-time-code-library.js";
import { loadTypescriptPackage } from "../frontend/typescript-package.js";
import { ts } from "../ts-api.js";
import { OPTIMIZER_WARNING } from "../shared/contracts/optimizer-warning.js";
import {
  type BridgedExport,
  callableExports,
  isIdentifierName,
  takesOnlyNumbers,
  type ExportTypes,
} from "../value-bridge-exports.js";
import type { KernelImage } from "../frontend/python/staged/kernel-code.js";
import { missingLanguages } from "../compiler/intl-library.js";
import { missesLibraryName } from "../compiler/realm-library-supply.js";
import { GLOBAL_LIBRARIES, RUNS_LATER } from "../compiler/global-libraries.js";
import { handleBridge, JOBS_EXPORTS, QUEUES_JOBS } from "../value-bridge-handles.js";
import { relocateSourceMap, type SourceMapV3 } from "../emit/sourcemap.js";
import { defineText, type FileOrigin, type FileOrigins, type Locate, locateIn, placeToThrow } from "./edited-text.js";
import { withPythonModules } from "../compiler/python-modules.js";
import { isPythonFile } from "../compiler/python-files.js";
import { isTypeScriptName, javaScriptProgram, type JavaScriptProgram, runsAtStart } from "./javascript-program.js";
import { joinPage, type PageUse, pageUse } from "./page-program.js";
import { failResult, generateDts, generateImportsHelper } from "../compiler/output.js";
import { commandSource } from "../node/commonjs/cjs-command.js";
import { packageOfFile } from "../resolve/module-specifiers.js";
import { sourceEarlyErrors } from "../compiler/prepared-pipeline-boundary.js";
import { startsWithMain } from "../wasi/command-main.js";
import { exportTypes } from "./export-types.js";
import { type CommandLibraries, isMetInNode, programNeeds } from "./program-needs.js";
import {
  forwardedOptions,
  OLDER_COMPILER,
  type Lack,
  refusedOptions,
  unsupported,
  unsupportedInPackage,
} from "./options.js";
import { declaredFlow, foundTypes } from "../ir/functions/found-types.js";
import { requestedOptimization } from "../optimize.js";
import { NODE_COMMAND_LIBRARY } from "../node/node-image.js";
import { getApproxSourceLocation } from "../compiler/validation.js";
import { optimizedLibrary, storedLibrary } from "./compiled-library-store.js";
import {
  compileOnStoredImage,
  imageFor,
  onCommandLibrary,
  type OnImage,
  type QuickCompile,
} from "./on-stored-image.js";
import { compileLinked, partsBaseFor } from "./linked-packages.js";
import type { ProgramFiles } from "./module-graph.js";
import { answerOf, type ThreadAnswer } from "./part-compile.js";
import { joinSystem, missesSystem, providedModule, systemUse } from "../wasi/system-program.js";
import { lockdownLibrary, provideSes } from "./ses-package.js";
import type { ThreadedSource } from "../node/worker-programs.js";
import { compileWithThreads, type ThreadPart } from "../node/threaded-program.js";
import { watchedPreparation } from "./watched-command.js";
import { openWholeFileFunction } from "./whole-file-function.js";
import { joinWebgpu, missesWebgpu, webgpuUse } from "./webgpu-program.js";

export interface IrPathProgram {
  /** Independent, already resolved Worker entries by the guest's spelling. */
  readonly workerFiles?: {
    readonly source: ThreadedSource;
    readonly paths: Readonly<Record<string, string>>;
    readonly programs: Readonly<Record<string, IrPathProgram>>;
  };
  /** The command inherits a Node -e launch record instead of a script path. */
  readonly evaluation?: { readonly module: boolean; readonly main: boolean };
  readonly wasiReactor?: WasiReactor;
  readonly guestFiles?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** The import edges of a package graph that was resolved on disk. */
  readonly resolutions?: ProjectModuleResolutions;
}

function entryRow(file: string, message: string, severity: "error" | "warning"): CompileError {
  return { message, line: 1, column: 1, severity, file };
}

const isTypeScriptSource = ({ fileName }: ts.SourceFile): boolean => isTypeScriptName(fileName);

function placeIn(source: ts.SourceFile, position: number) {
  const { line, character } = source.getLineAndCharacterOfPosition(position);
  return { line: line + 1, column: character + 1, file: source.fileName };
}

/** The checker indexes sources by normalized path. Never let a later spelling replace an earlier file. */
function duplicateSource(files: IrPathProgram["files"]): string | undefined {
  const seen = new Map<string, string>();
  for (const name of Object.keys(files)) {
    const key = normalizeMultiFileName(name);
    const prior = seen.get(key);
    if (prior !== undefined) {
      const [a, b] = [prior, name].sort();
      return `The input paths '${a}' and '${b}' refer to the same module.`;
    }
    seen.set(key, name);
  }
  return undefined;
}

/** What the caller asked for and this path does not have. */
function requestLacks({ files, entry }: IrPathProgram, options: CompileOptions): Lack[] {
  const reasons: string[] = [];
  const target = requestedCompileTarget(options);
  if (
    options.jsStringBuiltins &&
    (options.besideNative || (isWasiCommand(options) && (options.besideLinear || target === "linear")))
  )
    reasons.push("'jsStringBuiltins' with linear memory");
  const filesError = privateFileError(options.privateFs);
  if (filesError) reasons.push(filesError);
  if (options.privateFs && isWasiCommand(options)) reasons.push("'privateFs' in a WASI command");
  if (options.threads && (target !== "linear" || isWasiCommand(options)))
    reasons.push("'threads' for anything but linear memory in a JavaScript engine");
  if (Object.keys(files).some((name) => name.endsWith(".cts"))) reasons.push(".cts files");
  if (Object.entries(files).some(([name, text]) => isValueBridgeFile(name) || text.includes(VALUE_BRIDGE_PREFIX))) {
    reasons.push(`names with '${VALUE_BRIDGE_PREFIX}'`);
  }
  if (options.packageLink === "static" && options.libraryLink && options.libraryLink !== "static") {
    reasons.push(`'packageLink' with 'libraryLink: "${options.libraryLink}"'`);
  }
  if (options.besideLinear && target !== "standalone" && target !== "wasi")
    reasons.push(`'besideLinear' with target "${target}"`);
  if (options.besideNative && target !== "wasi") reasons.push(`'besideNative' with target "${target}"`);
  if (options.optimizer) reasons.push(...optimizerLacks(options, target));
  if (options.webgpu && !isWasiCommand(options) && !isPythonFile(entry)) {
    reasons.push("'webgpu' for anything but a WASI command or a Python program");
  }
  return [...refusedOptions(options), ...reasons.map((what) => ({ what }))];
}

/** Whoever asks for LLVM gets it for the whole program or is told why not, never a program without it. */
function optimizerLacks(options: CompileOptions, target: string): string[] {
  const { optimizer, sourceMap } = options;
  return [
    ...(optimizer === "llvm" ? [] : [`the optimizer '${optimizer}', only 'llvm'`]),
    ...(target === "linear" ? [] : [`'optimizer' with target "${target}", only with target "linear"`]),
    ...(requestedOptimization(options) ? [] : ["'optimizer' in a build without optimizers"]),
    ...(sourceMap ? ["'optimizer' with a source map"] : []),
  ];
}

/**
 * TypeScript's errors in the sources `judged` names, those of types only with `checkTypes` (#9870), as a compile grades
 * them. A name that only the checker misses is none: `setImmediate` is Node's, but here, and the `libraries` of a
 * command bring `process` and WebGPU.
 */
function checkerErrors(
  { diagnostics, syntacticDiagnostics, checker }: MultiTypedAST,
  judged: (source: ts.SourceFile) => boolean,
  { checkTypes }: CompileOptions,
  libraries: CommandLibraries,
): CompileError[] {
  const { system, webgpu } = libraries;
  const isServed = (diagnostic: ts.Diagnostic): boolean =>
    missesLibraryName(GLOBAL_LIBRARIES, diagnostic) ||
    (system !== undefined && missesSystem(diagnostic)) ||
    (webgpu !== undefined && missesWebgpu(diagnostic));
  return (checkTypes ? diagnostics : syntacticDiagnostics)
    .filter(({ file, category }) => file && category === ts.DiagnosticCategory.Error && judged(file))
    .filter((diagnostic) => !isServed(diagnostic))
    .map((diagnostic) => errorOf(diagnostic, diagnosticSeverity(diagnostic, checker)));
}

const errorOf = (
  { file, start = 0, messageText, code }: ts.Diagnostic,
  severity: CompileError["severity"],
): CompileError => ({
  ...placeIn(file!, start),
  message: ts.flattenDiagnosticMessageText(messageText, "\n"),
  severity,
  code,
});

/** Whether the checker found `error` in the JavaScript form of a TypeScript source, whose own types it has judged. */
const judgesLostTypes = ({ code, file }: CompileError): boolean =>
  typeof code === "number" && file !== undefined && isTypeScriptName(file);

/** Whether the program is one text of the user's own: a graph of files, or a file of a project, can be a package's. */
const isLoneText = ({ files, resolutions }: IrPathProgram): boolean => !resolutions && Object.keys(files).length === 1;

/**
 * (#9363) The errors of a program that is no JavaScript, or undefined. The gates: the syntax of each source, and with
 * `checkTypes` (#9870) TypeScript's types. (#9929) CommonJS, which may be any JavaScript file of a graph that is no
 * Module, may return at its top level.
 */
function sourceErrors(
  ast: MultiTypedAST,
  program: IrPathProgram,
  options: CompileOptions,
  libraries: CommandLibraries,
): CompileError[] | undefined {
  const isLone = isLoneText(program);
  // TypeScript takes every `.cjs` file for a Module.
  const isCommonJs = (source: ts.SourceFile): boolean =>
    !isLone && isInJavaScriptFile(source) && (source.fileName.endsWith(".cjs") || !ts.isExternalModule(source));
  const fails = (source: ts.SourceFile): boolean =>
    options.checkTypes && isTypeScriptSource(source)
      ? sourceFailsCompileGates(source, ast, options)
      : sourceFailsToParse(source, ast, options, isCommonJs(source));
  const judged = (source: ts.SourceFile): boolean => isTypeScriptSource(source) || isInJavaScriptFile(source);
  const failed = new Set(ast.sourceFiles.filter((source) => judged(source) && fails(source)));
  if (failed.size === 0) return undefined;
  const reported = (source: ts.SourceFile): boolean => failed.has(source) || isTypeScriptSource(source);
  const early = ast.sourceFiles
    .filter(reported)
    .flatMap((source) =>
      sourceEarlyErrors(source, options, isCommonJs(source)).map((error) => ({ ...error, file: source.fileName })),
    );
  return [...checkerErrors(ast, reported, options, libraries), ...early];
}

/** A WASI host shares numbers only with a command, as the direct path's commands do. */
const hasBridge = (options: CompileOptions): boolean => options.hostBridge !== "off" && !isWasiCommand(options);

/** The program's callable exports, under names of their own; without the bridge only those that take numbers. */
function programExports(
  { entryFile, checker }: MultiTypedAST,
  types: ExportTypes,
  options: CompileOptions,
): BridgedExport[] {
  const isJavaScript = !isTypeScriptName(entryFile.fileName);
  const targets = callableExports(entryFile, checker, isJavaScript, undefined, types).map((target, index) => ({
    ...target,
    localName: `${VALUE_BRIDGE_PREFIX}e${index}`,
  }));
  if (hasBridge(options)) return targets;
  // Nothing carries another value to JavaScript there, nor says that a number is missing.
  return targets.filter(takesOnlyNumbers).map((target) => ({ ...target, mayAnswerOther: false, mayBeAbsent: false }));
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
  functions: readonly ts.Symbol[],
  joined: { readonly page?: ReadonlySet<string>; readonly library?: readonly string[] },
  libraries: CommandLibraries,
): Lack[] {
  const exports = functions.map((symbol) => ({
    what: isIdentifierName(symbol.name)
      ? `the export '${symbol.name}', which takes or returns more than data,`
      : `the export name '${symbol.name}', which is no identifier,`,
    at: declarationOf(symbol, ast),
  }));
  return [...programNeeds(ast, joined, libraries), ...exports];
}

/** The host's functions that tell no time: only `runtime/platform/still-time.ts` asks the first two. */
const TELL_NO_TIME: ReadonlySet<ImportIntent["type"]> = new Set(["date_now", "wake_after", "random_bits"]);

/**
 * (#9503) An error for every other function of the host that the program calls: `performance` of a page tells the time.
 * (#10122) So does a number that another thread counts up.
 */
function tellsTime({ imports, capabilityRequirements = [] }: CompileResult, entry: string): CompileError[] {
  const used = imports
    .filter(({ intent }) => !TELL_NO_TIME.has(intent.type))
    .map(({ intent, name }) => (intent.type === "page_exchange" ? "a page" : `'${name}' of its host`));
  if (capabilityRequirements.some(({ id }) => id === SHARED_BYTES_CAPABILITY)) used.push("memory of other threads");
  return used.map((what) =>
    entryRow(entry, `'hideTime' forbids this program, which uses ${what}: that could tell it the time.`, "error"),
  );
}

/** Whether the program's own code has the word. */
const names = ({ sourceFiles }: MultiTypedAST, word: RegExp): boolean =>
  sourceFiles.some(({ isDeclarationFile, text }) => !isDeclarationFile && word.test(text));

/** By these names Node's library asks js2 to run something later (`bindings/timers.js`, `bindings/task_queue.js`). */
const NODE_RUNS_LATER = /\bglobalThis\.setTimeout\b|\bwaitAsync\b/;

/** Whether the program may leave its host something to run later. */
const mayRunLater = ({ sourceFiles }: MultiTypedAST): boolean =>
  sourceFiles.some(
    ({ fileName, isDeclarationFile, text }) =>
      !isDeclarationFile && (isNodeLibraryFile(fileName) ? NODE_RUNS_LATER : RUNS_LATER).test(text),
  );

/**
 * Joins the value bridge to the program and answers the new entry, which ends with `more`. `queues`: whether the program
 * may queue jobs by such a word.
 */
function addBridge(
  program: JavaScriptProgram,
  targets: readonly BridgedExport[],
  queues: (word: RegExp) => boolean,
  { callsMain, more }: { readonly callsMain: boolean; readonly more: string },
  options: CompileOptions,
  component?: import("../component-model/wrap.js").ComponentPlan["bridge"],
): { entry: string; scalarSignatures: CompileResult["exportSignatures"] } {
  const directory = program.entry.slice(0, program.entry.lastIndexOf("/") + 1);
  const linear = requestedCompileTarget(options) === "linear";
  const { bridge, entry, scalarSignatures } = handleBridge(
    targets,
    { program: `./${program.entry.slice(directory.length)}`, bridge: `./${VALUE_BRIDGE_PREFIX}values.js` },
    queues,
    options.jsStringBuiltins ? (linear ? "linearMailbox" : "mailbox") : linear ? "memory" : "packs",
    callsMain,
    component,
  );
  if (component?.declarations) program.files[program.entry] += "\n" + component.declarations;
  program.files[`${directory}${VALUE_BRIDGE_PREFIX}values.js`] = bridge;
  const file = `${directory}${VALUE_BRIDGE_PREFIX}entry.ts`;
  program.files[file] = entry + more;
  return { entry: file, scalarSignatures };
}

/** A warning for each piece of code that throws because this path cannot compile it. */
function unsupportedWarnings({ unsupportedCode }: ThreadAnswer, entry: string): CompileError[] {
  return unsupportedCode
    .filter(({ kind }) => kind === "code")
    .map(({ file = entry, line = 1, column = 1, reason }) => ({
      message: `This code throws an error when it is reached: js2 does not support it (${reason}). ${OLDER_COMPILER}`,
      line,
      column,
      severity: "warning",
      file,
    }));
}

/** Why Intl may answer in English where the program asks for another language. */
const languageWarnings = ({
  sourceFiles,
}: MultiTypedAST): readonly { readonly at: ts.Node; readonly message: string }[] =>
  missingLanguages(sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile)).map(({ at, tag }) => {
    const message =
      tag === undefined
        ? "This locale is known only at run time: Intl then has English and the languages whose tags are strings of the program"
        : `Intl has no data for the language '${tag}' and uses English`;
    return { at, message: `${message} (docs/cli.md, "Temporal and Intl").` };
  });

/**
 * Whether an image has what the options ask: it holds neither frozen built-ins, guarded keys nor a time that stands
 * still, has no text and one module for RegExp, and leaves a program neither the host's strings, a source map nor WebGPU.
 */
const fitsStoredImage = (options: CompileOptions): boolean =>
  !options.privateFs && // The standalone Node image excludes file modules.
  !options.freezeBuiltIns &&
  !options.guardKeys &&
  !options.hideTime &&
  !options.evaluateStart &&
  !options.jsStringBuiltins &&
  !options.emitWat &&
  !options.sourceMap &&
  !options.webgpu &&
  options.regExpLink !== "separate";

interface DefinedProgram {
  readonly files: Record<string, string>;
  /** The files as the user gave them. */
  readonly origins: FileOrigins;
}

/** The program with the values of `define` in its scripts. */
function definedProgram(files: IrPathProgram["files"], define: CompileOptions["define"]): DefinedProgram {
  const defined = Object.entries(files).map(
    ([file, original]): FileOrigin => ({
      file,
      edited: define && !isPythonFile(file) ? defineText(file, original, define) : undefined,
    }),
  );
  return {
    files: Object.fromEntries(defined.map(({ file, edited }) => [file, edited?.text ?? files[file]!])),
    // `m.py` and `m.py.ts` are one module to the checker. The first one keeps the place, as that program is refused.
    origins: new Map(defined.reverse().map((origin) => [normalizeMultiFileName(origin.file), origin])),
  };
}

/** The source map of the JavaScript form, for the user's files. Code a file got appended has no place in them, nor has a Node module. */
function userSourceMap(json: string, files: IrPathProgram["files"], locate: Locate): string {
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

/** For a program with kernels, whose memory is only complete in the finished module: so it cannot start before. */
async function kernelOptions(
  image: KernelImage,
  { deferTopLevelInit }: CompileOptions,
): Promise<Pick<Test262CompileOptions, "deferTopLevelInit" | "completeModule">> {
  const { startByItself, withKernelImage } = await import("../compiler/kernel-image.js");
  return {
    deferTopLevelInit: true,
    completeModule: (program) => {
      const completed = withKernelImage(program, image);
      if (!deferTopLevelInit) startByItself(completed.module);
      return completed;
    },
  };
}

const WHOLE_ANYWAY =
  "This program is one file: it needs none of js2's compiled libraries, or cannot be on one (docs/cli.md, --library-link).";

/** (#10218) What makes the module larger than its source suggests. */
const HAS_ENGINE =
  "The module contains QuickJS (0.5 MB, and as much of js2's runtime): this eval or Function may get a text that is known only at run time (docs/cli.md, --no-quickjs).";

const STARTS_AT_RUN_TIME =
  "The top-level code still runs at each start: it asks the host for something, throws, never ends or belongs to a WASI command on WasmGC (docs/cli.md, --evaluate-start).";

/** The library beside a program, optimized as the program is. */
async function withOptimizedLibrary(result: CompileResult, options: CompileOptions): Promise<CompileResult> {
  const requested = requestedOptimization(options);
  if (!requested || !result.success || !result.libraryModule) return result;
  const { library, warning } = await optimizedLibrary(result.libraryModule, requested);
  if (warning)
    result.errors.push({
      message: `Library: ${warning}`,
      line: 0,
      column: 0,
      severity: "warning",
      code: OPTIMIZER_WARNING,
    });
  return { ...result, libraryModule: library };
}

function componentFailure(entry: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return failResult([entryRow(entry, "Component Model: " + message, "error")]);
}

/** Finish checking before Prepared builds its own syntax trees. Only source texts, mappings and results cross over. */
async function prepareForIr(
  given: IrPathProgram,
  options: CompileOptions,
  thread: ThreadPart,
  mayBeOnLibrary: boolean,
) {
  rejectRemovedOptions(options);
  const { program: provided, refused: refusedSes, usesSes } = provideSes(given, options);
  const { files, origins } = definedProgram(provided.files, options.define);
  const undefine = locateIn([origins]);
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
  const python = await withPythonModules({ ...provided, files }, options.webgpu ? "webgpu" : undefined);
  if (python.failures.length > 0)
    return failResult(python.failures.map((failure) => undefine({ ...failure, severity: "error" })));
  const target = requestedCompileTarget(options);
  if (python.image && target !== "standalone") {
    const message = `The arrays and clocks of Python's libraries compile for WasmGC only, not for target "${target}"`;
    return failResult([entryRow(given.entry, message, "error")]);
  }
  if (python.withKernels && (options.component || options.wit))
    return failResult([entryRow(given.entry, "Python kernels cannot be packaged as components", "error")]);
  if (python.withKernels) {
    const { compileWithKernels } = await import("../compiler/python-program.js");
    return applyOptimize(compileWithKernels(given.entry, python.withKernels, options), options);
  }
  const isCommand = isWasiCommand(options);
  const fitsImage = !usesSes && !python.image && fitsStoredImage(options);
  // A command has no library beside it.
  const isLinkedInside = options.libraryLink === undefined || options.libraryLink === "static";
  const inLinearMemory = options.target === "linear";
  // The stored command library imports every system call, even ones the 0.3 adapter cannot provide.
  const preview3 = options.wasiVersion && wasiFormat(options.wasiVersion).startsWith("0.3.");
  const mayCommandTakeLibrary = isCommand && !preview3 && fitsImage && isLinkedInside && mayBeOnLibrary;
  const nodeLacks: Lack[] = [];
  const input = python.program;
  const file = input.entry;
  const nodeInput =
    isCommand && (!options.platform || options.platform === "node") && isLoneText(input)
      ? { ...input, files: { [file]: commandSource(file, input.files[file]!) } }
      : input;
  const program = await withNodeModules(nodeInput, {
    unsupported: (what, at) => nodeLacks.push({ what, at }),
    isForNode: options.platform === "node",
    forWorkerFiles: given.workerFiles !== undefined,
    privateFs: options.privateFs,
    provided: isCommand ? (id) => providedModule(id, !!given.evaluation) : undefined,
    compiledLibrary: mayCommandTakeLibrary && !inLinearMemory ? () => storedLibrary(NODE_COMMAND_LIBRARY) : undefined,
  });
  if (nodeLacks.length) return failResult(lackRows(nodeLacks));
  const duplicate = duplicateSource(program.files);
  if (duplicate) return failResult([entryRow(program.entry, duplicate, "error")]);
  if ((options.checkTypes && !options.skipSemanticDiagnostics) || (!isCommand && (options.wit || options.component))) {
    const lacks = await loadTypescriptPackage().catch(({ message }: Error) => message);
    if (lacks) return failResult([entryRow(program.entry, lacks, "error")]);
  }
  const ast = analyzeMultiSource(
    program.files,
    program.entry,
    undefined,
    {
      allowJs: true,
      indexedGlobals: !options.component && !options.wit,
      findTypes: (source, checker) => foundTypes(declaredFlow(source, checker, {}), checker),
      skipSemanticDiagnostics: options.skipSemanticDiagnostics || (options.checkTypes ? "of-javascript" : true),
      platform: options.platform,
      emulateNode: options.emulateNode,
      experimentalDecorators: options.experimentalDecorators,
    },
    program.resolutions,
  );
  const libraries: CommandLibraries = {
    system: isCommand ? systemUse(ast) : undefined,
    webgpu: isCommand && options.webgpu ? webgpuUse(ast) : undefined,
  };
  const refusal = sourceErrors(ast, program, options, libraries);
  if (refusal) return failResult(refusal.map(undefine));
  const typed = ast.sourceFiles.filter(isTypeScriptSource);
  const stores = planFixedWidthTypes(ast.checker, typed);
  const olderDecorators = options.experimentalDecorators === true;
  const refusals = [
    ...stores.refusals,
    ...(olderDecorators ? misplacedDecorators(typed) : olderDecoratorErrors(ast.checker, typed)),
  ];
  if (refusals.length > 0)
    return failResult(refusals.map((row) => undefine(errorOf(row, diagnosticSeverity(row, ast.checker)))));

  const types = exportTypes(ast);
  const isFunction = (symbol: ts.Symbol): boolean => types(symbol).signatures.length > 0;
  const targets = programExports(ast, types, options);
  const callsMain = isCommand && startsWithMain(ast, types);
  // The host gets the functions of a Python program. Its other names, and what a `main` is, mean nothing to it.
  const isPython = isPythonFile(given.entry);
  const lost = isPython ? [] : lostExports(ast, targets).filter(({ name }) => !(callsMain && name === "main"));
  let component: import("../component-model/wrap.js").ComponentPlan | undefined;
  if (options.component || options.wit) {
    try {
      const { planComponent } = await import("../component-model/wrap.js");
      component = planComponent(ast, targets, lost, options);
    } catch (error) {
      return componentFailure(given.entry, error);
    }
  }
  // A module without a function for the outside starts by itself.
  const hasFunctions = targets.length > 0 || callsMain || lost.some(isFunction);
  const library = usesSes ? lockdownLibrary(ast.sourceFiles) : undefined;
  // A command has no page: what it asks of one is an error, not a call that no host answers.
  const { joined: page, warnings }: PageUse = isCommand ? { warnings: [] } : pageUse(ast, options.platform === "web");
  const provides = [
    ...(component?.bridge?.names ?? []),
    ...(library?.library.globals ?? []),
    ...(program.onGlobalObject ?? []),
    ...(given.evaluation?.module === false ? ["__filename", "__dirname"] : []),
  ];
  const joined = { page: page?.globals, library: provides };
  const unbridged = hasBridge(options) ? lost.filter(isFunction) : [];
  const lacks = options.ir ? [] : programLacks(ast, unbridged, joined, libraries);
  const packageOf = ({ at }: Lack): string | undefined => at && packageOfFile(at.getSourceFile().fileName);
  const own = lacks.filter((lack) => packageOf(lack) === undefined);
  // It reads a global of Node and has no answer for the case that there is none. A page would lose what it has.
  if (!isCommand && !page && options.platform === undefined && lacks.some(isMetInNode) && own.every(isMetInNode))
    return compileOne(given, { ...options, platform: "node" }, thread);
  if (own.length > 0) return failResult(lackRows(own));
  const packageWarnings = lacks.map((lack) => ({
    at: lack.at!,
    message: unsupportedInPackage(lack.what, packageOf(lack)!),
  }));
  const canSpecialize =
    (options.directIntl || options.jsHost) &&
    !isCommand &&
    !usesSes &&
    !options.component &&
    !options.wit &&
    !thread.library &&
    !thread.isThread &&
    !isPython &&
    !options.hideTime &&
    !options.sourceMap &&
    !options.freezeBuiltIns &&
    !options.guardKeys &&
    !stores.edits.size &&
    isLoneText(program);
  const intl = canSpecialize && options.directIntl ? planIntl(ast) : undefined;
  const edits = intl ? new Map([[ast.entryFile, intl.edits]]) : stores.edits;
  const plain = javaScriptProgram(program.files, program.entry, ast, edits, {
    resolutions: program.resolutions,
    olderDecorators,
  });
  const { system, webgpu } = libraries;
  const javaScript = system ? joinSystem(plain, system, !!given.evaluation) : plain;
  intl?.join(javaScript);
  if (webgpu) joinWebgpu(javaScript, webgpu);
  const directPage =
    options.directDom &&
    page &&
    !usesSes &&
    !options.component &&
    !options.wit &&
    !options.sourceMap &&
    !thread.library &&
    !python.image &&
    !options.webgpu
      ? joinDirectDom(javaScript, page, options.domBatching ?? true, options.domCommandBuffer === true)
      : undefined;
  const script = isLoneText(program) && !isPython ? ast.entryFile : undefined;
  const hostProgram =
    canSpecialize &&
    options.jsHost &&
    !directPage &&
    !intl &&
    !options.webgpu &&
    !options.besideNative &&
    !options.besideLinear &&
    (!options.platform || options.platform === "web") &&
    !options.strictNoHostImports &&
    !options.threads &&
    !options.regExpLink
      ? joinJsHost(javaScript)
      : undefined;
  const more =
    page && !directPage && !hostProgram ? joinPage(javaScript, page, !!intl || options.jsStringBuiltins, script) : "";
  const runsLater = mayRunLater(ast);
  // The exports for the host go into a program without a bridge itself, which makes a module of a script: a module may
  // await at its top level, and the top-level bindings of a script that another file runs have no storage.
  const hasBridgeEntry = !hostProgram && (page !== undefined || (hasFunctions && ts.isExternalModule(ast.entryFile)));
  // Behind a bridge the program is a module, so a Script keeps its goal only without one.
  const opened = openWholeFileFunction(javaScript.files[javaScript.entry]!, hasBridgeEntry);
  if (opened) javaScript.files[javaScript.entry] = opened.text;
  const evals = isPython ? undefined : await runTimeCode(ast.sourceFiles, options.runtimeEvalProvider !== false);
  const queues = (word: RegExp): boolean => evals?.engine !== undefined || names(ast, word);
  const { entry, scalarSignatures } = hasBridgeEntry
    ? addBridge(
        javaScript,
        targets,
        queues,
        { callsMain, more },
        intl ? { ...options, jsStringBuiltins: true } : options,
        component?.bridge,
      )
    : { entry: javaScript.entry, scalarSignatures: undefined };
  const exportsJobs = hasBridgeEntry ? runsLater || queues(QUEUES_JOBS) : runsLater && !isCommand;
  const fitsNone = !!hostProgram || !!intl || !fitsImage || page !== undefined;
  const linksLibrary = options.linksLibrary && mayCommandTakeLibrary && inLinearMemory;
  const takesImage = !fitsNone && (linksLibrary || !(isCommand || inLinearMemory));
  const image = takesImage ? imageFor(ast, options.libraryLink, linksLibrary) : undefined;
  // QuickJS and its library stand beside a whole program, not beside its parts.
  const isLinked = options.packageLink === "static" && !fitsNone && !isCommand && !evals;
  const diagnostics = [
    ...checkerErrors(ast, isTypeScriptSource, options, libraries).map(undefine),
    ...lost.map((symbol) => ({
      ...entryRow(
        program.entry,
        `js2 does not export '${symbol.name}', only functions that carry data. ${OLDER_COMPILER}`,
        "warning",
      ),
      ...placeOf(declarationOf(symbol, ast)),
    })),
  ];
  const laterWarnings = [...packageWarnings, ...warnings, ...(intl ? [] : languageWarnings(ast))].map(
    ({ at, message }) => ({
      ...entryRow(program.entry, message, "warning"),
      ...placeOf(at),
    }),
  );
  return {
    javaScript,
    entry,
    component: component?.finish,
    originalEntry: program.entry,
    directPage,
    hostProgram,
    intlReceivers: intl?.kinds,
    checkedFile: ast.entryFile.fileName,
    scalarSignatures,
    anchor: getApproxSourceLocation(ast.entryFile),
    lone: isLoneText(program),
    globalNames: opened?.globalNames,
    joinSources: python.joinSources?.(plain.nameOf),
    kernels: python.image,
    hasBridgeEntry,
    exportsJobs,
    library,
    texts: evals && {
      library: evals.library,
      engine: evals.engine,
      warning: { ...entryRow(program.entry, HAS_ENGINE, "warning"), ...placeOf(evals.at) },
    },
    image,
    partsBase: isLinked ? partsBaseFor(ast) : undefined,
    nameOf: plain.nameOf,
    onCompiledLibrary: program.onCompiledLibrary,
    forms: [plain.origins, origins],
    undefine,
    diagnostics,
    laterWarnings,
    // The bridge adds a statement and exports of its own.
    hasMain: callsMain || (!isPython && targets.some(({ exportName }) => exportName === "main")),
    hasTopLevelStatements: ast.sourceFiles.some(runsAtStart),
    dts: generateDts({ sourceFile: ast.entryFile, checker: ast.checker }, { targets, types }),
  };
}

/**
 * The program compiled on the IR path, or an error for each thing it asks for and this path lacks. Who names the path
 * (`ir: true`) gets the program without what only parts of it need: that code throws when it is reached.
 */
export async function compileOnIrPath(given: IrPathProgram, options: CompileOptions): Promise<CompileResult> {
  const { wasiVersion } = options;
  if (wasiVersion === undefined) return compileWithThreads(given, options, compileOne);
  if (!isWasiVersion(wasiVersion))
    return componentFailure(given.entry, `Unknown WASI version '${wasiVersion}' (expected 0.1, 0.2, 0.3 or latest)`);
  if (!isWasiCommand(options)) return componentFailure(given.entry, "wasiVersion requires a WASI command");
  const component = wasiFormat(wasiVersion) !== "0.1";
  if (!component && (options.component || options.wit))
    return componentFailure(given.entry, "WASI 0.1 is a core module and cannot provide a component or WIT");
  if (component && options.component === false)
    return componentFailure(given.entry, "WASI 0.2 and 0.3 require a component");
  return compileWithThreads(given, { ...options, component: options.component ?? component }, compileOne);
}

/** The API and generated helper both see the original Boolean slots of the bridge's numeric entry. */
function bridgeMetadata(result: CompileResult, signatures: CompileResult["exportSignatures"]) {
  if (!signatures || !result.success || !result.adapterManifest) return;
  const exportSignatures = Object.freeze({ ...result.adapterManifest.exportSignatures, ...signatures });
  const adapterManifest = Object.freeze({ ...result.adapterManifest, exportSignatures });
  return {
    exportSignatures,
    adapterManifest,
    importsHelper:
      result.importsHelper && generateImportsHelper(adapterManifest, !!result.regExpModule, result.libraryModule?.name),
  };
}

// Keep the CLI's registration in the same lazy module as compileOnIrPath. A separate
// entry for watched-command would split the shared compiler even on single-file builds.
export { storeCommandGraph } from "./watched-command.js";

export type CommandPreparation = typeof prepareForIr;
const prepareCommand = watchedPreparation(prepareForIr, (files) => {
  const { origins } = definedProgram(files, undefined);
  return locateIn([origins]);
});

/**
 * `mayBeOnLibrary`: whether a command can take Node's modules from the compiled library, whose programs share no bytes
 * with others.
 */
async function compileOne(
  given: IrPathProgram,
  options: CompileOptions,
  thread: ThreadPart,
  mayBeOnLibrary = !thread.library && !thread.isThread,
): Promise<CompileResult> {
  const reactor = given.wasiReactor;
  if (reactor && options.target !== "wasi")
    return failResult([entryRow(given.entry, "A C reactor needs a WASI command", "error")]);
  const plan = await prepareCommand(given, options, thread, mayBeOnLibrary && !reactor);
  if ("success" in plan) return plan;
  const { javaScript, entry, forms, undefine, texts, hostProgram } = plan;
  const engine = texts?.engine;
  let hasEngine = false;
  const locate = locateIn(forms);
  const wholeProgram = (waits = plan.exportsJobs): ProgramFiles => ({
    files: { ...javaScript.files, [entry]: javaScript.files[entry]! + (waits ? JOBS_EXPORTS : "") },
    entry,
    resolutions: javaScript.resolutions,
  });
  const nodeCommand = isWasiCommand(options) && options.platform === "node";
  const guestFiles =
    given.guestFiles || options.privateFs
      ? Object.fromEntries(
          Object.keys(given.files).flatMap((name) => {
            const guest = given.guestFiles ? given.guestFiles[name] : virtualFilename(name);
            if (!guest) return [];
            const entry = name === given.entry;
            const location = nodeCommand
              ? nodeLocation(guest, entry && (given.evaluation?.main ?? true), entry && !!given.evaluation?.module)
              : guest;
            return [[plan.nameOf(name), location] as const];
          }),
        )
      : undefined;
  const compileOptions = ({ resolutions }: ProgramFiles): Test262CompileOptions => ({
    allowJs: true,
    enforceJsEarlyErrors: plan.lone,
    ...forwardedOptions(options),
    guestFiles,
    // The types of TypeScript are judged above.
    skipSemanticDiagnostics: true,
    ...(resolutions ? { projectResolutions: resolutions } : {}),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    ...(plan.globalNames && { globalNames: plan.globalNames }),
    joinSources: plan.joinSources,
    unsupportedCode: "throw",
    exceptionKindExport: !hostProgram,
    ...(hostProgram && {
      completeModule: (module) => ({ module: withJsHost(module, hostProgram, !!options.deferTopLevelInit) }),
    }),
    performanceReport: options.performanceReport ?? true,
    hostServices: true,
    directPage: plan.directPage,
    intlReceivers: plan.intlReceivers,
    jsStringBuiltins: !!plan.intlReceivers || (options.jsStringBuiltins && !isWasiCommand(options)),
    isThread: thread.isThread,
    // The bridge to JavaScript carries texts in another way for linear memory, so the two programs differ.
    besideLinear: (options.besideLinear || options.besideNative) && !(plan.hasBridgeEntry && hasBridge(options)),
  });
  const compileWith = async ({ files, waits, realmLibraries = [], ...onImage }: OnImage) => {
    const compiled = wholeProgram(waits || plan.exportsJobs);
    const all: Test262CompileOptions = {
      ...compileOptions(compiled),
      ...(plan.kernels && (await kernelOptions(plan.kernels, options))),
      ...((engine || reactor) && {
        completeModule: (module) => {
          const linked = reactor ? withReactor(module, reactor) : module;
          if (!engine || !asksForEngine(linked)) return reactor ? { module: linked } : undefined;
          hasEngine = true;
          return { module: withEngine(linked, engine, !!reactor) };
        },
      }),
      realmLibraries: [
        ...realmLibraries,
        ...[plan.library, thread.library, texts?.library].flatMap((library) => library ?? []),
      ],
      ...onImage,
    };
    return compileMulti({ ...compiled.files, ...files }, compiled.entry, all, placeToThrow(forms));
  };
  const command = plan.onCompiledLibrary && (await compileWith(onCommandLibrary(plan.onCompiledLibrary)));
  if (command?.success === false) {
    // The modules it has now are the whole ones. Without the library it gets only what it uses of them.
    const compiled = await compileOne(given, options, thread, false);
    if (!compiled.success) return compiled;
    const warning = undefine(entryRow(plan.originalEntry, command.errors[0]!.message, "warning"));
    return { ...compiled, errors: [...compiled.errors, warning] };
  }
  // The types of a program in JavaScript say nothing, and those of its TypeScript are judged above.
  const warningsOf = (result: ThreadAnswer): CompileError[] => [
    ...result.errors
      .filter(({ code }) => !result.success || code === undefined)
      .map(locate)
      .filter((row) => !judgesLostTypes(row)),
    ...unsupportedWarnings(result, plan.originalEntry),
  ];
  const compileWhole = async (): Promise<QuickCompile> =>
    command
      ? { result: command, warnings: [] }
      : compileOnStoredImage(plan.checkedFile, entry, plan.image, compileWith);
  const {
    result,
    warnings: libraryWarnings,
    linked,
    nativeLibrary,
  } = options.packageLink === "static"
    ? await compileLinked(plan.checkedFile, plan.partsBase, {
        program: wholeProgram(),
        inLinearMemory: options.target === "linear",
        // What stands in the texts of the user moves the places that warnings and errors name.
        settings: ({ files, cutFrom }) =>
          JSON.stringify([
            forwardedOptions(options),
            guestFiles,
            Object.entries(given.files).filter(([name, text]) => {
              const compiled = plan.nameOf(name);
              return cutFrom.includes(compiled) || (compiled in files && files[compiled] !== text);
            }),
          ]),
        options: compileOptions,
        forms,
        warningsOf,
        compileWhole,
      })
    : await compileWhole();
  const isWhole = options.libraryLink === "dynamic" && result.success && !result.libraryModule;
  const wholeWarnings = isWhole ? [entryRow(given.entry, WHOLE_ANYWAY, "warning")] : [];
  const staysAtStart = options.evaluateStart && result.hasTopLevelStatements && !result.startedWhileCompiling;
  if (staysAtStart) wholeWarnings.push(entryRow(given.entry, STARTS_AT_RUN_TIME, "warning"));
  const forbidden = options.hideTime ? tellsTime(result, given.entry) : [];
  if (forbidden.length > 0) return failResult(forbidden);
  // The results can be edited independently.
  const forResult = (rows: CompileError[]) =>
    options.besideLinear || options.besideNative ? rows.map((row) => ({ ...row })) : rows;
  const present = (result: CompileResult): CompileResult => ({
    ...result,
    ...bridgeMetadata(result, plan.scalarSignatures),
    ...(nativeLibrary && { nativeLibrary }),
    ...(linked && { binary: linked.binary, programPart: undefined }),
    sourceMap: result.sourceMap && userSourceMap(result.sourceMap, given.files, locate),
    errors: [
      ...forResult(plan.diagnostics),
      ...[...libraryWarnings, ...wholeWarnings].map(undefine),
      ...(linked?.warnings ?? warningsOf(answerOf(result))),
      ...forResult([...(texts && hasEngine ? [texts.warning] : []), ...plan.laterWarnings]),
    ],
    hasMain: plan.hasMain,
    hasTopLevelStatements: plan.hasTopLevelStatements,
    performanceReport: requiredPreparedPerformanceReport(result),
    dts: plan.dts,
  });
  // The optimizer may tell equal types of functions apart where it has the whole program. The engine's calls through its
  // table make it do that, in a form that only engines with garbage collection read.
  const optimized = (result: CompileResult, own: CompileOptions): Promise<CompileResult> =>
    // The library's functions that a program lacks end in `unreachable`, which wasm-opt would believe.
    nativeLibrary
      ? Promise.resolve(present(result))
      : applyOptimize(present(result), own, plan.anchor, !(hasEngine && own.target === "linear"), llvmObjects());
  const compiled = await withOptimizedLibrary(await optimized(result, options), options);
  if (!compiled.success) return compiled;
  if (plan.component) {
    try {
      return { ...compiled, ...(await plan.component(compiled.binary)) };
    } catch (error) {
      return componentFailure(given.entry, error);
    }
  }
  let optimizedLinear: Promise<CompileResult> | undefined;
  const linearProgram = async (laneWidth: CompileOptions["laneWidth"]): Promise<CompileResult> => {
    const own = { ...options, ...linearMemoryOf(options), laneWidth, besideLinear: false, besideNative: false };
    // The result of a linked program is that of its last part.
    const shared = linked ? undefined : linearResult(result, laneWidth);
    if (!shared) return compileOne(given, own, thread);
    // Both programs start from this one module, and wide lanes are no matter of the optimizer.
    return (optimizedLinear ??= optimized(shared, own));
  };
  return {
    ...compiled,
    ...(options.besideLinear && { linear: await linearProgram(options.laneWidth) }),
    ...(options.besideNative && { native: await linearProgram("open") }),
  };
}
