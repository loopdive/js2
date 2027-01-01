// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a small module of js2's own is enough for a program, or Node's has to stand in its place. */
import { ts } from "../../ts-api.js";
import { isAssignment, isExported, isMemberName } from "./module-names.js";

/** What the environment has of one of Node's modules by itself. */
export interface ProvidedModule {
  readonly members: ReadonlySet<string>;
  /** Of the members that are objects: what these have. {@link ITERATION} stands for `for await`. */
  readonly objects?: Readonly<Record<string, ReadonlySet<string>>>;
}

export const ITERATION = "for await";

/** What answers the stream itself. */
const CHAINED: ReadonlySet<string> = new Set([
  "addListener",
  "destroy",
  "off",
  "on",
  "once",
  "pause",
  "removeAllListeners",
  "removeListener",
  "resume",
  "setEncoding",
]);

/** The key of an object pattern on the left of an assignment: `({ stdout: out } = process)`. */
function isAssignedKey({ parent }: ts.Identifier): boolean {
  const pattern = parent.parent;
  return ts.isObjectLiteralExpression(pattern) && isAssignment(pattern.parent) && pattern.parent.left === pattern;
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
  const isMoreAskedOf = (value: ts.Expression): boolean => {
    const { parent } = value;
    if (ts.isExpressionStatement(parent)) return false;
    if (ts.isForOfStatement(parent) && parent.awaitModifier) return !members.has(ITERATION);
    // `const out = process.stdout`
    if (ts.isVariableDeclaration(parent))
      return isExported(parent) || (parent.initializer === value && follow(parent.name));
    if (!ts.isPropertyAccessExpression(parent) || !members.has(parent.name.text)) return true;
    const call = parent.parent;
    const isChained = ts.isCallExpression(call) && call.expression === parent && CHAINED.has(parent.name.text);
    return isChained && isMoreAskedOf(call);
  };
  const visit = (node: ts.Node): boolean => {
    if (!ts.isIdentifier(node) || !names.has(node.text)) return ts.forEachChild(node, visit) ?? false;
    const { parent } = node;
    if (ts.isImportSpecifier(parent) || ts.isBindingElement(parent))
      return parent.propertyName === node && follow(parent.name);
    const isRead = ts.isPropertyAccessExpression(parent) && parent.name === node;
    // `{ stdout: … }` is another object's.
    if (!isRead && isMemberName(node)) return isAssignedKey(node);
    return isMoreAskedOf(isRead ? parent : node);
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
