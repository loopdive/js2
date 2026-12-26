// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a small module of js2's own is enough for a program, or Node's has to stand in its place. */
import { ts } from "../ts-api.js";
import { isMemberName } from "./module-names.js";

/** What the environment has of one of Node's modules by itself. */
export interface ProvidedModule {
  readonly members: ReadonlySet<string>;
  /** Of the members that are objects: what these have. {@link ITERATION} stands for `for await`. */
  readonly objects?: Readonly<Record<string, ReadonlySet<string>>>;
}

export const ITERATION = "for await";

/** What the expression `value` is asked for, or undefined where it is handed on. */
function askedOf(value: ts.Expression): string | undefined {
  const { parent } = value;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === value) return parent.name.text;
  return ts.isForOfStatement(parent) && parent.awaitModifier && parent.expression === value ? ITERATION : undefined;
}

/**
 * Whether `source` asks more of what it calls by one of `names` than `members`. Scopes are not told apart. A name that
 * the source gives to such an object comes to `names`.
 */
function asksMore(source: ts.SourceFile, names: Set<string>, members: ReadonlySet<string>): boolean {
  const follow = (name: ts.Node): boolean => {
    if (!ts.isIdentifier(name)) return true;
    return !names.has(name.text) && asksMore(source, names.add(name.text), members);
  };
  const visit = (node: ts.Node): boolean => {
    if (!ts.isIdentifier(node) || !names.has(node.text)) return ts.forEachChild(node, visit) ?? false;
    const { parent } = node;
    if (ts.isImportSpecifier(parent) || ts.isBindingElement(parent))
      return parent.propertyName === node && follow(parent.name);
    const isRead = ts.isPropertyAccessExpression(parent) && parent.name === node;
    // `{ stdout: … }` is another object's.
    if (!isRead && isMemberName(node)) return false;
    const value = isRead ? parent : node;
    const asked = askedOf(value);
    if (asked !== undefined) return !members.has(asked);
    const holder = value.parent;
    // `const out = process.stdout`
    return !ts.isVariableDeclaration(holder) || (holder.initializer === value && follow(holder.name));
  };
  return visit(source);
}

/** Whether `own` has all that `source` takes, which are the `members` of the module. */
export const suffices = (own: ProvidedModule, members: ReadonlySet<string> | "all", source: ts.SourceFile): boolean =>
  members !== "all" &&
  [...members].every((name) => {
    const object = own.objects?.[name];
    return own.members.has(name) && (object === undefined || !asksMore(source, new Set([name]), object));
  });
