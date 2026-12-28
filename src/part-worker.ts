// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10212) A thread of `cli-part-threads.ts`: it compiles one part of a program and answers it. */
import { parentPort, workerData } from "node:worker_threads";
import { openFunctionStore } from "./cli-function-store.js";
import { openLibraryStore } from "./cli-library-store.js";
import type { ThreadStart } from "./cli-part-threads.js";
import { useFunctionStore } from "./ir/function-objects/function-stage.js";
import { useLibraryStore } from "./ir-option/compiled-library-store.js";
import { answerJob } from "./ir-option/part-compile.js";

async function compileGivenPart({ job, caches }: ThreadStart): Promise<void> {
  useLibraryStore(openLibraryStore(caches.libraries));
  if (caches.functions) useFunctionStore(openFunctionStore(caches.functions));
  parentPort!.postMessage(await answerJob(job));
}

void compileGivenPart(workerData);
