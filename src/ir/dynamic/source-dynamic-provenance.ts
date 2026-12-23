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
 * function and (#8532) the results of the functions it calls (`in-function`). There a value only the rest of the
 * program answers is not the dynamic value, because a local widened on a guess is boxed where from-ast lowers its
 * stores typed, while one left typed only lets from-ast refuse a mismatched store by name. (#8378) In a program that
 * holds BigInts a top-level binding answers from the program there too: an operator over it answers the carrier, which
 * only a widened local stores.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned, (#8633) the plan of a member read on what the object's literal stores), so they are answered together
 * (`leastFixpoint`): bindings that only store each other's numbers (`t = a + b; a = b; b = t`, `v = { x: x + 1 };
 * x = v.x`), and functions that only return each other's, are typed, and a dynamic value that enters such a cycle
 * anywhere widens all of it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  prepareOrdinaryObjectAccessResolver,
  type OrdinaryObjectAccess,
} from "../../frontend/builtins/prepare-ordinary-object-access.js";
import { NUMERIC_OPERATORS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { ts } from "../../ts-api.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { hasCountedArguments, hasSpreadArgument } from "../functions/counted-arguments.js";
import { someReturnedValue } from "../functions/function-returns.js";
import { isAmbientThis } from "../functions/this-binding.js";
import { callReadsBinding, preparedOtherWrites, scriptVarWrites } from "../modules/module-binding-script-var.js";
import { sourceMayPatchPrototype, sourceNamesReflectiveRoute } from "../../shared/intrinsic-prototype-writes.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding, storeRetypes } from "../modules/heterogeneous-module-bindings.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { numberCompoundBinaryOperator } from "../analysis/operand-admissibility.js";
import { stringMemberReadLowerable } from "../capability.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { irOwnedScriptVarHome } from "../modules/module-binding-script-var-home.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { isModuleInitGlobalDeclaration, moduleBindingLexicalFlags } from "../modules/module-init-vars.js";
import {
  bigIntOperandOption,
  type IrModuleBindingDeclaration,
  type IrModuleBindingResolverOptions,
  type IrScriptVarHome,
} from "../modules/module-bindings.js";
import { realmConstantRead, realmMathPlan, type RealmGlobals } from "../realm/realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { sourceNumberVectors, type SourceNumberVectors } from "./source-number-vectors.js";
import { vectorNumberStaysDynamic } from "./vector-number-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

type Carries = (expression: ts.Expression) => boolean;
/**
 * What a walk asks of a value: whether it may be the dynamic value. `"may-carry"` answers from the whole program,
 * fail-closed. `"in-function"` answers from the value's function: the checker types it `any`; it reads a
 * dynamic parameter ((#8049) a closure's too) or a local the locals' fixpoint widens; it is a member of such a value or
 * of the ambient `this`; or (#8049) it is the realm's value (`isRealmValue`) or a method call's result on a receiver
 * the checker's type does not describe (`dispatcherResult`), or (#8378) the result of a function of the program whose
 * contract is dynamic, a function value's included (`resultCarries`). It does not ask for a top-level `var`'s home, and
 * any other value from-ast may lower typed: neither is the dynamic value here. (#8668) Both questions first ask whether
 * from-ast lowers the value to a number whatever it reads (`answersNumber`). (#8378) In a program that holds BigInts
 * `in-function` asks the program of a numeric operator's operands and a member too: from-ast emits the operator by the
 * program's answer.
 */
type Question = "may-carry" | "in-function";

export interface SourceDynamicProvenance extends OrdinaryObjectAccess {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">> &
    Pick<IrModuleBindingResolverOptions, "repeatedGlobals">;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** What the function of `expression` shows of its value is that from-ast lowers it as the dynamic value. */
  readonly lowersDynamic: Carries;
  /** (#8378) The resolver's `mayBeBigInt`, for a program that holds BigInts. */
  readonly mayBeBigInt?: Carries;
  /** (#8378) The resolver's `mayAnswerBigInt`, for a program that holds BigInts. */
  readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
  /** (#8369) The program's number vectors: the empty array literals the realm does not own. */
  readonly numberVectors: SourceNumberVectors;
  /** (#8369) The resolver's question about a number out of one (`vector-number-uses.ts`). */
  readonly vectorNumberStaysDynamic: (expression: ts.Expression) => boolean;
}

/**
 * The provenance of the program `sourceFiles`, over its `startupSources` (see `irOwnedScriptVarHome`); the
 * realm's globals are asked over every source. Without a `dynamicCarrier` on the lane no `var` gets the dynamic
 * home. `resultIsDynamic` is the unannotated-result contract, which asks `carries` of each returned value;
 * `parameterIsDynamic` the parameter contract, `closureIsDynamic` a closure's all-dynamic signature. (#8378)
 * `holdsBigInts`: the program holds the realm's BigInt family, so a ToNumeric operator of a dynamic operand may answer a
 * BigInt.
 */
export function sourceDynamicProvenance(...program: DynamicProgram): SourceDynamicProvenance {
  // (#8369) An array is a number vector if nothing dynamic is stored in it, and what is read out of it is typed only
  // then. So a provenance of its own proves the vectors, all in one fixpoint; for the program's they are given.
  const { numberVectors } = provenanceWith(undefined, ...program);
  return provenanceWith(numberVectors, ...program);
}

type DynamicProgram = Parameters<typeof provenanceWith> extends [unknown, ...infer Program] ? Program : never;

function provenanceWith(
  provenVectors: SourceNumberVectors | undefined,
  { checker, oracle }: { readonly checker: ts.TypeChecker; readonly oracle?: TypeOracle },
  sourceFiles: readonly ts.SourceFile[],
  startupSources: readonly ts.SourceFile[],
  globals: RealmGlobals,
  dynamicCarrier: boolean,
  moduleExports: Pick<ModuleExports, "initializesBeforeItsReaders" | "importsItself">,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
  closureIsDynamic: (closure: ts.SignatureDeclaration | ts.JSDocSignature) => boolean,
  holdsBigInts: boolean,
): SourceDynamicProvenance {
  const typeOracle = oracle ?? checkerOracleOf(checker);
  const any = checker.getAnyType();
  const { isPristineGlobal: pristine, foldsBuiltinMember } = globals;
  const { isBigIntOperand } = bigIntOperandOption(checker);
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything, which a store answered in its function does not count. (#8113) An assignment
  // pattern or a for-of head stores the dynamic value it reads, also out of a literal source; (#8135) so does a store
  // through an object environment (`lowering/object-environment.ts`).
  const alwaysCarries = ({ target }: IdentifierWrite): boolean =>
    isAssignedByPatternOrForOfHead(target) || isInWithBody(target);
  const storeCarries = (write: IdentifierWrite, question: Question): boolean =>
    alwaysCarries(write) ||
    (write.kind === "value" ? walk(write.expr, question) : question === "may-carry" && write.kind !== "numeric");
  // A store the write list does not show: a later assignment of another JavaScript type retypes the binding (the
  // resolver's own verdict, asked of its oracle), and (#7372 2a-3) an Annex B block function of the name stores a
  // function object.
  const storesAnotherType = (declaration: ts.VariableDeclaration): boolean =>
    heterogeneousAssignmentRetypesModuleBinding(oracle ?? checker, declaration) ||
    (ts.isIdentifier(declaration.name) &&
      annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text));
  // Every store, the declaration's own included. Fail-closed: without a write list (`with`, direct `eval`) anything
  // may be stored.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean => {
    const lexical = moduleBindingLexicalFlags(declaration);
    if (lexical === 0)
      return (
        storesAnotherType(declaration) ||
        (scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, "may-carry")) ?? true)
      );
    // The initializer of a `let` or `const` is none of its writes. (#8466) A write to a `const` throws and stores
    // nothing. `with` and direct `eval` refuse at their own site, so they do not cost a binding of numbers its typed
    // global.
    const { initializer, name } = declaration;
    if (initializer !== undefined && walk(initializer, "may-carry")) return true;
    if ((lexical & ts.NodeFlags.Const) !== 0) return false;
    return (
      storesAnotherType(declaration) ||
      !ts.isIdentifier(name) ||
      (preparedOtherWrites(checker, name)?.some((write) => storeCarries(write, "may-carry")) ?? true)
    );
  };
  const classify = irOwnedScriptVarHome(
    checker,
    startupSources,
    moduleExports,
    dynamicCarrier ? storesCarry : undefined,
    entrySource,
  );
  const solved = leastFixpointOfQuestions();
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    solved,
    (initializer) => walk(initializer, "in-function"),
    (write) => storeCarries(write, "in-function"),
    (initializer, write) => storeRetypes(oracle ?? checker, initializer, write),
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
  /**
   * The result contract of the function `call` calls: a direct call's, by what the declaration returns, or (#8378) a
   * closure's (a nested declaration, a function value), by its signature. `undefined` for a member and for a callee
   * no source of the program declares.
   */
  const resultCarries = (call: ts.CallExpression): boolean | undefined => {
    const callee = sourceFunctionCallee(checker, call, true);
    if (callee !== undefined) return mayCarry(callee);
    if (isMember(skipOuterExpressions(call.expression))) return undefined;
    const closure = checker.getResolvedSignature(call)?.declaration;
    if (closure === undefined || closure.getSourceFile().isDeclarationFile) return undefined;
    // A top-level declaration that is not the callee is called through its binding, whose value may be another function.
    return isTopLevelFunction(closure) || closureIsDynamic(closure);
  };
  // (#8049) What the dispatcher answers, as far as a function shows: a member of a receiver that may be the dynamic
  // value, and the result of any call but a typed receiver's or callee's, which a built-in method answers through the
  // dispatcher whatever the checker types it (`s.substring(…)` on an inferred string), (#8378) as a function value does
  // that no source declares (`g.bind(…)`). (#8532) So is the result of a call with a spread argument that is no direct
  // call.
  const dispatcherResult = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) {
      const callee = skipOuterExpressions(node.expression);
      const typed = typedReceiver(isMember(callee) ? skipOuterExpressions(callee.expression) : callee);
      return hasSpreadArgument(node) || !typed;
    }
    return isMember(node) && (isAmbientThis(node.expression) || walk(node.expression, "in-function"));
  };
  // A receiver or callee the checker's type describes: a binding with a syntactic annotation, or a built-in global (`Math`).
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
  // (#8668) A value from-ast lowers to a number whatever it reads: a call of the unchanged `Math`, whose intrinsic
  // converts its arguments, (#7350 B3a) a constant a realm constructor holds (`Number.MAX_VALUE`), the length of a
  // typed string, and a member read planned to unbox a number.
  const answersNumber = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) return realmMathPlan(node, foldsBuiltinMember) !== undefined;
    if (!ts.isPropertyAccessExpression(node)) return false;
    if (realmConstantRead(node, pristine) !== undefined) return true;
    if (stringMemberReadLowerable(node.name.text) && isTypedString(node.expression)) return true;
    return !readsNoNumber(node);
  };
  // Asked for "no number", because a "yes" of the fixpoint must stand for the dynamic value: a read met again while it is
  // being answered counts as a number.
  const readsNoNumber = solved((read: ts.PropertyAccessExpression): boolean => {
    const result = objectAccess.preparedOrdinaryPropertyRead(read)?.resultType;
    return result?.kind !== "val" || result.val.kind !== "f64";
  });
  const isTypedString = (receiver: ts.Expression): boolean =>
    (checker.getTypeAtLocation(receiver).flags & ts.TypeFlags.StringLike) !== 0 && !walk(receiver, "may-carry");
  // (#8378) Whether an operand of a numeric operator may be a BigInt: the dynamic value may be one, whatever number the
  // checker infers for it (`a * b` of untyped operands is a number to it), unless a library declares it a number.
  const keepsMethods = holdsBigInts && !sourceFiles.some(mayReplaceMethod);
  const mayBeBigInt = (operand: ts.Expression): boolean =>
    holdsBigInts &&
    !libraryNumber(checker, globals, skipOuterExpressions(operand), carries, keepsMethods) &&
    valueCarries(operand, "may-carry");
  // Whether a numeric operator over these operands may answer a BigInt. Over a BigInt and a Number it throws, which
  // counts where the checker sees the BigInt. from-ast emits the operator by the same answer.
  const mayAnswerBigInt = (left: ts.Expression, right: ts.Expression): boolean =>
    (mayBeBigInt(left) && mayBeBigInt(right)) || isBigIntOperand(left) || isBigIntOperand(right);
  // The checker types the value `any` or (#8349) with a BigInt member: a BigInt has no representation but the carrier.
  const typedDynamic = (node: ts.Expression): boolean =>
    checker.getTypeAtLocation(node) === any || isBigIntOperand(node);
  const walk = (expression: ts.Expression, question: Question): boolean =>
    staysDynamic(expression) || valueCarries(expression, question);
  /** The value may be the dynamic value for a user that takes a number out of a number vector typed. */
  const valueCarries = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    // An `=` or `,` evaluates to its right operand, even where the checker types an assignment declaration by its left.
    if (yieldsRight(node)) return walk(node.right, question);
    if (numberVectors.isVector(node) || numberVectors.readsNumber(node)) return false;
    // Object literals and yield both reach the may-carry default. Asking TypeScript
    // for a computed generator method's contextual type can recurse through
    // the yield in its key back into the same object literal.
    if (question === "may-carry" && (ts.isObjectLiteralExpression(node) || ts.isYieldExpression(node))) return true;
    // Asked before the node's type: the checker types a nested operator by typing everything below it again.
    if (yieldsOperandOrSum(node)) return walk(node.left, question) || walk(node.right, question);
    if (ts.isBinaryExpression(node)) return operatorCarries(node);
    if (typedDynamic(node)) return true;
    // (#8587) Whatever the checker types it: a chain is lowered over dynamic values.
    if (ts.isOptionalChain(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, question) || walk(node.whenFalse, question);
    if (answersNumber(node)) return false;
    if (ts.isPrefixUnaryExpression(node)) return prefixCarries(node);
    if (ts.isPostfixUnaryExpression(node)) return mayBeBigInt(node.operand);
    const result = ts.isCallExpression(node) ? resultCarries(node) : undefined;
    if (result !== undefined) return result;
    // (#8492) An object literal is the dynamic value.
    if (question === "in-function")
      return (
        ts.isObjectLiteralExpression(node) ||
        isRealmValue(node) ||
        dispatcherResult(node) ||
        ((ts.isCallExpression(node) || isMember(node)) && mayBeBigInt(node))
      );
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals. Every other kind (members, calls of anything but a source
      // function, array literals, closures, templates with a value in them, `this`, `void`) is not modelled yet and may
      // be the dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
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
  // (#8378) A numeric operator answers a BigInt where its operands may be one; any other operator's answer is what the
  // checker types it.
  const operatorCarries = (node: ts.BinaryExpression): boolean => {
    const binary = numberCompoundBinaryOperator(node.operatorToken.kind) ?? node.operatorToken.kind;
    return Object.hasOwn(NUMERIC_OPERATORS, ts.tokenToString(binary) ?? "")
      ? mayAnswerBigInt(node.left, node.right)
      : typedDynamic(node);
  };
  const carries: Carries = (expression) => walk(expression, "may-carry");
  const otherWrites = (name: ts.Identifier): readonly IdentifierWrite[] | undefined => {
    const writes = preparedOtherWrites(checker, name);
    return writes?.some(alwaysCarries) ? undefined : writes;
  };
  const numberVectors =
    provenVectors ??
    sourceNumberVectors(
      dynamicCarrier
        ? {
            sourceFiles,
            oracle: typeOracle,
            solved,
            carries: (expression) => valueCarries(expression, "may-carry"),
            otherWrites,
            isHoisted: (declaration) => isHoistedVar(declaration, checker),
          }
        : undefined,
    );
  const staysDynamic = vectorNumberStaysDynamic({
    oracle: typeOracle,
    vectors: numberVectors,
    // While the vectors are being proven, an array counts as one that may still turn out to be a realm array: its
    // numbers then are the dynamic value either way.
    readsNumber: provenVectors?.readsNumber ?? numberVectors.mayReadNumber,
    otherWrites,
    calleeOf: (call) => sourceFunctionCallee(checker, call),
    parameterIsDynamic,
    isTypedGlobal: (declaration) =>
      isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads") && !mayCarry(declaration),
    isPristineGlobal: pristine,
  });
  const localNeedsDynamicCarrier = (declaration: ts.VariableDeclaration): boolean =>
    isLocal(declaration) && locals.widened(declaration);
  const objectAccess = prepareOrdinaryObjectAccessResolver(checker, sourceFiles, {
    carries,
    returnsDynamic: (getter) => someReturnedValue(getter.body!, carries),
    needsDynamicCarrier: localNeedsDynamicCarrier,
    realmOwnsLiterals: dynamicCarrier,
    isNumberVector: numberVectors.isVector,
  });
  return {
    bindingHomes: { scriptVarHome: bindingHome, lexicalHome: bindingHome },
    carries,
    ...(holdsBigInts && { mayBeBigInt, mayAnswerBigInt }),
    lowersDynamic: (expression) => walk(expression, "in-function"),
    numberVectors,
    vectorNumberStaysDynamic: staysDynamic,
    localNeedsDynamicCarrier,
    ...objectAccess,
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any: not one whose call reads its
 * binding (`callReadsBinding`), nor (L0c) a declaration inside a function, whose binding is the carrier's cell, nor
 * (#8532) one whose arguments are counted at run time. (#8378) An imported name's declaration is found with `imported`
 * only: the flow of its arguments does not follow it.
 */
export function sourceFunctionCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  imported = false,
): ts.FunctionDeclaration | undefined {
  const symbol = checker.getSymbolAtLocation(call.expression);
  const alias = imported && symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  const callee = (alias ? checker.getAliasedSymbol(symbol) : symbol)?.valueDeclaration;
  return callee !== undefined &&
    isTopLevelFunction(callee) &&
    callee.body !== undefined &&
    hasCountedArguments(call) &&
    !callReadsBinding(checker, callee)
    ? callee
    : undefined;
}

/**
 * (#8378) A member read or a call whose result a library file declares `number` (`s.length`, `Number(v)`). Not a member
 * of `Number` itself: the receiver is one to the checker only, and a BigInt's `valueOf` answers the BigInt. Nor a
 * member of a built-in object that the program may have replaced (`Math.abs = …`), nor one of a receiver that may be the
 * dynamic value: the checker takes `s` for a string from its default alone (`function f(s = "") { … s.length … }`).
 * Nor a method call of a string or an array in a program that may replace one of theirs (no `keepsMethods`).
 */
function libraryNumber(
  checker: ts.TypeChecker,
  globals: RealmGlobals,
  node: ts.Expression,
  carries: Carries,
  keepsMethods: boolean,
): boolean {
  const read = ts.isCallExpression(node) ? skipOuterExpressions(node.expression) : node;
  const receiver = isMember(read) ? skipOuterExpressions(read.expression) : undefined;
  const builtin = receiver !== undefined && ts.isIdentifier(receiver) && globals.isPristineGlobal(receiver);
  const replaced = builtin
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
    (declaration.type as ts.TypeNode | undefined)?.kind === ts.SyntaxKind.NumberKeyword &&
    (builtin || receiver === undefined || ((keepsMethods || !ts.isCallExpression(node)) && !carries(receiver)))
  );
}

/** (#8378) Whether `file` may give strings or arrays another method, by `String.prototype` or a route that does not spell it. */
function mayReplaceMethod(file: ts.SourceFile): boolean {
  const patches = sourceMayPatchPrototype(file, "String") || sourceMayPatchPrototype(file, "Array");
  return patches || sourceNamesReflectiveRoute(file);
}

function isTopLevelFunction(declaration: ts.Node): declaration is ts.FunctionDeclaration {
  return ts.isFunctionDeclaration(declaration) && ts.isSourceFile(declaration.parent);
}

/** A variable of a function or a block, not a module-init global. */
function isLocal(declaration: IrModuleBindingDeclaration): declaration is ts.VariableDeclaration {
  return ts.isVariableDeclaration(declaration) && !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads");
}

function isMember(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * (#8049) An array literal (on this lane always the realm's, `preparedRealmLiteral`: its elements are read through the
 * realm) or a function value.
 */
function isRealmValue(node: ts.Expression): boolean {
  return (
    ts.isArrayLiteralExpression(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isClassExpression(node)
  );
}
