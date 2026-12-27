// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What names code uses, and code with parts of it replaced. */
import { namesIn } from "../../names.js";
import type { Expression, Node, Statement } from "../../syntax.js";

/** All names in `code` that it does not bind itself: a comprehension binds its targets, other statements do not count. */
export function usedNames(code: unknown, names = new Set<string>()): ReadonlySet<string> {
  if (typeof code !== "object" || code === null) return names;
  if (Array.isArray(code)) {
    for (const each of code) usedNames(each, names);
    return names;
  }
  const node = code as Expression;
  if (node.kind === "name") names.add(node.name);
  else if (node.kind === "comprehension") {
    const own = new Set(node.clauses.flatMap(({ target }) => namesIn(target)));
    for (const name of usedNames(Object.values(node))) if (!own.has(name)) names.add(name);
  } else for (const [field, each] of Object.entries(node)) if (!TYPES.has(field)) usedNames(each, names);
  return names;
}

/** The fields with annotations, whose names are none that the code reads. */
const TYPES: ReadonlySet<string> = new Set(["annotation", "returns", "position"]);

type NodeOf<K> = Extract<Expression | Statement, { readonly kind: K }>;

/** All expressions and statements of one kind in `code`, wherever they stand. */
export function nodesOf<K extends (Expression | Statement)["kind"]>(
  code: unknown,
  ...kinds: readonly K[]
): NodeOf<K>[] {
  if (typeof code !== "object" || code === null) return [];
  const inside = Object.values(code).flatMap((each) => nodesOf(each, ...kinds));
  return "position" in code && kinds.includes((code as { kind?: K }).kind!) ? [code as NodeOf<K>, ...inside] : inside;
}

/** `statements` with what `replace` answers for each of them, the inner ones first; `isInLoop`: in a loop among them. */
export function rewritten(
  statements: readonly Statement[],
  replace: (statement: Statement, isInLoop: boolean) => readonly Statement[],
  isInLoop = false,
): readonly Statement[] {
  const inside = (body: readonly Statement[], isLoop = false) => rewritten(body, replace, isInLoop || isLoop);
  return statements.flatMap((statement) => {
    switch (statement.kind) {
      case "if":
        return replace(
          { ...statement, then: inside(statement.then), otherwise: inside(statement.otherwise) },
          isInLoop,
        );
      case "for":
      case "while":
        return replace(
          { ...statement, body: inside(statement.body, true), otherwise: inside(statement.otherwise) },
          isInLoop,
        );
      case "with":
        return replace({ ...statement, body: inside(statement.body) }, isInLoop);
      case "try": {
        const { body, handlers, otherwise, last } = statement;
        const changed = {
          body: inside(body),
          handlers: handlers.map((handler) => ({ ...handler, body: inside(handler.body) })),
          otherwise: inside(otherwise),
          last: inside(last),
        };
        return replace({ ...statement, ...changed }, isInLoop);
      }
      default:
        return replace(statement, isInLoop);
    }
  });
}

/** For code that stands nowhere in the session. */
export const START: Node = { position: { line: 1, column: 1 } };

export const nameNode = (name: string, { position }: Node): Expression => ({ kind: "name", name, position });
