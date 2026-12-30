// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { type ClangTool, clangFailure } from "./clang.js";

/** Only native commands launch a second compiler. The browser also imports the shared clang helpers. */
export function compileRuntime(tool: ClangTool, source: string, text: string): Promise<void> {
  writeFileSync(source, text);
  return new Promise((resolve, reject) => {
    execFile(tool.compiler, [...tool.flags, source, "-o", source + ".o"], (error, _, stderr) => {
      if (error) reject(clangFailure(tool.compiler, stderr || error.message));
      else resolve();
    });
  });
}
