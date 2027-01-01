// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10856) The classes around `performance` that Node has as globals, apart from Node's texts, which load later. */

/** The module that has them too, and the global `performance`. */
export const PERF_HOOKS = "perf_hooks";

const PARTS = ["", "Entry", "Mark", "Measure", "Observer", "ObserverEntryList", "ResourceTiming"];
export const PERFORMANCE_CLASSES: readonly string[] = PARTS.map((part) => `Performance${part}`);
