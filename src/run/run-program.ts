// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9316) Runs a JavaScript file as an engine's command line does: compile it on the IR path, run it, print what it
 * printed, and report an uncaught exception or a syntax error on stderr with exit code 1.
 */
import type { LibraryImage } from "../compiler/library-image.js";
import type { RealmLibrarySupply } from "../compiler/realm-library-supply.js";
import { threadedProgram, withPrograms } from "../node/worker-programs.js";
import type { CompileResult } from "../index.js";
import type { BuildPreference } from "../shared/contracts/build-preference.js";
import { printedText, thrownKinds, thrownText } from "../shared/contracts/native-output.js";
import { THROWN_VALUE_EXPORTS, wasmExceptions } from "../shared/contracts/thrown-value-abi.js";
import {
  compile,
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedFrontendFailure,
  type Test262CompileOptions,
} from "../test262/test262-prepared-entry.js";
import { missingModule, type ProgramFiles, readProgramFiles } from "./program-files.js";
import { threadsOf } from "../wasi/host/thread-cluster.js";

/** What to build, as plain data. */
export interface BuildRequest {
  readonly file: string;
  /** The file has the Module goal; otherwise it is a Script. */
  readonly module: boolean;
  readonly prefer?: BuildPreference;
}

/** What was compiled before the program, for its builds to use. */
export interface BuildSupplies {
  /** Globals written in JavaScript that a program gets when it names them, such as `Temporal`. */
  readonly libraries: readonly RealmLibrarySupply[];
  /** (#9482) What a quick build puts a program on. Its code would run slower there, so no other build does. */
  readonly images?: readonly LibraryImage[];
}

export interface RunRequest extends BuildRequest, BuildSupplies {
  /** (#9354) Ends with a line on stderr that says how long compiling and running took. */
  readonly times?: boolean;
}

/** A program that is ready to run, as plain data: the process that runs it need not be the one that compiled it. */
interface BuiltProgram {
  readonly binary: Uint8Array;
  /** Code that could not be compiled and ends the program when it is reached: by its id, and by its function. */
  readonly abortSites: readonly { readonly detail: string }[];
  readonly abortBodies: readonly { readonly name: string; readonly detail: string }[];
}

/** A program, or why there is none. */
export type Build = BuiltProgram | { readonly failure: string };

