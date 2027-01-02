// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python checks assignment expressions before executing any branch. A comprehension
 * has its own loop targets but assigns names in the nearest enclosing regular scope. */
import { invalid } from "./diagnostics.js";
import { namesIn } from "./names.js";
import type { Expression, Statement } from "./syntax.js";

interface Context {
  readonly inClass?: boolean;
  readonly iterable?: boolean;
  readonly loops?: ReadonlySet<string>;
  readonly writes?: Set<string>;
}

export function checkAssignments(part: unknown, context: Context = {}): void {
  if (!part || typeof part !== "object") return;
  const node = part as Expression | Statement;
  const visit = (child: unknown) => checkAssignments(child, context);
  switch (node.kind) {
    case "class":
    case "function":
    case "lambda":
      for (const [key, value] of Object.entries(node)) {
        if (key === "body") checkAssignments(value, { inClass: node.kind === "class", iterable: context.iterable });
        else visit(value);
      }
      return;
    case "named": {
      if (context.iterable)
        invalid("assignment expression cannot be used in a comprehension iterable expression", node);
      const name = node.target.name;
      if (context.loops?.has(name))
        invalid(
          `assignment expression cannot rebind comprehension iteration variable '${node.spelling ?? name}'`,
          node,
        );
      if (context.loops && context.inClass)
        invalid("assignment expression within a comprehension cannot be used in a class body", node);
      context.writes?.add(name);
      visit(node.value);
      return;
    }
    case "comprehension": {
      const loops = new Set(context.loops);
      const writes = new Set<string>();
      const inner = { ...context, loops, writes };
      for (const clause of node.clauses) {
        checkAssignments(clause.iterable, { ...context, iterable: true });
        for (const name of namesIn(clause.target)) {
          if (writes.has(name))
            invalid(`comprehension inner loop cannot rebind assignment expression target '${name}'`, clause.target);
          loops.add(name);
        }
        checkAssignments(clause.target, inner);
        checkAssignments(clause.conditions, inner);
      }
      checkAssignments(node.key, inner);
      checkAssignments(node.element, inner);
      return;
    }
    default:
      for (const child of Object.values(part)) visit(child);
  }
}
