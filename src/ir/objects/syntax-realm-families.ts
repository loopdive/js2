// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm families a program holds because of its syntax, without naming a built-in of theirs. */
import { isAsyncFunction, suspendsAtAwait } from "../async/generator-selection.js";
import type { RealmFamily } from "../program/builtin-prototype-keys.js";
import { isImportCall } from "../modules/dynamic-imports.js";
import { isImportMeta } from "../modules/module-state-homes.js";
import { ts } from "../../ts-api.js";

const COROUTINE: readonly RealmFamily[] = ["generator", "function", "promise", "asyncFunction"];

/**
 * (#8333) An async function's body is a coroutine, a generator frame, and its call answers a promise; (#8722) so is a
 * module that awaits, whose evaluation fails with an Error if it never settles. (#8844) An `import()` answers a promise,
 * and rejects it with an Error of its own; `import.meta` is an object without a prototype.
 */
export function syntaxRealmFamilies(node: ts.Node): readonly RealmFamily[] {
  if (ts.isSourceFile(node)) return suspendsAtAwait(node) ? ["error", ...COROUTINE] : [];
  if (isImportMeta(node)) return ["object", "function"];
  if (isImportCall(node)) return ["promise", "function", "error"];
  return isAsyncFunction(node) ? COROUTINE : [];
}
