// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9316) Runs a JavaScript file as an engine's command line does: compile it on the IR path, run it, print what it
 * printed, and report an uncaught exception or a syntax error on stderr with exit code 1.
 */
import type { LibraryImage } from "../compiler/library-image.js";
import type { RealmLibrarySupply } from "../compiler/realm-library-supply.js";
import type { CompileResult } from "../index.js";
import type { BuildPreference } from "../shared/contracts/build-preference.js";
import { printedText, thrownKinds, thrownText } from "../shared/contracts/native-output.js";
import {
  compile,
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedFrontendFailure,
  type Test262CompileOptions,
} from "../test262/test262-prepared-entry.js";
import { type ProgramFiles, readProgramFiles } from "./program-files.js";

export interface RunRequest {
  readonly file: string;
  /** The file has the Module goal; otherwise it is a Script. */
  readonly module: boolean;
  /** Globals written in JavaScript that a program gets when it names them, such as `Temporal`. */
  readonly libraries: readonly RealmLibrarySupply[];
  /** (#9482) What a quick build puts a program on. Its code would run slower there, so no other build does. */
  readonly images?: readonly LibraryImage[];
  readonly prefer?: BuildPreference;
  /** (#9354) Ends with a line on stderr that says how long compiling and running took. */
  readonly times?: boolean;
}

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
    emitWat: false,
    moduleGoal: module,
    inferModuleStrictArguments: module,
    scriptGoal: !module,
    importableModules: files.importable,
    realmLibraries: libraries,
    libraryImages: prefer === "quick-build" ? images : undefined,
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

/** The code that ended the program because it could not be compiled; undefined: it ended for another reason. */
function unsupportedCode(error: unknown, result: CompileResult, exports: Exports): string | undefined {
  if (!(error instanceof WebAssembly.RuntimeError)) return undefined;
  const site = (exports.__js_value_unsupported_site as WebAssembly.Global | undefined)?.value as number | undefined;
  const row = site === undefined ? undefined : requiredPreparedAbortSites(result)?.[site];
  if (row) return row.detail;
  const innermost = /at\s+(\S+)\s+\(wasm:\/\//.exec(error.stack ?? "")?.[1];
  return requiredPreparedAbortBodies(result)?.find(({ name }) => name === innermost)?.detail;
}

function uncaught(error: unknown, result: CompileResult, exports: Exports): string {
  const unsupported = unsupportedCode(error, result, exports);
  if (unsupported !== undefined) return `${UNSUPPORTED}${unsupported}`;
  const tag = (exports.__exn_tag ?? exports.__tag) as WebAssembly.Tag | undefined;
  if (!(error instanceof WebAssembly.Exception)) return `Uncaught ${String(error)}`;
  if (!tag || !error.is(tag)) return "Uncaught exception";
  const payload = error.getArg(tag, 0);
  if (payload === null || (typeof payload !== "object" && typeof payload !== "function"))
    return `Uncaught ${String(payload)}`;
  // An error class of the program inherits the name "Error", so its constructor names it.
  const kind = thrownKinds(exports, payload).at(-1) ?? "exception";
  const text = thrownText(exports, payload) ?? kind;
  return text.includes(kind) ? `Uncaught ${text}` : `Uncaught ${kind}: ${text}`;
}

/** Runs the program and answers the exit code. */
export async function runProgram(request: RunRequest, { out, err }: RunOutput): Promise<number> {
  const start = performance.now();
  const result = await compileProgram(readProgramFiles(request.file), request);
  const failure = compileFailure(result);
  if (failure !== undefined) {
    err(`${failure}\n`);
    return 1;
  }
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const compiled = performance.now();
  const { exports } = new WebAssembly.Instance(module, {});
  let exitCode = 0;
  const step = (name: string): void => {
    try {
      (exports[name] as (() => void) | undefined)?.();
    } catch (error) {
      err(`${uncaught(error, result, exports)}\n`);
      exitCode = 1;
    }
  };
  step("__module_init");
  step("__drain_microtasks");
  out(printedText(exports));
  if (request.times) {
    const [compiling, running] = [compiled - start, performance.now() - compiled].map((ms) => ms.toFixed(1));
    err(`js2: compiled in ${compiling} ms, ran in ${running} ms\n`);
  }
  return exitCode;
}
