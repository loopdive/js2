// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8897) A Script's function declarations whose binding is their property of the global object
 * (CreateGlobalFunctionBinding, §9.1.1.4.18): the ones the program may reach by a name beside the object
 * (`verify(this, "f")`, `globalThis.f = g`) or in the body of a `with (globalThis)`, and (#9369) all of them where an
 * `Object` static reads every enumerable property of the object (`Object.keys(this)`). Module-init's prologue makes the
 * function object and stores it there (`emitFunctionDeclarationValues`); every reference of the name reads the property.
 *
 * Any other function keeps its direct calls. An access that reaches its key all the same aborts, since the realm's key
 * table states the key without a value (`declared-global-keys.ts`).
 */
import { ts } from "../../ts-api.js";
import { declarationsStoreInto } from "../modules/module-binding-script-var.js";
import { functionsAloneInBinding } from "../modules/script-function-bindings.js";
import { argumentKeys, memberKey, namesBesideGlobalObject, withBodyNames } from "./global-names-by-key.js";
import { excludedGlobalKey } from "./script-var-properties.js";

/** The `Object` statics that read every enumerable own property of an argument. */
const ENUMERATING_OBJECT_STATICS: ReadonlySet<string> = new Set(["create", "defineProperties", "keys"]);
const enumeratesArguments = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ENUMERATING_OBJECT_STATICS.has(node.expression.name.text);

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
  const names = [...functions.keys()];
  const enumerated = (node: ts.Node) =>
    enumeratesArguments(node) ? { keys: names, objects: node.arguments } : undefined;
  const rules = [argumentKeys, memberKey, withBodyNames, enumerated];
  const reached = namesBesideGlobalObject(checker, sources, functions, ...rules);
  return new Set([...reached].map((name) => functions.get(name)!));
}
