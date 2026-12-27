// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The texts a program that makes realms may give a built-in of another: the constant arguments of its calls of
 * `other.eval`, `new other.Function` and their like, found by name, and what a trial run of the program
 * (`eval/trial/trial-run.ts`) sees reach one. A text that is missed has no code (`realm-code-text.ts`), and its call
 * stops the program.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { classHeritage } from "../../shared/class-syntax.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { convertedArguments, fitsNoFile } from "../eval/reached-texts.js";
import { OTHER_REALM } from "../eval/trial/built-ins.js";
import { tryOut } from "../eval/trial/trial-run.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { REALM_CODE_ARGUMENTS } from "../program/dynamic-realm-code.js";
import { ts } from "../../ts-api.js";

/** The start of the function a constructor of functions makes, by the constructor's catalog id. */
export const FUNCTION_HEADS = {
  "%Function%": "function",
  "%GeneratorFunction%": "function*",
  "%AsyncFunction%": "async function",
  "%AsyncGeneratorFunction%": "async function*",
} as const;
export type FunctionKind = keyof typeof FUNCTION_HEADS;
const isFunctionKind = (kind: TextKind): kind is FunctionKind => kind in FUNCTION_HEADS;
/** `evalScript` is `$262`'s of a realm: it gives the text to that realm's `eval`, where a Script is due. */
type TextKind = FunctionKind | "%eval%" | "evalScript";

/** The built-ins a member of this name may be. Only a function's `constructor` reaches the last three. */
const KINDS_OF_MEMBER: ReadonlyMap<string | undefined, readonly TextKind[]> = new Map([
  ["eval", ["%eval%"]],
  ["evalScript", ["evalScript"]],
  ["Function", ["%Function%"]],
  ["constructor", ["%GeneratorFunction%", "%AsyncFunction%", "%AsyncGeneratorFunction%"]],
]);

/** One text: what takes it, and the strings it is given in. */
interface RealmText {
  readonly kind: TextKind;
  readonly pieces: readonly string[];
}

/** The constant arguments of every call and `new` whose callee may be such a built-in of another realm. */
export function realmTexts(script: ts.SourceFile): readonly RealmText[] {
  const { kindsOf, constants } = builtinNames(script);
  const texts: RealmText[] = [];
  const known = (value: ts.Expression) => (ts.isIdentifier(value) ? constants.get(value.text) : undefined);
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    // (#9756) A `super()` passes what the program knows at run time only: of its texts, the one of no arguments is written.
    const heritage = ts.isClassLike(node) ? classHeritage(node) : undefined;
    if (heritage)
      texts.push(...kindsOf(heritage).flatMap((kind) => (isFunctionKind(kind) ? { kind, pieces: [] } : [])));
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const [callee, args] = constructedByReflect(node) ?? [node.expression, node.arguments ?? []];
    const kinds = kindsOf(callee);
    const pieces = args.map((argument) => constantStringValue(argument, known));
    if (kinds.length === 0 || pieces.length > REALM_CODE_ARGUMENTS.length || pieces.includes(undefined)) return;
    texts.push(...kinds.map((kind) => ({ kind, pieces: pieces as string[] })));
  };
  visit(script);
  return [...texts, ...triedTexts(script)];
}

/** The texts that a trial run of `script` puts together for `eval` or `Function` of another realm. */
function triedTexts(script: ts.SourceFile): readonly RealmText[] {
  const texts = new Map<string, RealmText>();
  let characters = 0;
  tryOut(script, (_, { path }, args, caller) => {
    const [realm, member, inner] = path.split(".");
    if (realm !== OTHER_REALM || inner !== undefined || args.length > REALM_CODE_ARGUMENTS.length) return;
    const kinds = KINDS_OF_MEMBER.get(member) ?? [];
    const pieces = kinds.length === 0 ? undefined : convertedArguments(args, caller);
    if (!pieces || fitsNoFile(texts.size, (characters += pieces.join("").length))) return;
    for (const kind of kinds) texts.set(JSON.stringify([kind, pieces]), { kind, pieces });
  });
  return [...texts.values()];
}

/** The target and the arguments of `Reflect.construct(target, [...])`. */
function constructedByReflect(
  node: ts.CallExpression | ts.NewExpression,
): readonly [ts.Expression, readonly ts.Expression[]] | undefined {
  const { expression } = node;
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== "construct") return undefined;
  const [target, list] = node.arguments ?? [];
  return target && list && ts.isArrayLiteralExpression(list) ? [target, list.elements] : undefined;
}

/**
 * The built-ins an expression may be: a member of their name, or a variable or parameter such a value is given to; and
 * the string each variable starts with. Both go by name alone: they say which texts to write, not what a call passes.
 */
function builtinNames(script: ts.SourceFile) {
  const constants = new Map<string, string>();
  const names = new Map<string, readonly TextKind[]>();
  const functions = new Map<string, ts.SignatureDeclaration>();
  const kindsOf = (value: ts.Expression): readonly TextKind[] => {
    const node = skipOuterExpressions(value);
    if (ts.isIdentifier(node)) return names.get(node.text) ?? [];
    const member = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
    return (member && KINDS_OF_MEMBER.get(literalFieldName(node))) || [];
  };
  let changed = true;
  const give = (name: ts.Node | undefined, value: ts.Expression): void => {
    // (#9756) The program's own `Function` is one of a realm too, once a call through a variable takes it.
    const given = skipOuterExpressions(value);
    const isFunction = ts.isIdentifier(given) && given.text === "Function";
    const kinds = isFunction ? KINDS_OF_MEMBER.get(given.text)! : kindsOf(given);
    if (!name || !ts.isIdentifier(name) || kinds.length === 0 || names.has(name.text)) return;
    names.set(name.text, kinds);
    changed = true;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name) && ts.isFunctionLike(node.initializer))
        functions.set(node.name.text, node.initializer);
      const constant = constantStringValue(node.initializer);
      if (ts.isIdentifier(node.name) && constant !== undefined) constants.set(node.name.text, constant);
      give(node.name, node.initializer);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      give(node.left, node.right);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const parameters = functions.get(node.expression.text)?.parameters;
      node.arguments.forEach((argument, index) => give(parameters?.[index]?.name, argument));
    }
    ts.forEachChild(node, visit);
  };
  while (changed) {
    changed = false;
    visit(script);
  }
  return { kindsOf, constants };
}
