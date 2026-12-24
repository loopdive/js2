// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8679) The built-in globals a program may reach as properties of the global object by a name it spells beside that
 * object: `verify(this, "Map")`, `Object.getOwnPropertyDescriptor(globalThis, "Map")`, (#9132) or as a member of a name it
 * gives the object (`root.Map`). A member read of the object itself (`globalThis.Map`) stores none: it is the built-in
 * where no code may write the key, else it aborts; the test262 runner lists 21 of them in every program. Nor does a presence test
 * (`"Map" in this`), which needs no value: (#8414) the object's key table answers it.
 *
 * The realm stores these on its global object, (#8762) and the built-ins the program writes, but (#8897) not a name the
 * Script declares: its property is the declaration's. For any other name the set decides coverage, not correctness: a
 * name it misses (a parameter that takes the object, a composed name) is not stored, so an access of it still aborts by
 * name. Which names the program writes or declares, and which a bare reference reads from the object, is
 * `builtin-global-binding.ts`'s answer.
 * (#8897) `script-function-properties.ts` asks the same scan for a Script's own functions.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { literalFieldName } from "../objects/literal-field-name.js";

// Not `readsGlobalThisObject`: whether a name is pristine depends on the names found here.
const topLevelThis = planTopLevelThis();

/** Whether `node` spells the global object: `globalThis`, or the `this` of a Script's top level. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || topLevelThis(object) === "script";
}

/** The keys a node spells beside the expressions `objects`, any of which may be the global object. */
interface SpelledKeys {
  readonly keys: readonly string[];
  readonly objects: readonly ts.Expression[];
}

/** The literal arguments of a call, each beside the others: `verify(this, "Map")`. */
export const argumentKeys = (node: ts.Node): SpelledKeys | undefined =>
  ts.isCallExpression(node)
    ? {
        keys: node.arguments
          .map(skipOuterExpressions)
          .flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : [])),
        objects: node.arguments,
      }
    : undefined;

/** The key of a member access: `globalThis.f`, `this["f"]`. */
export function memberKey(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const key = literalFieldName(node);
  return key === undefined ? undefined : { keys: [key], objects: [node.expression] };
}

/** (#9132) The key of a member access of a name the program gives the object, not of the object itself: `root.Map`. */
export function aliasMemberKey(node: ts.Node): SpelledKeys | undefined {
  const spelled = memberKey(node);
  return spelled?.objects.some(spellsGlobalObject) ? undefined : spelled;
}

/** The names in the body of a `with` over the object, which read it before their own bindings. */
export function withBodyNames(node: ts.Node): SpelledKeys | undefined {
  if (!ts.isWithStatement(node)) return undefined;
  const keys: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child)) keys.push(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node.statement);
  return { keys, objects: [node.expression] };
}

/** Whether `node` is `Function("return this")()`, the idiom that asks for the global object in any code. */
const callsReturnThis = (node: ts.Expression): boolean => {
  const made = ts.isCallExpression(node) && skipOuterExpressions(node.expression);
  if (!made || !(ts.isCallExpression(made) || ts.isNewExpression(made))) return false;
  const [body, ...rest] = made.arguments ?? [];
  return (
    ts.isIdentifier(made.expression) &&
    made.expression.text === "Function" &&
    !!body &&
    ts.isStringLiteralLike(body) &&
    /^\s*return\s+this\s*;?\s*$/.test(body.text) &&
    rest.length === 0
  );
};

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;

const ANSWERS_AN_OPERAND: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/**
 * (#9132) Whether an expression may be the global object: one that spells it, or a name `sources` give it
 * (`var root = freeSelf || Function("return this")()`, and from there `context = context == null ? root : …`). A name
 * is found by its binding, or by its text where the checker resolves none.
 */
function globalObjectTest(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): (node: ts.Expression) => boolean {
  const names = new Set<ts.Symbol | string>();
  // By scope: where a function and a `var` share a name, the checker gives the `var`'s own node another symbol.
  const bindingOf = (name: ts.Identifier): ts.Symbol | string =>
    checker.resolveName(name.text, name, ts.SymbolFlags.Value, false) ?? name.text;
  const isNamed = (name: ts.Identifier): boolean => names.has(name.text) && names.has(bindingOf(name));
  const mayBeGlobalObject = (value: ts.Expression): boolean => {
    const node = skipOuterExpressions(value);
    if (ts.isConditionalExpression(node)) return mayBeGlobalObject(node.whenTrue) || mayBeGlobalObject(node.whenFalse);
    if (ts.isBinaryExpression(node) && ANSWERS_AN_OPERAND.has(node.operatorToken.kind))
      return mayBeGlobalObject(node.left) || mayBeGlobalObject(node.right);
    return (ts.isIdentifier(node) && isNamed(node)) || spellsGlobalObject(node) || callsReturnThis(node);
  };
  const visit = (node: ts.Node): void => {
    const [name, value] = ts.isVariableDeclaration(node)
      ? [node.name, node.initializer]
      : isAssignment(node)
        ? [node.left, node.right]
        : [];
    if (name && value && ts.isIdentifier(name) && mayBeGlobalObject(value)) names.add(name.text).add(bindingOf(name));
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return mayBeGlobalObject;
}

/** The names of `eligible` that the sources spell, by `rules`, beside the global object or a name they give it. */
export function namesBesideGlobalObject(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  eligible: Pick<ReadonlySet<string>, "has">,
  ...rules: readonly ((node: ts.Node) => SpelledKeys | undefined)[]
): ReadonlySet<string> {
  // Without one of these texts a source spells neither the object nor a name of its own for it.
  const sources = sourceFiles.filter((source) => /this|globalThis|\\/.test(source.text));
  const mayBeGlobalObject = globalObjectTest(checker, sources);
  const spelled = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const rule of rules) {
      const { keys = [], objects = [] } = rule(node) ?? {};
      const names = keys.filter((key) => eligible.has(key));
      if (names.length > 0 && objects.some(mayBeGlobalObject)) for (const name of names) spelled.add(name);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return spelled;
}
