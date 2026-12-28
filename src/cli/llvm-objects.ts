// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { openCacheDirectory } from "../cli-cache-directory.js";
import type { ClangTool, LlvmObjects } from "../native/clang.js";
import { llvmObjectStore } from "../native/llvm-objects.js";

/** Only look up a finished LLVM build if today's compiler can be identified. */
export function openLlvmObjects(
  cacheDir: string,
  select: () => ClangTool,
  commandLine: string,
): LlvmObjects | undefined {
  try {
    const tool = select();
    return llvmObjectStore(openCacheDirectory(cacheDir, "llvm", commandLine), tool);
  } catch {
    // When clang is missing the ordinary compile reports it, with the source diagnostic.
    return undefined;
  }
}
