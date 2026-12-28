// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isPythonFile } from "../../src/compiler/python-files.js";

/** The language that the Monaco editor shows the file in. */
export function fileLanguage(path: string): string {
  if (isPythonFile(path)) return "python";
  if (/\.(?:m?js|cjs|jsx|tsx)$/i.test(path)) return "javascript";
  if (/\.json$/i.test(path)) return "json";
  if (/\.(?:md|markdown|txt|log)$/i.test(path)) return "plaintext";
  return "typescript";
}
