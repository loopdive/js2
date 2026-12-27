// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10212) A thread of `cli-part-threads.ts`: it compiles one part of a program and answers it. */
import { parentPort, workerData } from "node:worker_threads";
import { openLibraryStore } from "./cli-library-store.js";
import type { ThreadStart } from "./cli-part-threads.js";
import { useLibraryStore } from "./ir-option/compiled-library-store.js";
import { answerJob } from "./ir-option/part-compile.js";

const { job, cacheDirectory } = workerData as ThreadStart;
useLibraryStore(openLibraryStore(cacheDirectory));
parentPort!.postMessage(await answerJob(job));
