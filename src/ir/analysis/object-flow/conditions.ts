// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) What conditions such as `typeof module === "undefined"` ask of a value, and what its types answer. Where all
// agree, the condition is decided: what only another environment runs counts for nothing in an audit. (#9646) Where they
// do not, the code behind it finds only the values that pass.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { ts as api } from "../../../ts-api.js";
import { HELD_OBJECT_STATICS } from "../../../runtime/contracts/native-realm-catalog.js";
import { isNullish, isPrimitive, type Known, NONE, type Type } from "./known.js";
import type { AbstractObject } from "./objects.js";

const { SyntaxKind } = api;

/** Undefined for an object that is only known by a name. */
function typeofOf(type: Type): string | undefined {
  if (typeof type !== "string") return type.code ? "function" : "object";
  if (type === "null") return "object";
  if (!isPrimitive(type)) return undefined;
  return type === "int32" ? "number" : type;
}

/** The value that code finds for an expression, as far as is known. */
type ValueAt = (node: ts.Expression) => Known;
/** What a condition is for a value of the type: undefined where that does not tell, "throws" where there is no answer. */
type Answer = boolean | "throws" | undefined;

/** What a condition asks of one value. */
interface Question {
  readonly of: ts.Expression;
  readonly answer: (type: Type, valueAt: ValueAt) => Answer;
}

/** The code behind the test runs only with a value of `subject` that `mayBe` such a type. */
export interface NameTest {
  readonly subject: ts.Identifier;
  readonly mayBe: (type: Type, valueAt: ValueAt) => boolean;
  /** Undefined never passes, whatever else is known. */
  readonly refusesUndefined: boolean;
}

const not = (answer: Answer): Answer => (typeof answer === "boolean" ? !answer : answer);
const negated = ({ of, answer }: Question): Question => ({ of, answer: (type, valueAt) => not(answer(type, valueAt)) });

/** A primitive type does not tell. */
const truthOf = (type: Type): boolean | undefined =>
  typeof type !== "string" ? true : isNullish(type) ? false : undefined;

/** The text of a literal whose value is `===` to that of another one only if their texts are the same. */
export function constantText(outer: ts.Expression): string | undefined {
  const node = skipOuterExpressions(outer);
  if (api.isStringLiteralLike(node)) return JSON.stringify(node.text);
  return api.isNumericLiteral(node) ? node.text : undefined;
}

/** (#9627) `node.type`, the tag that a literal gave the object, as what `answer` says of its text. */
function tagQuestion(tag: ts.Expression, answer: (constant: string) => boolean | undefined): Question | undefined {
  const node = skipOuterExpressions(tag);
  if (!api.isPropertyAccessExpression(node) || node.questionDotToken || !api.isIdentifier(node.name)) return undefined;
  const key = node.name.text;
  const ofType = (type: Type): Answer => {
    if (typeof type === "string") return isNullish(type) ? "throws" : undefined;
    const constant = type.constantOf(key);
    return constant === undefined ? undefined : answer(constant);
  };
  return { of: node.expression, answer: ofType };
}

/** `value === other`, where `other` is always undefined, or always null. */
const nullishQuestion = (value: ts.Expression, other: ts.Expression, isStrict: boolean): Question => ({
  of: value,
  answer(type, valueAt) {
    const { types, open } = valueAt(other);
    const [only, ...others] = types;
    if (open || others.length > 0 || only === undefined || !isNullish(only)) return undefined;
    if (typeof type === "string" && !isPrimitive(type)) return undefined;
    return isStrict ? type === only : isNullish(type);
  },
});

const EQUALITIES: ReadonlyMap<ts.SyntaxKind, { readonly isStrict: boolean; readonly isEqual: boolean }> = new Map([
  [SyntaxKind.EqualsEqualsEqualsToken, { isStrict: true, isEqual: true }],
  [SyntaxKind.ExclamationEqualsEqualsToken, { isStrict: true, isEqual: false }],
  [SyntaxKind.EqualsEqualsToken, { isStrict: false, isEqual: true }],
  [SyntaxKind.ExclamationEqualsToken, { isStrict: false, isEqual: false }],
]);

/** What a condition without `!`, `&&` and `||` asks. */
function questionsOf(node: ts.Expression): readonly Question[] {
  const test = typeofComparison(node);
  if (test) {
    const answer = (type: Type): Answer => {
      const tag = typeofOf(type);
      return tag === undefined ? undefined : (tag === test.tag) !== test.isNegated;
    };
    return [{ of: test.operand, answer }];
  }
  const equality = api.isBinaryExpression(node) ? EQUALITIES.get(node.operatorToken.kind) : undefined;
  if (!equality) return [{ of: node, answer: truthOf }];
  const { left, right } = node as ts.BinaryExpression;
  const about = (value: ts.Expression, other: ts.Expression): Question[] => {
    const text = constantText(other);
    const tag = text !== undefined && equality.isStrict && tagQuestion(value, (constant) => constant === text);
    return tag ? [tag] : text === undefined ? [nullishQuestion(value, other, equality.isStrict)] : [];
  };
  const questions = [...about(left, right), ...about(right, left)];
  return equality.isEqual ? questions : questions.map(negated);
}

