// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm families a program holds because of its syntax, without naming a built-in of theirs. */
import {
  isAsyncFunction,
  isAsyncGeneratorFunction,
  isSyncGeneratorFunction,
  suspendsAtAwait,
} from "../async/generator-selection.js";
import type { RealmFamily } from "../program/builtin-prototype-keys.js";
import { isImportCall } from "../modules/dynamic-imports.js";
import { isImportMeta } from "../modules/module-state-homes.js";
import { ts } from "../../ts-api.js";

/** What an async function's call reaches. */
export const ASYNC_FUNCTION_FAMILIES: readonly RealmFamily[] = ["generator", "function", "promise", "asyncFunction"];

/**
 * What evaluating `node` reaches. A coroutine is a generator frame: (#8333) an async function's call answers a promise,
 * and (#8386) an async generator's methods answer promises. (#8844) An `import()` answers a promise, and rejects it with
 * an Error of its own; `import.meta` is an object without a prototype.
 */
export function syntaxRealmFamilies(node: ts.Node): readonly RealmFamily[] {
  if (isSyncGeneratorFunction(node)) return ["generator", "function"];
  if (isAsyncFunction(node)) return ASYNC_FUNCTION_FAMILIES;
  // (#8722) A module that awaits runs as a coroutine too; its evaluation fails with an Error if it never settles.
  if (ts.isSourceFile(node)) return suspendsAtAwait(node) ? [...ASYNC_FUNCTION_FAMILIES, "error"] : [];
  if (isImportMeta(node)) return ["object", "function"];
  if (isImportCall(node)) return ["promise", "function", "error"];
  return isAsyncGeneratorFunction(node) ? ["generator", "function", "promise", "asyncGenerator"] : [];
}
