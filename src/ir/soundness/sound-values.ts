// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9019) Which expressions surely hold a value of the type TypeScript gives them. TypeScript checks every flow of a
 * value, except the ones it is told to believe: `any`, an assertion, an element that may be missing, what a library
 * reads from outside. So the type of a value is right unless such a value reaches it. A question here asks whether one
 * may, and what the proof does not follow counts as one.
 */
import type { TypeFact, TypeOracle } from "../../checker/oracle.js";
import {
  type IdentifierWrite,
  identifierValueSymbol,
  isNumericCompoundAssignment,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { unwrapTypeErasedExpression } from "../../shared/transparent-expressions.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isBitwiseOperator, isNumericArithmeticOperator } from "../analysis/operand-admissibility.js";
import { returnedExpressions } from "../functions/function-body-shape.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import type { PassedValues } from "./program-calls.js";
import type { ProgramStores } from "./program-stores.js";

/** A type that every value of it shows by itself. */
export type Primitive = "number" | "string" | "boolean";

export function primitiveOf(fact: TypeFact): Primitive | undefined {
  if (fact.kind === "number" || fact.kind === "string" || fact.kind === "boolean") return fact.kind;
  if (fact.kind !== "union" || fact.nullable || fact.undefinable) return undefined;
  const [first, ...others] = fact.parts.map(primitiveOf);
  return others.every((other) => other === first) ? first : undefined;
}

/** The type of a value, if it is one of the three and surely right. */
export type SoundPrimitive = (value: ts.Expression) => Primitive | undefined;

export interface SoundnessProgram {
  readonly checker: ts.TypeChecker;
  readonly oracle: TypeOracle;
  readonly stores: ProgramStores;
  readonly passed: PassedValues;
  /** The name reads the built-in of that name. */
  readonly isBuiltin: (name: ts.Identifier) => boolean;
  /** TypeScript has checked the file and accepts it. */
  readonly isChecked: (source: ts.SourceFile) => boolean;
}

const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([
  ...[ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken],
  ...[ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken],
  ...[ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken],
  ...[ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken],
  ...[ts.SyntaxKind.InKeyword, ts.SyntaxKind.InstanceOfKeyword],
]);
const CHOICES: ReadonlySet<ts.SyntaxKind> = new Set([
  ...[ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken],
]);
const ALWAYS_SOUND: ReadonlySet<ts.SyntaxKind> = new Set([
  ...[ts.SyntaxKind.NumericLiteral, ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral],
  ...[ts.SyntaxKind.TemplateExpression, ts.SyntaxKind.TypeOfExpression],
  ...[ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword],
  ...[ts.SyntaxKind.ObjectLiteralExpression, ts.SyntaxKind.ArrayLiteralExpression],
  ...[ts.SyntaxKind.ArrowFunction, ts.SyntaxKind.FunctionExpression],
]);
const CONVERSIONS: ReadonlySet<string> = new Set([
  ...["Number", "String", "Boolean", "parseInt", "parseFloat", "isNaN", "isFinite"],
]);
const PRIMITIVE_KEYWORDS: ReadonlySet<ts.SyntaxKind | undefined> = new Set([
  ...[ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword],
]);

export function soundValues({
  checker,
  oracle,
  stores,
  passed,
  isBuiltin,
  isChecked,
}: SoundnessProgram): SoundPrimitive {
  const solved = leastFixpointOfQuestions();
  const primitiveAt = (node: ts.Node): Primitive | undefined => primitiveOf(oracle.typeFactOf(node));
  const mayLie = solved((value: ts.Expression): boolean => !isSoundExpression(value));
  const isSound = (value: ts.Expression): boolean => !mayLie(value);
  const isSoundOf = (value: ts.Expression, type: Primitive | undefined): boolean =>
    type !== undefined && primitiveAt(value) === type && isSound(value);
  /** `value` is what a place of the type `held` says. Of an object only TypeScript knows whether it fits the place. */
  const isSoundAs = (value: ts.Expression, held: Primitive | undefined): boolean =>
    held ? isSoundOf(value, held) : isSound(value) && isChecked(value.getSourceFile());
  /** An element store or call by a key that is no number may have any name. */
  const mayHideName = solved((all: ProgramStores): boolean => !all.keys.every((key) => isSoundOf(key, "number")));

  const isSoundExpression = (written: ts.Expression): boolean => {
    const value = ts.isParenthesizedExpression(written) ? skipOuterExpressions(written) : written;
    const asserted = unwrapTypeErasedExpression(value);
    if (asserted) return ts.isSatisfiesExpression(value) ? isSound(asserted) : isSoundOf(asserted, primitiveAt(value));
    if (ALWAYS_SOUND.has(value.kind)) return true;
    if (ts.isPrefixUnaryExpression(value)) return isSoundPrefix(value);
    if (ts.isPostfixUnaryExpression(value)) return isSoundOf(value.operand, "number");
    if (ts.isBinaryExpression(value)) return isSoundBinary(value);
    if (ts.isConditionalExpression(value)) return isSound(value.whenTrue) && isSound(value.whenFalse);
    if (ts.isIdentifier(value)) return isSoundName(value);
    if (ts.isPropertyAccessExpression(value)) return !value.questionDotToken && isSoundProperty(value);
    if (ts.isNewExpression(value)) return isSoundNew(value);
    if (ts.isCallExpression(value)) return !value.questionDotToken && isSoundCall(value);
    return value.kind === ts.SyntaxKind.ThisKeyword && isSoundThis(value);
  };
  const isSoundPrefix = ({ operator, operand }: ts.PrefixUnaryExpression): boolean =>
    operator === ts.SyntaxKind.ExclamationToken || operator === ts.SyntaxKind.PlusToken || isSoundOf(operand, "number");
  const isSoundBinary = (value: ts.BinaryExpression): boolean => {
    const { left, right } = value;
    const { kind } = value.operatorToken;
    if (COMPARISONS.has(kind)) return true;
    // A BigInt beside a Number throws, so one operand decides.
    if (isNumericArithmeticOperator(kind) || isBitwiseOperator(kind) || isNumericCompoundAssignment(kind))
      return isSoundOf(left, "number") || isSoundOf(right, "number");
    if (kind === ts.SyntaxKind.PlusToken || kind === ts.SyntaxKind.PlusEqualsToken)
      return primitiveAt(value) === "string"
        ? isSoundOf(left, "string") || isSoundOf(right, "string")
        : isSoundOf(left, "number") && isSoundOf(right, "number");
    if (CHOICES.has(kind)) {
      const type = primitiveAt(value);
      return isSoundOf(left, type) && isSoundOf(right, type);
    }
    return (kind === ts.SyntaxKind.CommaToken || kind === ts.SyntaxKind.EqualsToken) && isSound(right);
  };

  /**
   * The type at a use is the declared one, but for `null` and `undefined`: a check that narrows it may be out of date,
   * or a function of the program that only claims to check.
   */
  const isDeclaredType = (use: ts.Node, declared: ts.Node): boolean => {
    const type = primitiveAt(use);
    if (type !== undefined) return type === primitiveAt(declared);
    const fact = oracle.typeFactOf(declared);
    if (fact.kind === "union") return (fact.nullable || fact.undefinable) && fact.parts.length === 1;
    return fact.kind !== "any" && fact.kind !== "unknown" && oracle.typeKeyOf(use) === oracle.typeKeyOf(declared);
  };
  const isSoundName = (name: ts.Identifier): boolean => {
    const declaration = ts.isShorthandPropertyAssignment(name.parent)
      ? identifierValueSymbol(checker, name)?.valueDeclaration
      : oracle.aliasedValueDeclarationOf(name);
    if (!declaration) return false;
    if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)) return true;
    if (declaration.getSourceFile().isDeclarationFile) return isBuiltin(name);
    const isHeld =
      (ts.isVariableDeclaration(declaration) && !variableMayLie(declaration)) ||
      (ts.isParameter(declaration) && !parameterMayLie(declaration));
    return isHeld && isDeclaredType(name, (declaration as ts.VariableDeclaration).name);
  };
  const onlySoundStores = (name: ts.Identifier): boolean => {
    const type = primitiveAt(name);
    return (
      preparedOtherWrites(checker, name)?.every((store: IdentifierWrite) =>
        store.kind === "value" ? isSoundAs(store.expr, type) : store.kind === "numeric" && type === "number",
      ) === true
    );
  };
  const variableMayLie = solved(({ name, parent, initializer }: ts.VariableDeclaration): boolean => {
    // A `var` holds `undefined` before its initializer runs.
    const isInitialized = ts.isVariableDeclarationList(parent) && isLetOrConstDeclarationList(parent) && initializer;
    return (
      !isInitialized || !ts.isIdentifier(name) || !isSoundAs(initializer, primitiveAt(name)) || !onlySoundStores(name)
    );
  });
  const parameterMayLie = solved((parameter: ts.ParameterDeclaration): boolean => {
    const { name, initializer, questionToken } = parameter;
    if (!ts.isIdentifier(name) || initializer || questionToken || !onlySoundStores(name)) return true;
    const values = passed(parameter);
    return !values || mayHideName(stores) || !values.every((value) => isSoundAs(value, primitiveAt(name)));
  });

  const isSoundProperty = ({ expression, name }: ts.PropertyAccessExpression): boolean =>
    isSound(expression) &&
    !mayHideName(stores) &&
    (isLibraryMember(name) ? stores.storesTo(name.text).length === 0 : isSoundMember(name));
  /** Whatever object it is read from: every store to a property of this name is sound and of one type. */
  const isSoundMember = (name: ts.MemberName): boolean => {
    const [declared] = oracle.declarationsOf(name);
    const held = stores.storesTo(name.text);
    const type = primitiveAt(name);
    if (!declared || held.length === 0 || !isDeclaredType(name, declared)) return false;
    return held.every((store) => store && !ts.isMethodDeclaration(store) && isSoundAs(store, type));
  };
  const isLibraryMember = (name: ts.MemberName): boolean => {
    const declarations = oracle.declarationsOf(name);
    return (
      declarations.length > 0 && declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile)
    );
  };
  const isSoundThis = (value: ts.Expression): boolean => {
    if (!stores.keepsReceivers || mayHideName(stores)) return false;
    const owner = ts.findAncestor(value, (node) => ts.isFunctionLike(node) && !ts.isArrowFunction(node));
    return owner !== undefined && (ts.isMethodDeclaration(owner) || ts.isConstructorDeclaration(owner));
  };
  const isSoundNew = ({ expression }: ts.NewExpression): boolean =>
    ts.isIdentifier(expression) && isSoundName(expression);

  const isSoundCall = (call: ts.CallExpression): boolean => {
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee)) return isSoundMethodCall(callee, primitiveAt(call));
    if (!ts.isIdentifier(callee)) return false;
    const declaration = oracle.aliasedValueDeclarationOf(callee);
    if (!declaration) return false;
    if (declaration.getSourceFile().isDeclarationFile) return CONVERSIONS.has(callee.text) && isBuiltin(callee);
    if (ts.isFunctionDeclaration(declaration)) return answers(declaration, primitiveAt(call));
    if (!ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)) return false;
    const { initializer } = declaration;
    return initializer !== undefined && isFunctionValue(initializer) && answers(initializer, primitiveAt(call));
  };
  const isSoundMethodCall = (
    { expression, name }: ts.PropertyAccessExpression,
    type: Primitive | undefined,
  ): boolean => {
    if (!isSound(expression) || mayHideName(stores)) return false;
    const held = stores.storesTo(name.text);
    if (isLibraryMember(name)) return held.length === 0 && answersPrimitive(name);
    return (
      held.length > 0 &&
      held.every((store) => store && (ts.isMethodDeclaration(store) || isFunctionValue(store)) && answers(store, type))
    );
  };
  /** The library promises it, whatever the type arguments are. */
  const answersPrimitive = (name: ts.MemberName): boolean =>
    oracle
      .declarationsOf(name)
      .every((declaration) => ts.isMethodSignature(declaration) && PRIMITIVE_KEYWORDS.has(declaration.type?.kind));
  const resultMayLie = solved((fn: ts.FunctionLikeDeclaration): boolean => {
    // The signatures of an overloaded function are not checked against its body.
    if (!fn.body || (fn.name && oracle.declarationsOf(fn.name).length > 1)) return true;
    return returnedExpressions(fn)?.every((value) => isSoundAs(value, primitiveAt(value))) !== true;
  });
  /** A method that overrides another may answer a type of its own. */
  const answers = (fn: ts.FunctionLikeDeclaration, type: Primitive | undefined): boolean =>
    !resultMayLie(fn) &&
    (type === undefined || returnedExpressions(fn)?.every((value) => primitiveAt(value) === type) === true);

  return (value) => (isSound(value) ? primitiveAt(value) : undefined);
}

const isFunctionValue = (value: ts.Expression): value is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(value) || ts.isFunctionExpression(value);
