// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9336) The module `test262/deferred-modules.ts` adds to a program that defers a module: it evaluates the deferred
 * modules when code first asks for their exports, and startup runs it before every other source. Its `import.evaluate("m")`,
 * which no other source may write, runs the body of one module once, without its requests, and answers its namespace
 * object. The n-th such call belongs to the module whose deferred namespace object is the n-th `deferredNamespaceName`.
 */
export const DEFERRED_MODULES_FILE = "js2-deferred-modules.js";

/** The name of that module in the program that starts with the file `entry`: beside it. */
export const deferredModulesFile = (entry: string): string => entry.replace(/[^/]*$/, DEFERRED_MODULES_FILE);

export const isDeferredModulesFile = (fileName: string): boolean =>
  fileName === DEFERRED_MODULES_FILE || fileName.endsWith(`/${DEFERRED_MODULES_FILE}`);

export const deferredNamespaceName = (index: number): string => `namespace${index}`;
