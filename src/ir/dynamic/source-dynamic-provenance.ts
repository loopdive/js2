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
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): only a value that from-ast is known to
 * lower as the dynamic value (`in-function`) does, because a local widened on a guess is boxed where from-ast lowers
 * its stores typed, while one left typed only lets from-ast refuse a mismatched store by name.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned, (#8633) the plan of a member read on what the object's literal stores), so they are answered together
 * (`leastFixpoint`): bindings that only store each other's numbers (`t = a + b; a = b; b = t`, `v = { x: x + 1 };
 * x = v.x`), and functions that only return each other's, are typed, and a dynamic value that enters such a cycle
 * anywhere widens all of it.
 */
import { jsTagsOfFact, type TypeOracle } from "../../checker/oracle.js";
import {
  prepareOrdinaryObjectAccessResolver,
  type OrdinaryObjectAccess,
} from "../../frontend/builtins/prepare-ordinary-object-access.js";
import { ts } from "../../ts-api.js";
import { aliasedSymbolAt } from "../../shared/aliased-symbol.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { someReturnedValue } from "../functions/function-returns.js";
import { callReadsBinding, preparedOtherWrites, scriptVarWrites } from "../modules/module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding, storeRetypes } from "../modules/heterogeneous-module-bindings.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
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
import { answersRealmNumber, realmConstantRead, type RealmGlobals } from "../realm/realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { sourceNumberVectors, type SourceNumberVectors } from "./source-number-vectors.js";
import { vectorNumberStaysDynamic } from "./vector-number-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

type Carries = (expression: ts.Expression) => boolean;
/**
 * What a walk asks of a value: whether it may be the dynamic value. `"may-carry"` answers from the whole program,
 * fail-closed. `"in-function"` answers what from-ast is known to lower as the dynamic value: the checker types it
 * `any`; it reads a dynamic parameter ((#8049) a closure's too), a local the locals' fixpoint widens or (#8856) a
 * module-init global in its dynamic home; it is one of `DYNAMIC_KINDS` or a member of such a value; (#8817) it joins
 * values of several JavaScript types; or (#8856) it is what the dispatcher answers (`dispatcherResult`). Any other value
 * from-ast may lower typed: it is not the dynamic value here. (#8668) Both questions first ask whether from-ast lowers
 * the value to a number whatever it reads (`answersNumber`).
 */
type Question = "may-carry" | "in-function";

/**
 * What from-ast always lowers as the dynamic value: (#8817) `this`, whoever binds it (`environmentRead`), and (#8049)
 * the values the realm makes. An array literal here is always the realm's: `sourceNumberVectors` has the others.
 */
const DYNAMIC_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.NewExpression,
]);

export interface SourceDynamicProvenance extends OrdinaryObjectAccess {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">> &
    Pick<IrModuleBindingResolverOptions, "repeatedGlobals">;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** from-ast is known to lower `expression` as the dynamic value. */
  readonly lowersDynamic: Carries;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
  /** (#8369) The program's number vectors: the empty array literals the realm does not own. */
  readonly numberVectors: SourceNumberVectors;
  /** (#8369) The resolver's question about a number out of one (`vector-number-uses.ts`). */
  readonly vectorNumberStaysDynamic: (expression: ts.Expression) => boolean;
}

/**
 * The provenance of the program `sourceFiles`, over its `startupSources` (see `irOwnedScriptVarHome`); the
 * realm's globals and conversions are asked over every source. Without a `dynamicCarrier` on the lane no `var` gets the
 * dynamic home. `resultIsDynamic` is the unannotated-result contract, which asks `carries` of each returned value;
 * `parameterIsDynamic` the parameter contract; `closureIsDynamic` whether a closure has the all-dynamic signature.
 */
export function sourceDynamicProvenance(...program: DynamicProgram): SourceDynamicProvenance {
  // (#8369) An array is a number vector if nothing dynamic is stored in it, and what is read out of it is typed only
  // then. So a provenance of its own proves the vectors, all in one fixpoint; for the program's they are given.
  const { numberVectors } = provenanceWith(undefined, ...program);
  return provenanceWith(numberVectors, ...program);
}

/** The realm's globals, and which direct calls of its conversions answer a typed value. */
type RealmCalls = RealmGlobals & {
  readonly preparedTypedConversionCall: (call: ts.CallExpression) => boolean;
};

type DynamicProgram = Parameters<typeof provenanceWith> extends [unknown, ...infer Program] ? Program : never;

function provenanceWith(
  provenVectors: SourceNumberVectors | undefined,
  { checker, oracle }: { readonly checker: ts.TypeChecker; readonly oracle?: TypeOracle },
  sourceFiles: readonly ts.SourceFile[],
  startupSources: readonly ts.SourceFile[],
  { isPristineGlobal: pristine, foldsBuiltinMember, preparedTypedConversionCall }: RealmCalls,
  dynamicCarrier: boolean,
  moduleExports: Pick<ModuleExports, "initializesBeforeItsReaders" | "importsItself">,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
  closureIsDynamic: (declaration: ts.SignatureDeclaration) => boolean,
): SourceDynamicProvenance {
  const typeOracle = oracle ?? checkerOracleOf(checker);
  const any = checker.getAnyType();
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

  const bindingCarries = (node: ts.Identifier, question: Question): boolean => {
    if (readsScriptVarProperty?.(node)) return true;
    // The realm's own object (`Math`, `Uint8Array`) is the dynamic value, also through an alias or a conditional, so a
    // call or a `new` of it goes through the dispatcher whatever overloads the lib declares.
    if (dynamicCarrier && pristine(node) && (checker.getTypeAtLocation(node).flags & ts.TypeFlags.Object) !== 0)
      return true;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    // A name without a declaration (`arguments`, an absent global) is the dynamic value, on both questions.
    if (declaration === undefined) return true;
    // An untyped or `any` parameter is checker `any` (above); a syntactically annotated one is typed by its
    // annotation, and the flow rule checks every argument against it. (#7354 W2) A JSDoc-tagged one is not: the
    // parameter contract says whether it holds the dynamic value, (#8049) a closure's as a declaration's.
    if (ts.isParameter(declaration)) return parameterIsDynamic(declaration.parent, declaration);
    if (!ts.isVariableDeclaration(declaration)) return true;
    // A module-init global holds the dynamic value where the classifier gives it the dynamic home: a `var`, (#8433) a
    // `let` or `const`, (#7372) a `var` nested in top-level code. Any other variable is a local.
    return question === "in-function" && isLocal(declaration) ? locals.carries(declaration) : mayCarry(declaration);
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    return callee === undefined || mayCarry(callee);
  };
  // (#8049) What the dispatcher answers: a member of a receiver that may be the dynamic value, and (#8856) the result of
  // a call that from-ast does not lower to a call of typed code.
  const dispatcherResult = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) return callsDispatcher(node);
    return isMember(node) && walk(node.expression, "in-function");
  };
  // Any method call but an annotated receiver's is the dispatcher's, which a built-in method answers through it whatever
  // the checker types it (`s.substring(…)` on an inferred string, `Object.keys(o)`; not `Math`'s, `answersNumber`). (#8856)
  // Of the others these answer typed: a conversion of the realm, a source function with a typed result, and a closure
  // whose signature is annotated.
  const callsDispatcher = (call: ts.CallExpression): boolean => {
    const callee = skipOuterExpressions(call.expression);
    if (isMember(callee)) return !isAnnotatedBinding(skipOuterExpressions(callee.expression));
    if (preparedTypedConversionCall(call)) return false;
    if (sourceFunctionCallee(checker, call) !== undefined) return callCarries(call);
    const target = checker.getResolvedSignature(call)?.declaration;
    return !ts.isFunctionLike(target) || target.getSourceFile().isDeclarationFile || closureIsDynamic(target);
  };
  const isAnnotatedBinding = (receiver: ts.Expression): boolean => {
    if (!ts.isIdentifier(receiver) || pristine(receiver)) return false;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    return (
      declaration !== undefined &&
      (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) &&
      syntacticAnnotation(declaration) !== undefined
    );
  };
  // (#8668) A value from-ast lowers to a number whatever it reads: a call of the unchanged `Math`, whose intrinsic
  // converts its arguments, (#7350 B3a) a constant a realm constructor holds (`Number.MAX_VALUE`), the length of a
  // typed string, and a member read planned to unbox a number.
  const answersNumber = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) return answersRealmNumber(node, foldsBuiltinMember);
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
  // (#8817) Typed values of several JavaScript types (`c ? "a" : 1`, `s || 1`) have no typed slot: from-ast joins them
  // as the dynamic value. `may-carry` leaves them to the rules about a binding's stores (`storeRetypes`).
  const joinCarries = (join: ts.Expression, one: ts.Expression, other: ts.Expression, question: Question): boolean =>
    walk(one, question) ||
    walk(other, question) ||
    (question === "in-function" && jsTagsOfFact(typeOracle.typeFactOf(join)).size > 1);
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
    // (#8349) A value the checker types with a BigInt member is the carrier: a BigInt has no other representation,
    // whichever operator or binding answers it.
    if (checker.getTypeAtLocation(node) === any || isBigIntOperand(node)) return true;
    // (#8587) Whatever the checker types it: a chain is lowered over dynamic values.
    if (ts.isOptionalChain(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return joinCarries(node, node.whenTrue, node.whenFalse, question);
    if (ts.isBinaryExpression(node))
      return yieldsOperandOrSum(node) && joinCarries(node, node.left, node.right, question);
    if (answersNumber(node)) return false;
    if (question === "in-function") return DYNAMIC_KINDS.has(node.kind) || dispatcherResult(node);
    if (ts.isCallExpression(node)) return callCarries(node);
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals, and the unary operators whose result is a number or a
      // Boolean whatever the operand (`-v`, `!v`, `++v`, (#8668) `v++`). Every other kind (members, calls of anything
      // but a source function, array literals, closures, templates with a value in them, `this`, `void`) is not
      // modelled yet and may be the dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.PrefixUnaryExpression:
      case ts.SyntaxKind.PostfixUnaryExpression:
      case ts.SyntaxKind.DeleteExpression:
        return false;
      default:
        return true;
    }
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
    lowersDynamic: (expression) => walk(expression, "in-function"),
    numberVectors,
    vectorNumberStaysDynamic: staysDynamic,
    localNeedsDynamicCarrier,
    ...objectAccess,
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any, (#8856) an imported one too: not one
 * whose call reads its binding (`callReadsBinding`), nor (L0c) a declaration inside a function, whose binding is the
 * carrier's cell.
 */
export function sourceFunctionCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): ts.FunctionDeclaration | undefined {
  const callee = aliasedSymbolAt(checker, call.expression)?.valueDeclaration;
  return callee !== undefined &&
    ts.isFunctionDeclaration(callee) &&
    ts.isSourceFile(callee.parent) &&
    callee.body !== undefined &&
    !callReadsBinding(checker, callee)
    ? callee
    : undefined;
}

/** A variable of a function or a block, not a module-init global. */
function isLocal(declaration: IrModuleBindingDeclaration): declaration is ts.VariableDeclaration {
  return ts.isVariableDeclaration(declaration) && !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads");
}

function isMember(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}
