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
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): that asks whether from-ast lowers the
 * value as the dynamic value (`lowers-dynamic`), where a value not modelled is not, because a local widened on a guess is
 * boxed where from-ast lowers its stores typed, while one left typed only lets from-ast refuse a mismatched store by
 * name.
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
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { someReturnedValue } from "../functions/function-returns.js";
import { preparedOtherWrites, scriptVarWrites } from "../modules/module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding, storeRetypes } from "../modules/heterogeneous-module-bindings.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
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
import type { RealmGlobals } from "../realm/realm-static-call.js";
import { sourceDynamicAnswers, sourceFunctionCallee, type Question } from "./source-dynamic-answers.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { sourceNumberAnswers } from "./source-number-answers.js";
import { sourceNumberVectors, type SourceNumberVectors } from "./source-number-vectors.js";
import { vectorNumberStaysDynamic } from "./vector-number-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

type Carries = (expression: ts.Expression) => boolean;
/** Whether a function's contract makes a value the dynamic value, whatever kind of function it is. */
export interface DynamicContracts {
  /** Its result: an unannotated one asks `carries` of each returned value. */
  readonly resultIsDynamic: (declaration: ts.SignatureDeclaration, carries: Carries) => boolean;
  readonly parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean;
}

export interface SourceDynamicProvenance extends OrdinaryObjectAccess {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">> &
    Pick<IrModuleBindingResolverOptions, "repeatedGlobals">;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** What the function of `expression` shows of its value is that from-ast lowers it as the dynamic value. */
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
 * realm's globals are asked over every source. Without a `dynamicCarrier` on the lane no `var` gets the dynamic
 * home.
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
  { resultIsDynamic, parameterIsDynamic }: DynamicContracts,
): SourceDynamicProvenance {
  const typeOracle = oracle ?? checkerOracleOf(checker);
  const pristine = globals.isPristineGlobal;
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
  const carries: Carries = (expression) => walk(expression, "may-carry");
  const lowersDynamic: Carries = (expression) => walk(expression, "lowers-dynamic");
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    solved,
    lowersDynamic,
    (write) => storeCarries(write, "lowers-dynamic"),
    (initializer, write) => storeRetypes(oracle ?? checker, initializer, write),
  );
  /**
   * What a declaration holds, or a function answers, may be the dynamic value. from-ast is the authority on a local's
   * first value: an unannotated local it does not widen holds the dynamic value exactly when that value may be it; one
   * without an initializer (a catch binding too) starts as `undefined`.
   */
  const mayCarry = solved((declaration: IrModuleBindingDeclaration | ts.FunctionLikeDeclaration): boolean => {
    if (ts.isFunctionLike(declaration)) return resultIsDynamic(declaration, carries);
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
    return question === "lowers-dynamic" && isLocal(declaration) ? locals.carries(declaration) : mayCarry(declaration);
  };
  const answersNumber = sourceNumberAnswers({
    checker,
    globals,
    solved,
    carries,
    plannedRead: (read) => objectAccess.preparedOrdinaryPropertyRead(read),
  });
  const answers = sourceDynamicAnswers({
    checker,
    isPristineGlobal: pristine,
    lowersDynamic,
    resultCarries: mayCarry,
  });
  // (#8817) Typed values of several JavaScript types (`c ? "a" : 1`, `s || 1`) have no typed slot: from-ast joins them
  // as the dynamic value. `may-carry` leaves them to the rules about a binding's stores (`storeRetypes`).
  const joinCarries = (join: ts.Expression, one: ts.Expression, other: ts.Expression, question: Question): boolean =>
    walk(one, question) ||
    walk(other, question) ||
    (question === "lowers-dynamic" && jsTagsOfFact(typeOracle.typeFactOf(join)).size > 1);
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
    // (#8817) The checker's error type counts as `any`: it stands for a member it does not find (`B.W = f; new B.W()`).
    if ((checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any) !== 0 || isBigIntOperand(node)) return true;
    // (#8587) Whatever the checker types it: a chain is lowered over dynamic values.
    if (ts.isOptionalChain(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return joinCarries(node, node.whenTrue, node.whenFalse, question);
    if (ts.isBinaryExpression(node))
      return yieldsOperandOrSum(node) && joinCarries(node, node.left, node.right, question);
    if (answersNumber(node)) return false;
    if (ts.isCallExpression(node)) return answers.callCarries(node, question);
    if (question === "lowers-dynamic") return answers.leafLowersDynamic(node);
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
    lowersDynamic,
    numberVectors,
    vectorNumberStaysDynamic: staysDynamic,
    localNeedsDynamicCarrier,
    ...objectAccess,
  };
}

/** A variable of a function or a block, not a module-init global. */
function isLocal(declaration: IrModuleBindingDeclaration): declaration is ts.VariableDeclaration {
  return ts.isVariableDeclaration(declaration) && !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads");
}
