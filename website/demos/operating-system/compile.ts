// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) How this page calls js2. */
import { compileMulti } from "../../../src/index.js";
import { originalPath, type Sources } from "./linker.js";

/** Compiles to one module: quickly, or with all that the optimizer finds. */
export async function compileSources({ files, entry }: Sources, isOptimized: boolean): Promise<Uint8Array> {
  const { success, errors, binary } = await compileMulti({ ...files }, entry, {
    allowJs: true,
    target: "standalone",
    platform: "web",
    // Files that are compiled as one share the built-in objects, so none may change them.
    freezeBuiltIns: true,
    guardKeys: true,
    emitWat: false,
    ...(!isOptimized && { prefer: "quick-build" }),
  });
  if (success) return binary;
  const lines = errors
    .filter(({ severity }) => severity === "error")
    .map(({ file, line, message }) => (file ? `${originalPath(file)}:${line} ${message}` : message));
  throw new Error(lines.join("\n"));
}
