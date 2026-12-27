// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10063) Gives a module the annotations that it leaves out, from what its code does with the values. A wrong guess is a
 * refusal and no wrong answer: the typed translation checks all of them, and JavaScript's values are checked at the border.
 */
import type { Definition, FunctionDefinition, Statement } from "../syntax.js";
import { Flow, returnsValue, type Untold } from "./flow.js";
import { type FunctionTerms, ModuleTerms } from "./module-terms.js";
import { Rules } from "./rules.js";
import { annotationOf } from "./terms.js";

/** `foreign`: what the module imports from files in other languages. What no code tells stays without an annotation. */
export const annotated = (statements: readonly Statement[], foreign: readonly Definition[]): readonly Statement[] =>
  inferred(statements, foreign).statements;

/** The same with the types that were found for its functions and classes. */
export function inferred(
  statements: readonly Statement[],
  foreign: readonly Definition[],
): { readonly statements: readonly Statement[]; readonly module: ModuleTerms } {
  const rules = new Rules();
  const module = new ModuleTerms(statements, foreign, rules);
  const untold: Untold[] = [];
  const functions = [
    ...module.functions.values(),
    ...[...module.classes.values()].flatMap(({ methods }) => [...methods.values()]),
  ].filter(({ definition }) => !definition.foreign);
  new Flow(module, rules, untold).statements(statements);
  for (const owner of functions) new Flow(module, rules, untold, owner).statements(owner.definition.body);
  rules.solve();

  const edits = new Map<object, object>();
  for (const { statement, type } of untold) {
    const annotation = annotationOf(type, statement);
    if (annotation) edits.set(statement, { annotation });
  }
  for (const owner of functions) signatureOf(owner, edits);
  return { statements: edited(statements, edits), module };
}

function signatureOf({ definition, parameters, returns }: FunctionTerms, edits: Map<object, object>): void {
  definition.parameters.forEach((parameter, index) => {
    const annotation = parameter.annotation || parameter.rest ? undefined : annotationOf(parameters[index]!, parameter);
    if (annotation) edits.set(parameter, { annotation });
  });
  const result = definition.returns ? undefined : resultOf(definition, returns);
  if (result) edits.set(definition, { returns: result });
}

function resultOf(definition: FunctionDefinition, returns: FunctionTerms["returns"]): FunctionDefinition["returns"] {
  const { isGenerator, position } = definition;
  if (!isGenerator) return returnsValue(definition) ? annotationOf(returns, definition) : undefined;
  const element = annotationOf(returns, definition);
  return element && { kind: "quoted", type: { kind: "iterator", name: "Iterator", element, position }, position };
}

/** `node` with the fields that `edits` gives to nodes in it. What does not change stays the same object. */
export function edited<T>(node: T, edits: ReadonlyMap<object, object>): T {
  if (typeof node !== "object" || node === null) return node;
  if (Array.isArray(node)) {
    const elements = node.map((each) => edited(each, edits));
    return elements.some((each, index) => each !== node[index]) ? (elements as T) : node;
  }
  const changes = Object.entries(node).flatMap(([name, value]) => {
    const changed = edited(value, edits);
    return changed === value ? [] : [[name, changed]];
  });
  const own = edits.get(node);
  return own || changes.length ? { ...node, ...Object.fromEntries(changes), ...own } : node;
}
