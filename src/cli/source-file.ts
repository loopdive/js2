// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * (#10158) Where the file is that the compiler calls `name` in the program of the file `entry`: it names files from the
 * directory of the entry. The name itself where it stands for no file, as that of a library.
 */
export function sourceFilePath(name: string, entry: string): string {
  const path = resolve(dirname(entry), name);
  return existsSync(path) ? path : name;
}
