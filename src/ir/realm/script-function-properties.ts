// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8897) A Script's function declarations whose binding is their property of the global object
 * (CreateGlobalFunctionBinding, §9.1.1.4.18): the ones the program may reach by a name beside the object
 * (`verify(this, "f")`, `globalThis.f = g`) or in the body of a `with (globalThis)`, and (#9369, #9603) all of them
 * where the program reads every value of the object (`Object.defineProperties(o, this)`, `JSON.stringify(this)`,
 * `{...this}`). Module-init's prologue makes the function object and stores it there
 * (`emitFunctionDeclarationValues`); every reference of the name reads the property.
 *
 * Any other function keeps its direct calls. An access that reaches its key all the same aborts, since the realm's key
 * table states the key without a value (`declared-global-keys.ts`).
 */
import { isDeclaredGlobally } from "../../shared/script-global-names.js";
import { ts } from "../../ts-api.js";
import { declarationsStoreInto } from "../modules/module-binding-script-var.js";
import { functionsAloneInBinding } from "../modules/script-function-bindings.js";
import { argumentKeys, memberKey, namesBesideGlobalObject, withBodyNames } from "./global-names-by-key.js";
import { excludedGlobalKey } from "./script-var-properties.js";

/** The arguments of a built-in whose every enumerable value it reads: from the first position up to the second. */
const VALUE_ARGUMENTS: ReadonlyMap<string, readonly [from: number, end?: number]> = new Map([
  ["JSON.stringify", [0, 1]],
  ["Object.assign", [1]],
  ["Object.create", [1, 2]],
  ["Object.defineProperties", [1, 2]],
  ["Object.entries", [0, 1]],
  ["Object.values", [0, 1]],
]);

/** The objects whose every enumerable value `node` reads: a call's arguments or an object literal's spread. */
function objectsReadWhole(node: ts.Node): readonly ts.Expression[] {
  if (ts.isSpreadAssignment(node)) return [node.expression];
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return [];
  const { expression, name } = node.expression;
  const range = ts.isIdentifier(expression) && VALUE_ARGUMENTS.get(`${expression.text}.${name.text}`);
  return range ? node.arguments.slice(...range) : [];
}

export function scriptFunctionProperties(
  checker: ts.TypeChecker,
  script: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): ReadonlySet<ts.FunctionDeclaration> {
  const functions = new Map(
    [...functionsAloneInBinding(script)].filter(
      ([name, declaration]) =>
        isDeclaredGlobally(script, name) && !excludedGlobalKey(name) && !declarationsStoreInto(declaration.name!),
    ),
  );
  if (functions.size === 0) return new Set();
  const names = [...functions.keys()];
  const allNames = (node: ts.Node) => ({ keys: names, objects: objectsReadWhole(node) });
  const rules = [argumentKeys, memberKey, withBodyNames, allNames];
  const reached = namesBesideGlobalObject(checker, sources, functions, ...rules);
  return new Set([...reached].map((name) => functions.get(name)!));
}
