// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ts } from "../../ts-api.js";

/**
 * What a name resolves to: the declaration of the one binding it names (for `export default <expression>` its
 * statement, which holds the `*default*` binding; (#8162) for a module's namespace (`export * as ns`) the module's
 * source file, which holds its `*namespace*` binding), or why it names none. `unmodelled`: a module outside the
 * program, a type (which TypeScript lets an ordinary import name), or a declaration this resolution does not read.
 */
export type ExportResolution = ts.Declaration | "missing" | "ambiguous" | "unmodelled";

export function isResolvedBinding(resolution: ExportResolution): resolution is ts.Declaration {
  return typeof resolution !== "string";
}
