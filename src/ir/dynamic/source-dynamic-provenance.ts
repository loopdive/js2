// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 H) Where the checker's type of an expression is not its IR type on the native dynamic lane.
 *
 * A top-level `var` without a proven typed home lives in the dynamic carrier whatever the checker infers for it
 * (`var z = 3` read by a hoisted function holds `undefined` first), and its value stays the dynamic value
 * through everything that passes it on unchanged: a local it initialises, a function result it is returned as,
 * a call of that function, another such `var` it is stored in. Every rule that fixes an IR type from the
 * checker asks here first: the `var` home (a typed home also needs every stored value typed), the
 * unannotated result contract, and the implicit-flow rule.
 *
 * The analysis is fail-closed: an expression kind or a binding kind it does not model may be the dynamic value,
 * so its answer is never less dynamic than the IR's, only more (a typed value the carrier boxes). (#7687) The one
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): that is answered from the local's
 * function alone (`in-function`), where a value only the program answers is not the dynamic value, because a local
 * widened on a guess is boxed where from-ast lowers its stores typed, while one left typed only lets from-ast refuse
 * a mismatched store by name. (#8378) In a program that holds BigInts a call of a source function and a top-level
 * binding answer from the program there too: an operator over them answers the carrier, which only a widened local
 * stores.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned), so they are answered together (`leastFixpoint`): bindings that only store each other's numbers
 * (`t = a + b; a = b; b = t`), and functions that only return each other's, are typed, and a dynamic value that
 * enters such a cycle anywhere widens all of it.
 */
