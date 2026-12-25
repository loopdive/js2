// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8897) A Script's function declarations whose binding is their property of the global object
 * (CreateGlobalFunctionBinding, §9.1.1.4.18): the ones the program may reach by a name beside the object
 * (`verify(this, "f")`, `globalThis.f = g`) or in the body of a `with (globalThis)`, and (#9369) all of them where the
 * object holds the descriptors of a define (`Object.defineProperties(o, this)`). Module-init's prologue makes the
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

/** The descriptors that `Object.defineProperties(o, d)` or `Object.create(p, d)` reads by every key of the object `d`. */
function describingObject(node: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const { expression, name } = node.expression;
  return ts.isIdentifier(expression) && expression.text === "Object" && /^(create|defineProperties)$/.test(name.text)
    ? node.arguments[1]
    : undefined;
}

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
  const allNames = (node: ts.Node) => {
    const object = describingObject(node);
    return object && { keys: names, objects: [object] };
  };
  const rules = [argumentKeys, memberKey, withBodyNames, allNames];
  const reached = namesBesideGlobalObject(checker, sources, functions, ...rules);
  return new Set([...reached].map((name) => functions.get(name)!));
}
