// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { writeFileSync } from "node:fs";
import type { ClangTool } from "./clang.js";
import { compileUnit } from "./compile-tasks.js";

/** Only native commands launch a second compiler. The browser also imports the shared clang helpers. */
export function compileRuntime(tool: ClangTool, source: string, text: string): Promise<void> {
  writeFileSync(source, text);
  return compileUnit(tool.compiler, [...tool.flags, source, "-o", source + ".o"]);
}
