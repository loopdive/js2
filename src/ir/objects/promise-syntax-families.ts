// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm families a program holds because its syntax answers a promise without naming `Promise`. */
import { isAsyncFunction, suspendsAtAwait } from "../async/generator-selection.js";
import type { RealmFamily } from "../program/builtin-prototype-keys.js";
import { ts } from "../../ts-api.js";

const COROUTINE: readonly RealmFamily[] = ["generator", "function", "promise", "asyncFunction"];

/**
 * (#8333) An async function's body is a coroutine, a generator frame, and its call answers a promise; (#8722) so is a
 * module that awaits, whose evaluation fails with an Error if it never settles.
 */
export function promiseSyntaxFamilies(node: ts.Node): readonly RealmFamily[] {
  if (ts.isSourceFile(node)) return suspendsAtAwait(node) ? ["error", ...COROUTINE] : [];
  return isAsyncFunction(node) ? COROUTINE : [];
}
