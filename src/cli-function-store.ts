// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) The function store of the command line: a directory with one file per function and stage.

import { openCacheDirectory } from "./cli-cache-directory.js";
import type { FunctionStore } from "./ir/function-objects/function-stage.js";

export function openFunctionStore(cacheDir: string, commandLine?: string): FunctionStore {
  const { read, write } = openCacheDirectory(cacheDir, "functions", commandLine);
  return { read: (question) => read(question)?.toString("utf8"), write };
}
