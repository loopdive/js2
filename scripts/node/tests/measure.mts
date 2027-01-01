// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiles and runs one of Node's test files on the Prepared standalone path: its row. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { errorText } from "../../ir-census/pool.mts";
import { refusalOf, trapOf } from "../../ir-census/prepared-outcome.mts";
import { type Entry, PREPARED_JS_OPTIONS, type Toolchain } from "../../ir-census/prepared-toolchain.mts";
import { readThrownValue } from "../../lib/wasm-exn-render.mjs";
import { END, needsRandomHost } from "../lib/commonjs.mts";
import { outputOf, type OutputSink } from "../lib/output.mts";
import { NodeLibrary } from "../lib/lib-source.mts";
import { decodeLibrary } from "../../../src/compiler/program-library.ts";
import { compileModulesOnLibrary, compileOnLibrary } from "../../../tests/helpers/program-on-library.ts";
import { drainAndCaptureNativeStdout } from "../../test262-native-drain.mjs";
import { loadTestGraph, type TestGraph } from "./graph.mts";
import { flagsOf } from "./source-facts.mts";
import { compileNodeLibrary, NODE_SCRIPT_OPTIONS, type StoredLibrary } from "./stored-library.mts";
import { rejectedSources } from "./unverified.mts";
import { type Observation, type Phase, verdictOf } from "./verdict.mts";

type CompileResult = Awaited<ReturnType<Entry["compileMulti"]>>;

interface Refusal {
  readonly refusal: string;
  /** The file of the program the compiler stopped in, where it names one. */
  readonly refusedIn?: string;
}

/** Compiles `test`, on `library` where that has all it needs of Node. */
async function compileProgram(
  tools: Toolchain,
  { script, modules, linked }: TestGraph,
  source: NodeLibrary,
  library: StoredLibrary | undefined,
) {
  const parts = (script ?? modules)?.parts;
  if (parts) {
    const { builtins } = parts;
    const options = { ...PREPARED_JS_OPTIONS, ...NODE_SCRIPT_OPTIONS };
    // A precompiled library cannot be cloned into the script's additional realms.
    if (script && parts.vm) {
      const { files, entryKey, projectResolutions } = script.whole();
      return tools.entry.compileMulti(files, entryKey, {
        ...options,
        scriptGoal: false,
        moduleGoal: true,
        projectResolutions,
      });
    }
    const cached = library && builtins.every((id) => library.builtins.has(id)) ? library.compiled : undefined;
    if (modules || cached || needsRandomHost(source, parts)) {
      const compiled = cached ?? decodeLibrary(await compileNodeLibrary(source, builtins));
      if (modules) {
        const { files, entryKey, projectResolutions } = modules.onLibrary();
        // A throw during ES evaluation escapes before the launcher can print its ending.
        return compileModulesOnLibrary(files, entryKey, compiled, {
          ...options,
          projectResolutions,
          exceptionKindExport: true,
        });
      }
      return compileOnLibrary(script!.onLibrary(), compiled, options);
    }
  }
  const program = linked ?? script!.whole();
  return tools.entry.compileMulti(program.files, program.entryKey, {
    ...PREPARED_JS_OPTIONS,
    projectResolutions: program.projectResolutions,
  });
}

/** The compile of `test`: its result, or why there is none. */
async function compileTest(
  tools: Toolchain,
  test: TestGraph,
  source: NodeLibrary,
  library: StoredLibrary | undefined,
): Promise<CompileResult | Refusal> {
  let result: CompileResult;
  try {
    result = await compileProgram(tools, test, source, library);
  } catch (error) {
    return { refusal: `compiler crash: ${errorText(error)}` };
  }
  if (tools.entry.requiredPreparedEmission(result) && result.success) return result;
  return {
    refusal: refusalOf(tools.entry, result).detail ?? "refused without a detail",
    refusedIn: result.errors.find((error) => error.severity === "error")?.file,
  };
}

/** What the program threw or trapped with, or undefined when it and its microtasks returned; its lines go to `lines`. */
function runTest(tools: Toolchain, result: CompileResult, lines: string[]): string | undefined {
  let instance: WebAssembly.Instance | undefined;
  try {
    instance = tools.runtime.instantiatePreparedArtifact(result).instance;
    (instance.exports.__module_init as (() => void) | undefined)?.();
    const drainError = drainAndCaptureNativeStdout(instance.exports, (line: string) => lines.push(line));
    if (drainError) throw drainError;
    return undefined;
  } catch (error) {
    const { abort } = trapOf(tools.entry, result, instance, error);
    return abort ? `aborted: ${abort.detail}` : readThrownValue(error, { instance }).text;
  }
}

/** Only a clean end can confirm a skip. A missing end or a reported error takes precedence. */
export function endingOf(lines: readonly string[], output?: OutputSink): Pick<Observation, "ending" | "skipped"> {
  const stdout: Buffer[] = [];
  let end: string | undefined;
  let skipped: string | undefined;
  for (const line of lines) {
    const record = outputOf(line);
    if (record) {
      if (record.fd === 1) stdout.push(record.bytes);
      output?.(record.fd, record.bytes);
    } else if (line.startsWith(END)) end = line;
    else if (line.startsWith("1..0 # Skipped")) skipped ??= line;
  }
  if (end === undefined) return { ending: "the program did not come to its end" };
  const ending = JSON.parse(end.slice(END.length)) as string | null;
  if (ending !== null) return { ending };
  // A TAP plan can span writes. Only the launcher's own line may certify completion.
  if (!skipped && stdout.length)
    skipped = Buffer.concat(stdout)
      .toString()
      .split(/\r?\n/)
      .find((line) => line.startsWith("1..0 # Skipped"));
  return { skipped };
}

/**
 * The row of `file` of the Node checkout at `checkout`; `enter` is told what the measurement is about to do. `library`
 * holds Node's modules, compiled.
 */
export async function measureFile(
  tools: Toolchain,
  checkout: string,
  file: string,
  enter: (phase: Phase) => void,
  library?: StoredLibrary,
  output?: OutputSink,
): Promise<object> {
  const path = join(checkout, "test", file);
  const flags = flagsOf(readFileSync(path, "utf8"));
  const source = new NodeLibrary(checkout);
  const test = loadTestGraph(path, checkout, source);
  const { missingModules, sources, unverified } = test;
  // Both entry kinds report conditional requests at the end of the program.
  const launched = test.script ?? test.modules;
  const conditionalModules = launched ? [] : test.conditionalModules;
  const row = (observed: Omit<Observation, "missingModules" | "conditionalModules">): object => ({
    file,
    ...verdictOf({ missingModules, conditionalModules, ...observed }),
    missingModules,
    conditionalModules,
    unverified: observed.unverified,
    flags,
  });
  // The verdict is known, and a script would be compiled without the library, which takes over ten minutes.
  if (missingModules.length + conditionalModules.length > 0) return row({ unverified });
  enter("compile");
  const started = performance.now();
  const compiled = await compileTest(tools, test, source, library);
  const compileMs = Math.round(performance.now() - started);
  if ("refusal" in compiled) return { ...row({ refusal: compiled.refusal, unverified }), ...compiled, compileMs };
  enter("run");
  const lines: string[] = [];
  const thrown = runTest(tools, compiled, lines);
  if (thrown !== undefined) return { ...row({ thrown, unverified }), compileMs };
  const ending = launched ? endingOf(lines, output) : {};
  return { ...row({ ...ending, unverified: [...unverified, ...rejectedSources(sources)] }), compileMs };
}
