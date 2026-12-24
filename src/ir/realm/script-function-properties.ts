// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8897) A Script's function declarations whose binding is their property of the global object
 * (CreateGlobalFunctionBinding, §9.1.1.4.18): the ones the program may reach by a name beside the object
 * (`verify(this, "f")`, `globalThis.f = g`) or in the body of a `with (globalThis)`. Module-init's prologue makes the
 * function object and stores it there (`emitFunctionDeclarationValues`); every reference of the name reads the property.
 *
 * Any other function keeps its direct calls. An access that reaches its key all the same aborts, since the realm's key
 * table states the key without a value (`declared-global-keys.ts`).
 */
import { ts } from "../../ts-api.js";
import { moduleInitBindings } from "../modules/module-init-vars.js";
import { declarationsStoreInto } from "../modules/module-binding-script-var.js";
import { liveFunctionDeclaration } from "../modules/script-function-bindings.js";
import { namesBesideGlobalObject, spellsGlobalObject } from "./global-names-by-key.js";
import { excludedGlobalKey } from "./script-var-properties.js";

export function scriptFunctionProperties(
  script: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): ReadonlySet<ts.FunctionDeclaration> {
  const varNames = new Set(
    script.statements
      .flatMap((statement) => moduleInitBindings(statement, "with-for-in-of-heads"))
      .map((bound) => ("name" in bound ? bound.name.text : undefined)),
  );
  const functions = new Map(
    script.statements.flatMap((statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      statement.body &&
      liveFunctionDeclaration(statement) === statement &&
      !varNames.has(statement.name.text) &&
      !excludedGlobalKey(statement.name.text) &&
      !declarationsStoreInto(statement.name)
        ? [[statement.name.text, statement] as const]
        : [],
    ),
  );
  if (functions.size === 0) return new Set();
  const reached = [
    ...namesBesideGlobalObject(sources, { eligible: (name) => functions.has(name), readMembers: true }),
    ...namesUnderGlobalWith(sources),
  ];
  return new Set(reached.flatMap((name) => functions.get(name) ?? []));
}

/** The identifiers in the bodies of the sources' `with (globalThis)` statements. */
function namesUnderGlobalWith(sources: readonly ts.SourceFile[]): readonly string[] {
  const names: string[] = [];
  const visit = (node: ts.Node, under: boolean): void => {
    if (under && ts.isIdentifier(node)) names.push(node.text);
    const enters = ts.isWithStatement(node) && spellsGlobalObject(node.expression);
    ts.forEachChild(node, (child) => visit(child, under || enters));
  };
  for (const source of sources) if (source.text.includes("with")) visit(source, false);
  return names;
}
