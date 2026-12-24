// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9019) The part of `sound-values.ts` about properties, methods and `this`: what every store of the program holds. */
import type { TypeFact, TypeOracle } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import type { ProgramStores } from "./program-stores.js";

/** A type that every value of it shows by itself. */
export type Primitive = "number" | "string" | "boolean";

export const isFunctionValue = (value: ts.Expression): value is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(value) || ts.isFunctionExpression(value);

/** What the values answer about themselves. */
interface ValueQuestions {
  readonly oracle: TypeOracle;
  readonly stores: ProgramStores;
  readonly solved: FixpointQuestions;
  readonly primitiveAt: (node: ts.Node) => Primitive | undefined;
  readonly isSound: (value: ts.Expression) => boolean;
  readonly isSoundAs: (value: ts.Expression, held: Primitive | undefined) => boolean;
  readonly isDeclaredType: (use: ts.Node, declared: ts.Node) => boolean;
  readonly answers: (fn: ts.FunctionLikeDeclaration, type: Primitive | undefined) => boolean;
}

interface SoundMembers {
  readonly isSoundProperty: (read: ts.PropertyAccessExpression) => boolean;
  readonly isSoundMethodCall: (callee: ts.PropertyAccessExpression, type: Primitive | undefined) => boolean;
  readonly isSoundThis: (value: ts.Expression) => boolean;
  /** No method is called by a route that the program does not spell. */
  readonly areCallsKnown: () => boolean;
}

const PRIMITIVE_KEYWORDS: ReadonlySet<ts.SyntaxKind | undefined> = new Set([
  ...[ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword],
]);

/** An expression of this type is no function, whatever object it is read from. */
const isNoFunction = (fact: TypeFact): boolean =>
  fact.kind === "union" ? fact.parts.every(isNoFunction) : !MAY_BE_FUNCTION.has(fact.kind);
const MAY_BE_FUNCTION: ReadonlySet<TypeFact["kind"]> = new Set(["function", "any", "unknown", "unresolvable"]);

export function soundMembers(questions: ValueQuestions): SoundMembers {
  const { oracle, stores, solved, primitiveAt, isSound, isSoundAs, isDeclaredType, answers } = questions;
  const isNumberKey = (key: ts.Expression): boolean => primitiveAt(key) === "number" && isSound(key);
  /** A key that is no number, or a spread object, may store under any name. */
  const mayHideStore = solved(
    ({ keys, spreads }: ProgramStores): boolean => !keys.every(isNumberKey) || !spreads.every(isSound),
  );
  const areStoresKnown = (): boolean => !mayHideStore(stores);
  const mayHideCall = solved(({ elementReads }: ProgramStores): boolean =>
    elementReads.some((read) => !isNoFunction(oracle.typeFactOf(read)) && !isNumberKey(read.argumentExpression)),
  );
  const areCallsKnown = (): boolean => areStoresKnown() && !mayHideCall(stores);

  const isSoundProperty = ({ expression, name }: ts.PropertyAccessExpression): boolean =>
    isSound(expression) &&
    areStoresKnown() &&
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
    if (!stores.keepsReceivers || !areCallsKnown()) return false;
    const owner = ts.findAncestor(value, (node) => ts.isFunctionLike(node) && !ts.isArrowFunction(node));
    return owner !== undefined && (ts.isMethodDeclaration(owner) || ts.isConstructorDeclaration(owner));
  };
  const isSoundMethodCall = (
    { expression, name }: ts.PropertyAccessExpression,
    type: Primitive | undefined,
  ): boolean => {
    if (!isSound(expression) || !areStoresKnown()) return false;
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
  return { isSoundProperty, isSoundMethodCall, isSoundThis, areCallsKnown };
}
