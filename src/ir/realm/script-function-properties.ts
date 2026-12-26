// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8897) A Script's function declarations whose binding is their property of the global object
 * (CreateGlobalFunctionBinding, §9.1.1.4.18): the ones the program may reach by a name beside the object
 * (`verify(this, "f")`, `globalThis.f = g`), in the body of a `with (globalThis)` or (#9603) by a read of every value
 * (`Object.defineProperties(o, this)`). Module-init's prologue makes the function object and stores it there
 * (`emitFunctionDeclarationValues`); every reference of the name reads the property.
 *
 * Any other function keeps its direct calls. An access that reaches its key all the same aborts, since the realm's key
 * table states the key without a value (`declared-global-keys.ts`).
 */
import type { ts } from "../../ts-api.js";
import { declarationsStoreInto } from "../modules/module-binding-script-var.js";
import { functionsAloneInBinding } from "../modules/script-function-bindings.js";
import {
  argumentKeys,
  everyValueRead,
  memberKey,
  namesBesideGlobalObject,
  withBodyNames,
} from "./global-names-by-key.js";
import { excludedGlobalKey } from "./script-var-properties.js";

export function scriptFunctionProperties(
  checker: ts.TypeChecker,
  script: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): ReadonlySet<ts.FunctionDeclaration> {
  const functions = new Map(
    [...functionsAloneInBinding(script)].filter(
      ([name, declaration]) => !excludedGlobalKey(name) && !declarationsStoreInto(declaration.name!),
    ),
  );
  if (functions.size === 0) return new Set();
  const reached = namesBesideGlobalObject(
    checker,
    sources,
    functions,
    argumentKeys,
    memberKey,
    withBodyNames,
    everyValueRead,
  );
  return new Set([...reached].map((name) => functions.get(name)!));
}