function nameTest({ of, answer }: Question, holds: boolean): NameTest[] {
  const subject = skipOuterExpressions(of);
  if (!api.isIdentifier(subject)) return [];
  const mayBe: NameTest["mayBe"] = (type, valueAt) => {
    const is = answer(type, valueAt);
    return is === undefined || is === holds;
  };
  return [{ subject, mayBe, refusesUndefined: !mayBe("undefined", () => NONE) }];
}

const known = new WeakMap<ts.Expression, Map<boolean, readonly NameTest[]>>();

/** What names pass where a condition without `!`, `&&` and `||` is true, or false: the same objects each time. */
export function testsOf(node: ts.Expression, holds: boolean): readonly NameTest[] {
  if (!known.has(node)) known.set(node, new Map());
  const made = known.get(node)!;
  if (!made.has(holds))
    made.set(
      holds,
      questionsOf(node).flatMap((question) => nameTest(question, holds)),
    );
  return made.get(holds)!;
}

/** What is known in each clause: control comes from its own label, or from the clause above. */
export function testsOfClauses({ expression, caseBlock }: ts.SwitchStatement): readonly (readonly NameTest[])[] {
  const { clauses } = caseBlock;
  const labels = clauses.map((clause) => (api.isCaseClause(clause) ? constantText(clause.expression) : undefined));
  return clauses.map((clause, index) => {
    const isLabel = (constant: string): boolean =>
      api.isCaseClause(clause) ? labels[index] === undefined || labels[index] === constant : !labels.includes(constant);
    const question = tagQuestion(expression, isLabel);
    return question ? nameTest(question, true) : [];
  });
}

const isLogical = (kind: ts.SyntaxKind): boolean =>
  kind === SyntaxKind.AmpersandAmpersandToken || kind === SyntaxKind.BarBarToken;

/** What all types agree on; undefined where they do not, or while none is known. */
function common({ of, answer }: Question, valueAt: ValueAt): boolean | undefined {
  const { types, open } = valueAt(of);
  if (open) return undefined;
  const answers = new Set([...types].map((type) => answer(type, valueAt)));
  const [only] = answers;
  return answers.size === 1 && only !== "throws" ? only : undefined;
}

/** Whether the condition holds each time that it is asked, or never does, going by what `valueAt` gives so far. */
export function decided(condition: ts.Expression, valueAt: ValueAt): boolean | undefined {
  const node = skipOuterExpressions(condition);
  const each = (operand: ts.Expression): boolean | undefined => decided(operand, valueAt);
  if (node.kind === SyntaxKind.TrueKeyword) return true;
  if (node.kind === SyntaxKind.FalseKeyword) return false;
  if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) {
    const operand = each(node.operand);
    return operand === undefined ? undefined : !operand;
  }
  if (api.isBinaryExpression(node) && isLogical(node.operatorToken.kind)) {
    const ends = node.operatorToken.kind === SyntaxKind.BarBarToken;
    const [left, right] = [each(node.left), each(node.right)];
    if (left === ends || right === ends) return ends;
    return left === undefined || right === undefined ? undefined : !ends;
  }
  const answers = questionsOf(node).map((question) => common(question, valueAt));
  return answers.find((answer) => answer !== undefined);
}

/**
 * (#9658) `!(Object.defineProperty instanceof Function) && …`, as a file asks that brings its own for an engine without
 * it. Where the name still holds the function of the runtime, that is false.
 */
export function asksForHeldFunction(condition: ts.Expression, valueAt: ValueAt): boolean {
  const node = skipOuterExpressions(condition);
  if (api.isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken)
    return asksForHeldFunction(node.left, valueAt);
  if (!api.isPrefixUnaryExpression(node) || node.operator !== SyntaxKind.ExclamationToken) return false;
  const test = skipOuterExpressions(node.operand);
  if (!api.isBinaryExpression(test) || test.operatorToken.kind !== SyntaxKind.InstanceOfKeyword) return false;
  const held = builtInOf(valueAt(test.left));
  const isPlain = held !== undefined && pathOf(builtInOf(held.prototypes)) === "Function.prototype";
  return isPlain && HELD.has(pathOf(held)!) && pathOf(builtInOf(valueAt(test.right))) === "Function";
}

const HELD: ReadonlySet<string> = new Set(HELD_OBJECT_STATICS.map((name) => `Object.${name}`));

const pathOf = (builtIn: AbstractObject | undefined): string | undefined => builtIn?.origin.at as string | undefined;

/** The built-in object that is the only value. */
function builtInOf({ types, open }: Known): AbstractObject | undefined {
  const [only, ...others] = types;
  return !open && others.length === 0 && typeof only === "object" && only.isBuiltIn ? only : undefined;
}
