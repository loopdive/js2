// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9336) The module `test262/deferred-modules.ts` adds to a program that defers a module: it evaluates the deferred
 * modules when code first asks for their exports. An entry that is a module imports it before all others. Its
 * `import.evaluate("m")`, which no other source may write, evaluates a module at once and answers its namespace object,
 * or throws a TypeError where the module cannot be evaluated at once. The n-th such call belongs to the module
 * whose deferred namespace object is the n-th `deferredNamespaceName`.
 */
export const DEFERRED_MODULES_FILE = "js2-deferred-modules.js";

/** The name of that module in the program that starts with the file `entry`: beside it. */
export const deferredModulesFile = (entry: string): string => entry.replace(/[^/]*$/, DEFERRED_MODULES_FILE);

export const isDeferredModulesFile = (fileName: string): boolean =>
  fileName === DEFERRED_MODULES_FILE || fileName.endsWith(`/${DEFERRED_MODULES_FILE}`);

export const deferredNamespaceName = (index: number): string => `namespace${index}`;