import { checkerOracleOf, type TypeOracle } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isAmbientThis } from "../functions/this-binding.js";
import {
  preparedBindingRewritten,
  preparedOtherWrites,
  scriptVarWrites,
} from "../modules/module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding } from "../modules/heterogeneous-module-bindings.js";
import { yieldsRight } from "../analysis/carrier-expression.js";
import { numberCompoundBinaryOperator } from "../analysis/operand-admissibility.js";
import { NUMERIC_OPERATORS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { irOwnedScriptVarHome } from "../modules/module-binding-script-var-home.js";
import { isModuleInitGlobalDeclaration, moduleBindingLexicalFlags } from "../modules/module-init-vars.js";
import {
  bigIntOperandOption,
  type IrModuleBindingDeclaration,
  type IrModuleBindingResolverOptions,
  type IrScriptVarHome,
} from "../modules/module-bindings.js";
import { realmConstantRead, type RealmGlobals } from "../realm/realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

type Carries = (expression: ts.Expression) => boolean;
/**
 * What a walk asks of a value: whether it may be the dynamic value. `"may-carry"` answers from the whole program,
 * fail-closed. `"in-function"` answers from the value's function alone: the checker types it `any`; it reads a
 * dynamic parameter ((#8049) a closure's too) or a local the locals' fixpoint widens; it is a member of such a value or
 * of the ambient `this`; or (#8049) it is the realm's value (`isRealmValue`) or a method call's result on a receiver
 * the checker's type does not describe (`dispatcherResult`). It asks no program-wide question (a top-level `var`'s
 * home, a function's result), and any other value from-ast may lower typed: neither is the dynamic value here. So a
 * local's answer depends on the locals of its function only. (#8378) In a program that holds BigInts it does ask them of
 * a numeric operator's operands, a call and a member: from-ast emits the operator by the program's answer.
 */
type Question = "may-carry" | "in-function";

export interface SourceDynamicProvenance {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">>;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** (#8378) The resolver's `mayBeBigInt`, for a program that holds BigInts. */
  readonly mayBeBigInt?: Carries;
  /** (#8378) The resolver's `mayAnswerBigInt`, for a program that holds BigInts. */
  readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
}

/**
 * The provenance of a program, over its `startupSources` (see `irOwnedScriptVarHome`); `pristine` is the program's
 * `pristineBuiltinGlobal`, over every source, `foldsBuiltinMember` its member rule, and `answersPrimitive` whether a call is lowered to a number, Boolean or
 * string. Without a `dynamicCarrier` on the lane no `var` gets the dynamic home. `resultIsDynamic` is the
 * unannotated-result contract, which asks `carries` of each returned value; `parameterIsDynamic` the parameter contract.
 * (#8378) `holdsBigInts`: the program holds the realm's BigInt family, so a ToNumeric operator of a dynamic operand may
 * answer a BigInt.
 */
export function sourceDynamicProvenance(
  { checker, oracle }: { readonly checker: ts.TypeChecker; readonly oracle?: TypeOracle },
  startupSources: readonly ts.SourceFile[],
  globals: RealmGlobals,
  dynamicCarrier: boolean,
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  answersPrimitive: (call: ts.CallExpression) => boolean,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
  holdsBigInts: boolean,
): SourceDynamicProvenance {
  const any = checker.getAnyType();
  const pristine = globals.isPristineGlobal;
  const { isBigIntOperand } = bigIntOperandOption(checker);
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything, which a store answered in its function does not count. (#8113) An assignment
  // pattern or a for-of head stores the dynamic value it reads, also out of a literal source; (#8135) so does a store
  // through an object environment (`lowering/object-environment.ts`).
  const storeCarries = (write: IdentifierWrite, question: Question): boolean =>
    isAssignedByPatternOrForOfHead(write.target) ||
    isInWithBody(write.target) ||
    (write.kind === "value" ? walk(write.expr, question) : question === "may-carry" && write.kind !== "numeric");
  // Every store, the declaration's own included. Fail-closed: without a write list (`with`, direct `eval`) anything
  // may be stored. (#7372 2a-3) An Annex B block function of the name stores a function object.
  // A later assignment of another JavaScript type retypes the binding: the resolver's own verdict, asked of its oracle.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean => {
    if (
      heterogeneousAssignmentRetypesModuleBinding(oracle ?? checker, declaration) ||
      (ts.isIdentifier(declaration.name) &&
        annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text))
    )
      return true;
    if (moduleBindingLexicalFlags(declaration) === 0)
      return scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, "may-carry")) ?? true;
    // The initializer of a `let` or `const` is none of its writes. `with` and direct `eval` refuse at their own site, so
    // they do not cost a binding of numbers its typed global.
    const { initializer, name } = declaration;
    return (
      (initializer !== undefined && walk(initializer, "may-carry")) ||
      !ts.isIdentifier(name) ||
      (preparedOtherWrites(checker, name)?.some((write) => storeCarries(write, "may-carry")) ?? true)
    );
  };
  const classify = irOwnedScriptVarHome(
    checker,
    startupSources,
    resolvedDependencies,
    dynamicCarrier ? storesCarry : undefined,
    entrySource,
  );
  const solved = leastFixpointOfQuestions();
  const locals = sourceDynamicLocals(
    checker,
    oracle ?? checkerOracleOf(checker),
    dynamicCarrier,
    solved,
    (initializer) => walk(initializer, "in-function"),
    (write) => storeCarries(write, "in-function"),
  );
  /**
   * What a declaration holds, or a function answers, may be the dynamic value. from-ast is the authority on a local's
   * first value: an unannotated local it does not widen holds the dynamic value exactly when that value may be it; one
   * without an initializer (a catch binding too) starts as `undefined`.
   */
  const mayCarry = solved((declaration: IrModuleBindingDeclaration | ts.FunctionDeclaration): boolean => {
    if (ts.isFunctionDeclaration(declaration)) return resultIsDynamic(declaration, carries);
    if (!isLocal(declaration)) return classify(declaration) === "dynamic";
    return (
      syntacticAnnotation(declaration) === undefined &&
      (locals.widened(declaration) ||
        declaration.initializer === undefined ||
        walk(declaration.initializer, "may-carry"))
    );
  });
  const homes = new Map<IrModuleBindingDeclaration, IrScriptVarHome | undefined>();
  // The resolver's question, never asked inside the fixpoint: every answer it rests on is settled.
  const bindingHome = (declaration: IrModuleBindingDeclaration): IrScriptVarHome | undefined => {
    if (!homes.has(declaration)) homes.set(declaration, classify(declaration));
    return homes.get(declaration);
  };

  const asksProgram = (question: Question): boolean => question === "may-carry" || holdsBigInts;
  const bindingCarries = (node: ts.Identifier, question: Question): boolean => {
    if (readsScriptVarProperty?.(node)) return true;
    // A pristine TypedArray constructor is a realm function value. Preserve its carrier through local aliases
    // and conditional choices so new receives its arguments through the dispatcher, even with lib overloads.
    if (dynamicCarrier && realmConstructorId(node.text)?.family === "typedArray" && pristine(node)) return true;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    // A name without a declaration (`arguments`, an absent global) is the dynamic value, on both questions.
    if (declaration === undefined) return true;
    // An untyped or `any` parameter is checker `any` (above); a syntactically annotated one is typed by its
    // annotation, and the flow rule checks every argument against it. (#7354 W2) A JSDoc-tagged one is not: the
    // parameter contract says whether it holds the dynamic value, (#8049) a closure's as a declaration's.
    if (ts.isParameter(declaration)) return parameterIsDynamic(declaration.parent, declaration);
    if (!ts.isVariableDeclaration(declaration)) return true;
    // A module-init global holds the dynamic value where the classifier gives it the dynamic home: a `var`, (#8433) a
    // `let` or `const`, (#7372) a `var` nested in top-level code. A function shows nothing of it. Any other variable is
    // a local.
    if (question === "in-function" && isLocal(declaration)) return locals.carries(declaration);
    return asksProgram(question) && mayCarry(declaration);
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    return callee === undefined ? !answersPrimitive(call) : mayCarry(callee);
  };
  // (#8049) What the dispatcher answers, as far as a function shows: a member of a receiver that may be the dynamic
  // value, and the result of any method call but a typed receiver's, which a built-in method answers through the
  // dispatcher whatever the checker types it (`s.substring(…)` on an inferred string). (#8378) So does a call of a
  // function value (a nested function, a closure).
  const dispatcherResult = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) {
      const callee = skipOuterExpressions(node.expression);
      return isMember(callee)
        ? !typedReceiver(skipOuterExpressions(callee.expression))
        : sourceFunctionCallee(checker, node) === undefined && !answersPrimitive(node);
    }
    return isMember(node) && (isAmbientThis(node.expression) || walk(node.expression, "in-function"));
  };
  // A receiver the checker's type describes: a binding with a syntactic annotation, or a built-in global (`Math`).
  const typedReceiver = (receiver: ts.Expression): boolean => {
    if (!ts.isIdentifier(receiver)) return false;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    return (
      pristine(receiver) ||
      (declaration !== undefined &&
        (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) &&
        syntacticAnnotation(declaration) !== undefined)
    );
  };
  // (#8378) Whether an operand of a numeric operator may be a BigInt: the dynamic value may be one, whatever number the
  // checker infers for it (`a * b` of untyped operands is a number to it), unless a library declares it a number.
  const mayBeBigInt = (operand: ts.Expression): boolean =>
    holdsBigInts && !libraryNumber(checker, globals, skipOuterExpressions(operand)) && walk(operand, "may-carry");
  // Whether a numeric operator over these operands may answer a BigInt. Over a BigInt and a Number it throws, which
  // counts where the checker sees the BigInt. from-ast emits the operator by the same answer.
  const mayAnswerBigInt = (left: ts.Expression, right: ts.Expression): boolean =>
    (mayBeBigInt(left) && mayBeBigInt(right)) || isBigIntOperand(left) || isBigIntOperand(right);
  // The checker types the value `any` or (#8349) with a BigInt member: a BigInt has no representation but the carrier.
  const typedDynamic = (node: ts.Expression): boolean =>
    checker.getTypeAtLocation(node) === any || isBigIntOperand(node);
  const walk = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    // (#7806) TypeScript 5.9.3 throws typing a late-bound expando function on a Script global
    // (`pp[Symbol.iterator] = function …`) or its assignment, so neither is asked: an `=` or `,` evaluates to its right
    // operand, even where the checker types an assignment declaration by its left, and a function or class expression
    // is never checker `any`.
    if (yieldsRight(node)) return walk(node.right, question);
    // Object literals and yield both reach the may-carry default. Asking TypeScript
    // for a computed generator method's contextual type can recurse through
    // the yield in its key back into the same object literal.
    if (question === "may-carry" && (ts.isObjectLiteralExpression(node) || ts.isYieldExpression(node))) return true;
    // Asked before the node's type: the checker types a nested operator by typing everything below it again.
    if (ts.isBinaryExpression(node)) return binaryCarries(node, question);
    if (!isFunctionOrClassExpression(node) && typedDynamic(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, question) || walk(node.whenFalse, question);
    // (#7350 B3a) A constant a realm constructor holds (`Number.MAX_VALUE`) is folded to its number.
    if (ts.isPropertyAccessExpression(node) && realmConstantRead(node, pristine) !== undefined) return false;
    if (isLiteralLength(node)) return false;
    if (ts.isPrefixUnaryExpression(node)) return prefixCarries(node);
    if (ts.isPostfixUnaryExpression(node)) return mayBeBigInt(node.operand);
    if (question === "in-function")
      return (
        isRealmValue(node) ||
        dispatcherResult(node) ||
        ((ts.isCallExpression(node) || isMember(node)) && mayBeBigInt(node))
      );
    if (ts.isCallExpression(node)) return callCarries(node);
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals. Every other kind (members, calls of anything but a source
      // function, object and array literals, closures, templates, `this`, `void`) is not modelled yet and may be the
      // dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.DeleteExpression:
        return false;
      default:
        return true;
    }
  };
  // `!v` is a Boolean and `+v` a number; (#8378) `-v`, `~v`, `++v` and `--v` are of the operand's numeric type.
  const prefixCarries = ({ operator, operand }: ts.PrefixUnaryExpression): boolean =>
    operator !== ts.SyntaxKind.ExclamationToken && operator !== ts.SyntaxKind.PlusToken && mayBeBigInt(operand);
  const binaryCarries = (node: ts.BinaryExpression, question: Question): boolean => {
    switch (node.operatorToken.kind) {
      // The value is one of the operands (`||`, `&&`, `??` and their assignments) or a dynamic `+` of them.
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.PlusEqualsToken:
        return walk(node.left, question) || walk(node.right, question);
      default: {
        // (#8378) A numeric operator answers a BigInt where its operands may be one; any other operator's answer is what
        // the checker types it.
        const binary = numberCompoundBinaryOperator(node.operatorToken.kind) ?? node.operatorToken.kind;
        return Object.hasOwn(NUMERIC_OPERATORS, ts.tokenToString(binary) ?? "")
          ? mayAnswerBigInt(node.left, node.right)
          : typedDynamic(node);
      }
    }
  };
  const carries: Carries = (expression) => walk(expression, "may-carry");
  return {
    bindingHomes: { scriptVarHome: bindingHome, lexicalHome: bindingHome },
    carries,
    ...(holdsBigInts && { mayBeBigInt, mayAnswerBigInt }),
    localNeedsDynamicCarrier: (declaration) => isLocal(declaration) && locals.widened(declaration),
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any. (#7354 H2) A call of a rewritten
 * declaration reads its binding, which may hold any value; (L0c) so does a call of a declaration inside a function,
 * whose binding is the carrier's cell.
 */
export function sourceFunctionCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): ts.FunctionDeclaration | undefined {
  const callee = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
  return callee !== undefined &&
    ts.isFunctionDeclaration(callee) &&
    ts.isSourceFile(callee.parent) &&
    callee.body !== undefined &&
    !preparedBindingRewritten(checker, callee.name!)
    ? callee
    : undefined;
}

/**
 * (#8378) A member read or a call whose result a library file declares `number` (`s.length`, `Number(v)`). Not a member
 * of `Number` itself: the receiver is one to the checker only, and a BigInt's `valueOf` answers the BigInt. Nor a
 * member of a built-in object that the program may have replaced (`Math.abs = …`).
 */
function libraryNumber(checker: ts.TypeChecker, globals: RealmGlobals, node: ts.Expression): boolean {
  const read = ts.isCallExpression(node) ? skipOuterExpressions(node.expression) : node;
  const receiver = isMember(read) ? skipOuterExpressions(read.expression) : undefined;
  const replaced =
    receiver !== undefined && ts.isIdentifier(receiver) && globals.isPristineGlobal(receiver)
      ? !globals.foldsBuiltinMember(receiver)
      : ts.isIdentifier(read) && !globals.isPristineGlobal(read);
  const declaration = ts.isCallExpression(node)
    ? checker.getResolvedSignature(node)?.declaration
    : isMember(node)
      ? checker.getSymbolAtLocation(node)?.valueDeclaration
      : undefined;
  return (
    !replaced &&
    declaration !== undefined &&
    declaration.getSourceFile().isDeclarationFile &&
    !(ts.isInterfaceDeclaration(declaration.parent) && declaration.parent.name.text === "Number") &&
    "type" in declaration &&
    (declaration.type as ts.TypeNode | undefined)?.kind === ts.SyntaxKind.NumberKeyword
  );
}

/** A variable of a function or a block, not a module-init global. */
function isLocal(declaration: IrModuleBindingDeclaration): declaration is ts.VariableDeclaration {
  return ts.isVariableDeclaration(declaration) && !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads");
}

/** `"abc".length`: from-ast folds it to the number. */
function isLiteralLength(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "length" &&
    ts.isStringLiteralLike(skipOuterExpressions(node.expression))
  );
}

function isMember(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * (#8049) An array literal (on this lane always the realm's, `preparedRealmLiteral`: its elements are read through the
 * realm) or a function value. Not an object literal: a data-only one's member reads are planned typed
 * (`preparedOrdinaryPropertyRead`), and any other's is a member of a value that does not carry in its function.
 */
function isRealmValue(node: ts.Expression): boolean {
  return ts.isArrayLiteralExpression(node) || isFunctionOrClassExpression(node);
}

function isFunctionOrClassExpression(node: ts.Expression): boolean {
  return ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isClassExpression(node);
}
