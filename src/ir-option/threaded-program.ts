// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) A command that starts others on threads of their own: each of them is compiled by itself, and the finished
 * module of the command holds them (`compiler/worker-programs.ts`).
 */
import type { SourceSupply } from "../compiler/realm-library-supply.js";
import { threadedProgram, withPrograms, withThreadlessModule } from "../compiler/worker-programs.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import { isWasiCommand } from "../target-profile.js";
import type { IrPathProgram } from "./compile.js";

/** What a program has to do with threads. */
export interface ThreadPart {
  /** `node:worker_threads`, for a program that uses it. */
  readonly library?: SourceSupply;
  /** Another program starts it. */
  readonly isThread?: boolean;
}

type CompileOne = (program: IrPathProgram, options: CompileOptions, part: ThreadPart) => Promise<CompileResult>;

const ENTRY = "worker.js";

/** Compiles `given` with `compileOne`, and so the programs that it starts, if it is a command. */
export async function compileWithThreads(
  given: IrPathProgram,
  options: CompileOptions,
  compileOne: CompileOne,
  within: readonly string[] = [],
): Promise<CompileResult> {
  const isThread = within.length > 0;
  if (!isWasiCommand(options)) {
    const files = options.platform === "node" ? withThreadlessModule(given.files) : given.files;
    return compileOne({ ...given, files }, options, { isThread });
  }
  const warnings: CompileError[] = [];
  const threaded = await threadedProgram<CompileResult>(
    given.files,
    within,
    async (text, inner, file) => {
      const program = file ? given.workerFiles!.programs[text]! : { files: { [ENTRY]: text }, entry: ENTRY };
      const result = await compileWithThreads(program, { ...options, fileName: undefined }, compileOne, inner);
      // Its lines are those of the text, whose place in the program is not known here.
      const rows = result.errors.map(
        (row): CompileError => ({ ...row, message: `In the program of a Worker: ${row.message}`, severity: "warning" }),
      );
      warnings.push(...rows);
      return result.success ? result : { failure: rows[0]?.message ?? "The program of a Worker does not compile" };
    },
    given.workerFiles,
  );
  if (!threaded) return compileOne(given, options, { isThread });
  const { files, library, programs, unknown } = threaded;
  for (const place of unknown)
    warnings.push({
      ...place,
      message:
        "js2 cannot tell which program this Worker runs, so starting it throws. Give it constant eval text or a linked project path.",
      severity: "warning",
    });
  const result = await compileOne({ ...given, files }, options, { library, isThread });
  const joined = withThreads(result, programs);
  return { ...joined, errors: [...joined.errors, ...warnings] };
}

/** `result` with the programs that it starts, also in the modules beside it. Each of them has the same ones beside it. */
function withThreads(result: CompileResult, programs: readonly CompileResult[]): CompileResult {
  const failed = [result, ...programs].find(({ success }) => !success);
  if (failed) return failed;
  const beside = (name: "linear" | "native") =>
    result[name] && {
      [name]: withThreads(
        result[name],
        programs.map((program) => program[name]!),
      ),
    };
  const binaries = programs.map(({ binary }) => binary);
  return { ...result, binary: withPrograms(result.binary, binaries), ...beside("linear"), ...beside("native") };
}