export interface RunOutput {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

type Exports = Readonly<Record<string, unknown>>;

/** What stands before a reason that is this compiler's and not the program's. */
const UNSUPPORTED = "js2: not supported yet: ";

/** Compiles the program. Every later compile in this process starts with what this one read and built. */
export function compileProgram(
  files: ProgramFiles,
  { module, libraries, images, prefer }: Omit<RunRequest, "file">,
  { asksHost = false, isThread = false } = {},
): Promise<CompileResult> {
  const options: Test262CompileOptions = {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    target: "standalone",
    allowJs: true,
    skipSemanticDiagnostics: true,
    strictJsSyntax: true,
    enforceJsEarlyErrors: true,
    deferTopLevelInit: true,
    exceptionKindExport: true,
    ...(isThread ? { environment: "wasi", isThread } : { hostServices: asksHost }),
    emitWat: false,
    moduleGoal: module,
    inferModuleStrictArguments: module,
    scriptGoal: !module,
    importableModules: files.importable,
    realmLibraries: libraries,
    libraryImages: prefer === "quick-build" && !isThread ? images : undefined,
    prefer,
  };
  return files.linksModules
    ? compileMulti(files.linked, files.entry, options)
    : compile(files.linked[files.entry]!, { ...options, fileName: files.entry });
}

/** Why there is no program to run: an error of its own, or something the compiler lacks. */
function compileFailure(result: CompileResult): string | undefined {
  const errors = result.errors.filter(({ severity }) => severity === "error");
  if (result.success && errors.length === 0) return undefined;
  const prefix = requiredPreparedFrontendFailure(result) ? "SyntaxError: " : UNSUPPORTED;
  const [first] = errors;
  if (!first) return `${prefix}the program does not compile`;
  return `${prefix}${first.message} (${first.file ?? "program"}:${first.line}:${first.column})`;
}

const failsToParse = (result: CompileResult): boolean => {
  const failure = requiredPreparedFrontendFailure(result);
  return failure !== undefined && failure.phase !== "resolution";
};

/** The code that ended the program because it could not be compiled; undefined: it ended for another reason. */
function unsupportedCode(error: unknown, program: BuiltProgram, exports: Exports): string | undefined {
  if (!(error instanceof WebAssembly.RuntimeError)) return undefined;
  const site = (exports.__js_value_unsupported_site as WebAssembly.Global | undefined)?.value as number | undefined;
  const row = site === undefined ? undefined : program.abortSites[site];
  if (row) return row.detail;
  const innermost = /at\s+(\S+)\s+\(wasm:\/\//.exec(error.stack ?? "")?.[1];
  return program.abortBodies.find(({ name }) => name === innermost)?.detail;
}

function uncaught(error: unknown, program: BuiltProgram, exports: Exports): string {
  const unsupported = unsupportedCode(error, program, exports);
  if (unsupported !== undefined) return `${UNSUPPORTED}${unsupported}`;
  const tag = (exports[THROWN_VALUE_EXPORTS.tag] ?? exports.__tag) as object | undefined;
  if (!(error instanceof wasmExceptions().Exception)) return `Uncaught ${String(error)}`;
  if (!tag || !error.is(tag)) return "Uncaught exception";
  const payload = error.getArg(tag, 0);
  if (payload === null || (typeof payload !== "object" && typeof payload !== "function"))
    return `Uncaught ${String(payload)}`;
  // An error class of the program inherits the name "Error", so its constructor names it.
  const kind = thrownKinds(exports, payload).at(-1) ?? "exception";
  const text = thrownText(exports, payload) ?? kind;
  return text.includes(kind) ? `Uncaught ${text}` : `Uncaught ${kind}: ${text}`;
}

export const buildProgram = (request: RunRequest): Promise<Build> =>
  buildFiles(readProgramFiles(request.file, request.module), request);

/** Builds the program of `files` with those that it starts on other threads, which are commands. */
async function buildFiles(files: ProgramFiles, request: RunRequest, within: readonly string[] = []): Promise<Build> {
  const threaded = await threadedProgram(files.linked, within, (text, inner) =>
    buildFiles(loneScript(text), { ...request, module: false }, inner),
  );
  const result = await compileProgram(
    { ...files, linked: threaded?.files ?? files.linked },
    { ...request, libraries: [...request.libraries, ...(threaded ? [threaded.library] : [])] },
    { asksHost: threaded !== undefined, isThread: within.length > 0 },
  );
  const failure = compileFailure(result);
  // A module links after it was parsed, and all it requests was loaded.
  if (files.missing !== undefined && !failsToParse(result)) throw missingModule(files.missing);
  if (failure !== undefined) return { failure };
  const programs = threaded?.programs.map(({ binary }) => binary);
  return {
    binary: programs ? withPrograms(result.binary, programs) : result.binary,
    abortSites: (requiredPreparedAbortSites(result) ?? []).map(({ detail }) => ({ detail })),
    abortBodies: (requiredPreparedAbortBodies(result) ?? []).map(({ name, detail }) => ({ name, detail })),
  };
}

const loneScript = (text: string): ProgramFiles => ({
  entry: "./worker.js",
  linked: { "./worker.js": text },
  importable: {},
  linksModules: false,
});

export interface LoadedProgram {
  readonly module: WebAssembly.Module;
  /** Called after the run. */
  readonly finished?: () => void;
}

export interface RunSteps {
  /** May leave the compiling to another process. */
  readonly build?: (request: RunRequest) => Promise<Build>;
  readonly load?: (binary: Uint8Array) => Promise<LoadedProgram>;
}

const loadProgram = async (binary: Uint8Array): Promise<LoadedProgram> => ({
  module: new WebAssembly.Module(binary as BufferSource),
});

/** Runs the program and answers the exit code. */
export async function runProgram(
  request: RunRequest,
  { out, err }: RunOutput,
  { build = buildProgram, load = loadProgram }: RunSteps = {},
): Promise<number> {
  const start = performance.now();
  const program = await build(request);
  if ("failure" in program) {
    err(`${program.failure}\n`);
    return 1;
  }
  const { module, finished } = await load(program.binary);
  const compiled = performance.now();
  const threads = threadsOf(module);
  const { exports } = new WebAssembly.Instance(module, threads?.imports ?? {});
  let exitCode = 0;
  const step = (name: string): void => {
    try {
      (exports[name] as (() => void) | undefined)?.();
    } catch (error) {
      err(`${uncaught(error, program, exports)}\n`);
      exitCode = 1;
    }
  };
  step("__module_init");
  step("__drain_microtasks");
  out(printedText(exports));
  threads?.end({ exitCode });
  if (request.times) {
    const [compiling, running] = [compiled - start, performance.now() - compiled].map((ms) => ms.toFixed(1));
    err(`js2: compiled in ${compiling} ms, ran in ${running} ms\n`);
  }
  finished?.();
  return exitCode;
}
