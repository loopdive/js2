// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a program needs the global `URL` of Node's library in place of js2's own, which is smaller. */
import type { NodeImport } from "./module-files.js";
import { globalsAsNeeded } from "./needed-globals.js";

export const URL_MODULE = "url";
export const URL_CLASSES = ["URL", "URLSearchParams"] as const;
const CLASSES: ReadonlySet<string> = new Set(URL_CLASSES);

/**
 * `imports` without the global URL classes where nothing else brings Node's `url` module in: an import, or the global
 * `URLPattern`, which only that module has. Its functions give instances of Node's classes, and
 * the global ones are the same, so that `instanceof` answers alike.
 */
export const withUrlsAsNeeded = <Import extends NodeImport>(imports: readonly Import[]): readonly Import[] =>
  globalsAsNeeded(imports, URL_MODULE, (_globals, isImported) => isImported, CLASSES);
