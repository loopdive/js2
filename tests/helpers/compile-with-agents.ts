// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10124) Compiles the script on stdin, a test of test262 behind `agentsOnWorker`, and the scripts of its agents as WASI
 * commands, and writes the module for WasmGC and that for linear memory, serialized.
 */
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { serialize } from "node:v8";
import { threadedProgram, withPrograms } from "../../src/compiler/worker-programs.js";
import { compile, linearResult } from "../../src/test262/test262-prepared-entry.js";

export interface AgentCommands {
  readonly binary: Uint8Array;
  readonly linear: Uint8Array;
}

const FILE = "./test.js";

export async function compileWithAgents(source: string, within: readonly string[] = []): Promise<AgentCommands> {
  const threaded = await threadedProgram({ [FILE]: source }, within, (agent, inner) =>
    compileWithAgents(agent, inner).catch((error) => ({ failure: String(error) })),
  );
  const result = await compile(threaded?.files[FILE] ?? source, {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    target: "standalone",
    besideLinear: true,
    environment: "wasi",
    isThread: within.length > 0,
    fileName: FILE,
    allowJs: true,
    scriptGoal: true,
    skipSemanticDiagnostics: true,
    strictJsSyntax: true,
    enforceJsEarlyErrors: true,
    deferTopLevelInit: true,
    emitWat: false,
    exceptionKindExport: true,
    prefer: "quick-build",
    realmLibraries: threaded && [threaded.library],
  });
  const linear = linearResult(result);
  if (!result.success || !linear?.success) throw new Error((linear ?? result).errors[0]?.message ?? "no program");
  const joined = (binary: Uint8Array, kind: keyof AgentCommands) =>
    threaded
      ? withPrograms(
          binary,
          threaded.programs.map((program) => program[kind]),
        )
      : binary;
  return { binary: joined(result.binary, "binary"), linear: joined(linear.binary, "linear") };
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href)
  process.stdout.write(serialize(await compileWithAgents(await text(process.stdin))), () => process.exit());
