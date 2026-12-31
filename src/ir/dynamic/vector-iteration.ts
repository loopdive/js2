// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9562) `for (const element of vector)`, for the module that proves the vector (`source-number-vectors.ts`). */
import type { TypeOracle } from "../../checker/oracle.js";
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/** The name a loop over what `value` holds gives each element, a fresh one each time. */
export function elementNameOf(value: ts.Expression): ts.Identifier | undefined {
  const iterated = outermostParenthesized(value);
  const loop = iterated.parent;
  return ts.isForOfStatement(loop) && loop.expression === iterated ? headNameOf(loop) : undefined;
}

/** What the loop goes over that gives each element the name `name`. */
export function iteratedAs(name: ts.Expression, oracle: TypeOracle): ts.Expression | undefined {
  const declaration = ts.isIdentifier(name) ? oracle.variableDeclarationOf(name) : undefined;
  const loop = declaration?.parent.parent;
  return loop && ts.isForOfStatement(loop) && headNameOf(loop) === declaration.name ? loop.expression : undefined;
}

function headNameOf({ initializer: head, awaitModifier }: ts.ForOfStatement): ts.Identifier | undefined {
  if (awaitModifier || !ts.isVariableDeclarationList(head)) return undefined;
  if (!(head.flags & ts.NodeFlags.BlockScoped) || head.flags & ts.NodeFlags.Using) return undefined;
  const { name } = head.declarations[0]!;
  return ts.isIdentifier(name) ? name : undefined;
}
