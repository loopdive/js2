// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The first iterable runs in the enclosing scope. Only after parsing the
 * for clauses do we know whether the element belongs to a generator. */
import { invalidDeclaration, type PythonPosition } from "./diagnostics.js";
import type { Expression, ExpressionOf, Node, Statement } from "./syntax.js";

type Scope = "module" | "function" | "async" | ExpressionOf<"comprehension">;

export function checkAsyncScopes(body: unknown, end: (node: Node) => PythonPosition | undefined): void {
  function asynchronous(scope: Scope): void {
    if (typeof scope !== "string")
      invalidDeclaration("asynchronous comprehension outside of an asynchronous function", scope, scope.end!);
  }
  function visit(part: unknown, scope: Scope): void {
    if (!part || typeof part !== "object") return;
    const node = part as Expression | Statement;
    switch (node.kind) {
      case "await":
        asynchronous(scope);
        if (scope !== "async")
          invalidDeclaration(
            scope === "module" ? "'await' outside function" : "'await' outside async function",
            node,
            end(node)!,
          );
        break;
      case "class":
      case "function":
      case "lambda": {
        const inner =
          node.kind === "class" ? "module" : node.kind === "function" && node.isAsync ? "async" : "function";
        for (const [key, child] of Object.entries(node)) visit(child, key === "body" ? inner : scope);
        return;
      }
      case "comprehension": {
        const inner = node.result === "generator" || scope === "async" ? "async" : node;
        for (const [index, clause] of node.clauses.entries()) {
          visit(clause.iterable, index ? inner : scope);
          if (clause.isAsync) asynchronous(inner);
          visit(clause.conditions, inner);
          visit(clause.target, inner);
        }
        visit(node.key, inner);
        visit(node.element, inner);
        return;
      }
    }
    for (const child of Object.values(part)) visit(child, scope);
  }
  visit(body, "module");
}
