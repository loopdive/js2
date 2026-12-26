// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The test262 worker: a process that compiles and runs one row at a time (./test262-row.mjs), for `CompilerPool` and the
 * test262.fyi executor. A process, not a thread: its memory goes back to the system when it ends.
 */
import * as compiler from "./compiler-bundle.mjs";
import { requireTest262CompilerPath } from "./test262-compiler-path.mjs";
import { capturePreparedJobRequest } from "./test262-prepared-request.mjs";
import { compiledSupplies, takesCompiledLibraries } from "./test262-realm-library.mjs";
import { runTest262Row } from "./test262-row.mjs";
import { wholeRealmLibraries } from "./test262-whole-library.mjs";

requireTest262CompilerPath(process.env.TEST262_COMPILER_PATH);

/** (#8759) The compiler has their text. A run may take them as `prewarm-test262-realm-library.mjs` compiled them. */
const realmLibraries = takesCompiledLibraries(process.env.TEST262_REALM_LIBRARY)
  ? compiledSupplies(await wholeRealmLibraries(compiler), compiler.decodeLibrary)
  : [];

/** (#9668) The program of job `id` for linear memory, which the job behind it runs. */
let compiledBeside;
/** Undefined where that job has to compile its program itself. */
function takeCompiledBeside({ compiledWith }) {
  const beside = compiledBeside;
  compiledBeside = undefined;
  return compiledWith !== undefined && beside?.id === compiledWith ? beside.result : undefined;
}

// An async test may leave a rejected promise behind.
process.on("unhandledRejection", () => {});

process.on("message", async (job) => {
  try {
    const request = capturePreparedJobRequest(job);
    if (!request) throw new Error("PREPARED_TRANSPORT_INVALID: a row needs the strict whole-program demand");
    compiler.setPreparedValidation(job.preparedSelfChecks);
    const context = {
      request,
      // What the prewarm compiles is for WasmGC.
      realmLibraries: request.target === "linear" ? [] : realmLibraries,
      workerPid: process.pid,
      compiled: takeCompiledBeside(job),
      keepLinear: (result) => (compiledBeside = { id: job.id, result }),
    };
    process.send(await runTest262Row(compiler, job, context));
  } catch (error) {
    process.send({
      id: job.id,
      status: "compile_error",
      compileMs: 0,
      compilerPathFailureKind: "transport",
      error: error?.message ?? String(error),
    });
  }
});

process.send({ type: "ready", pid: process.pid });
