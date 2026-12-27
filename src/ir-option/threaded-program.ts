// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) A command that starts others on threads of their own: each of them is compiled by itself, and the finished
 * module of the command holds them (`compiler/worker-programs.ts`).
 */
import { failResult } from "../compiler/output.js";
import type { SourceSupply } from "../compiler/realm-library-supply.js";
import { threadedSource, withPrograms } from "../compiler/worker-programs.js";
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
  isThread = false,
): Promise<CompileResult> {
  const threaded = isWasiCommand(options) ? threadedSource(given.files) : undefined;
  if (!threaded) return compileOne(given, options, { isThread });
  const programs: Uint8Array[] = [];
  const warnings: CompileError[] = threaded.unknown.map((place) => ({
    ...place,
    message: "js2 cannot tell which program this Worker runs, so starting it throws. Give it a constant text.",
    severity: "warning",
  }));
  for (const text of threaded.texts) {
    const program = { files: { [ENTRY]: text }, entry: ENTRY };
    const { fileName: _, ...own } = options;
    const result = await compileWithThreads(program, own, compileOne, true);
    // Its lines are those of the text, whose place in the program is not known here.
    const rows = result.errors.map((row) => ({ ...row, message: `In the program of a Worker: ${row.message}` }));
    if (!result.success) return failResult(rows);
    warnings.push(...rows);
    programs.push(result.binary);
  }
  const { library } = threaded;
  const result = await compileOne({ ...given, files: threaded.files }, options, { library, isThread });
  if (!result.success) return result;
  return {
    ...result,
    binary: withPrograms(result.binary, programs),
    errors: [...result.errors, ...warnings],
  };
}
