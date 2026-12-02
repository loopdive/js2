// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 H) Where the checker's type of an expression is not its IR type on the native dynamic lane.
 *
 * A script `var` without a proven typed home lives in the dynamic carrier whatever the checker infers for it
 * (`var z = 3` read by a hoisted function holds `undefined` first), and its value stays the dynamic value
 * through everything that passes it on unchanged: a local it initialises, a function result it is returned as,
 * a call of that function, another script `var` it is stored in. Every rule that fixes an IR type from the
 * checker asks here first: the script `var` home (a typed home also needs every stored value typed), the
 * unannotated result contract, and the implicit-flow rule.
 *
 * The analysis is fail-closed: an expression kind or a binding kind it does not model may be the dynamic value,
 * so its answer is never less dynamic than the IR's, only more (a typed value the carrier boxes).
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned). Each answer is computed once per program. A question met again while it is being answered counts
 * as dynamic, which only ever moves a value into the carrier, never out of it. The exception is a binding read
 * inside the values stored into it, which is assumed typed (an {@link Assumption}): a script `var`'s own read
 * (`x = x + 1`), and (#7687) the locals answered together, so that a copy cycle of typed values (`t = a + b;
 * a = b; b = t`) stays typed while one dynamic value anywhere in it widens all of it (the least fixpoint).
 */
import { ts } from "../ts-api.js";
import { isModuleInitVarList, isTopLevelStatementDeclaration } from "../shared/var-declaration-lists.js";
import { skipOuterExpressions, type IdentifierWrite } from "../shared/binding-writes.js";
import { preparedBindingRewritten, preparedBindingWrites, scriptVarWrites } from "./module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../shared/annexb-block-functions.js";
import { irOwnedScriptVarHome } from "./module-binding-script-var-home.js";
import { syntacticAnnotation } from "./select-expression-structure.js";
import { isHoistedVar } from "./function-hoisting.js";
import type { IrModuleBindingDeclaration, IrScriptVarHome } from "./module-bindings.js";
import { realmConstantRead } from "./realm-static-call.js";

type Carries = (expression: ts.Expression) => boolean;

/**
 * A local's answer, kept together so the resolver hook and `carries` read one record and cannot disagree: `carries`,
 * its value may be the dynamic value; `carrier`, from-ast widens it to the carrier (`localNeedsDynamicCarrier`).
 */
interface LocalStorage {
  readonly carries: boolean;
  readonly carrier: boolean;
}
/** A local still being answered counts as dynamic. */
const PENDING_LOCAL: LocalStorage = { carries: true, carrier: true };

/**
 * The bindings assumed typed while a question reads them inside their own stores. `group` holds the locals answered
 * together; a local first read meanwhile joins it.
 */
interface Assumption {
  readonly typed: Set<ts.VariableDeclaration>;
  readonly group?: Map<ts.VariableDeclaration, LocalStorage>;
}

export interface SourceDynamicProvenance {
  /** The resolver's `scriptVarHome` option. */
  readonly scriptVarHome: (declaration: IrModuleBindingDeclaration) => IrScriptVarHome | undefined;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier`: the local's storage joins its later stores. */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
}

/**
 * The provenance of a program, over its `startupSources` (see `irOwnedScriptVarHome`); `pristine` is the program's
 * `pristineBuiltinGlobal`, over every source. Without a `dynamicCarrier` on the lane no script `var` gets the dynamic
 * home. `resultIsDynamic` is the unannotated-result contract, which asks `carries` of each returned value;
 * `parameterIsDynamic` the parameter contract.
 */
export function sourceDynamicProvenance(
  checker: ts.TypeChecker,
  startupSources: readonly ts.SourceFile[],
  pristine: (identifier: ts.Identifier) => boolean,
  dynamicCarrier: boolean,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.FunctionDeclaration, parameter: ts.ParameterDeclaration) => boolean,
): SourceDynamicProvenance {
  const any = checker.getAnyType();
  const homes = new Map<IrModuleBindingDeclaration, IrScriptVarHome | undefined>();
  const locals = new Map<ts.VariableDeclaration, LocalStorage>();
  const results = new Map<ts.FunctionDeclaration, boolean>();
  let assumption: Assumption | undefined;
  const assuming = <V>(next: Assumption | undefined, answer: () => V): V => {
    const outer = assumption;
    assumption = next;
    try {
      return answer();
    } finally {
      assumption = outer;
    }
  };
  // A memoized answer rests on no assumption: it sees a binding still being answered as dynamic.
  const once = <K, V>(memo: Map<K, V>, key: K, pending: V, answer: () => V): V => {
    if (memo.has(key)) return memo.get(key)!;
    memo.set(key, pending);
    const value = assuming(undefined, answer);
    memo.set(key, value);
    return value;
  };
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything.
  const storeCarries = (write: IdentifierWrite): boolean =>
    write.kind === "value" ? carries(write.expr) : write.kind !== "numeric";
  // Every store after the declaration. Fail-closed: without a write list (`with`, direct `eval`) anything may be
  // stored. (#7372 2a-3) An Annex B block function of the name stores a function object.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean =>
    (ts.isIdentifier(declaration.name) &&
      annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text)) ||
    assuming(
      { typed: new Set([declaration]) },
      () => scriptVarWrites(checker, declaration)?.some(storeCarries) ?? true,
    );
  const classify = irOwnedScriptVarHome(checker, startupSources, dynamicCarrier ? storesCarry : undefined);
  const scriptVarHome = (declaration: IrModuleBindingDeclaration) =>
    once(homes, declaration, "dynamic", () => classify(declaration));

  // (#7687) A local whose stores after the declaration may give it another type than its first value: one the lane
  // has no typed slot for, or a store that may be the dynamic value. Its storage is the join of them all. Fail-closed:
  // without a write list (the checker binds no symbol to the name) anything may be stored.
  const laterStoresNeedCarrier = (declaration: ts.VariableDeclaration): boolean => {
    if (!isUnannotatedLocal(declaration)) return false;
    const stores = preparedBindingWrites(checker, declaration.name)?.filter(
      (write) => write.target !== declaration.name,
    );
    return (
      stores === undefined || (stores.length > 0 && (slotlessValue(checker, declaration) || stores.some(storeCarries)))
    );
  };
  // from-ast types a local from the value it is created with (or its syntactic annotation, never a JSDoc tag:
  // `syntacticAnnotation`) unless the resolver widens it to the carrier: a hoisted `var` (read before it is
  // written) or a local whose later stores need it. A local without an initializer (a catch binding too) starts
  // as `undefined`.
  const localAnswer = (declaration: ts.VariableDeclaration): LocalStorage => {
    const carrier = dynamicCarrier && (isHoistedVar(declaration, checker) || laterStoresNeedCarrier(declaration));
    return {
      carrier,
      carries:
        syntacticAnnotation(declaration) === undefined &&
        (carrier || declaration.initializer === undefined || carries(declaration.initializer)),
    };
  };
  // The least fixpoint over `first` and the locals its stores read, transitively: all start assumed typed, and one
  // whose value may then be the dynamic value leaves the assumption, until none does. Each pass answers every
  // member, so the last one answers all of them under the final assumption.
  const answerLocals = (first: ts.VariableDeclaration): LocalStorage => {
    const typed = new Set([first]);
    const group = new Map([[first, PENDING_LOCAL]]);
    assuming({ typed, group }, () => {
      for (let changed = true; changed; ) {
        changed = false;
        for (const local of group.keys()) {
          const answer = localAnswer(local);
          group.set(local, answer);
          if (answer.carries && typed.delete(local)) changed = true;
        }
      }
    });
    group.forEach((answer, local) => locals.set(local, answer));
    return group.get(first)!;
  };
  const localStorage = (declaration: ts.VariableDeclaration) =>
    once(locals, declaration, PENDING_LOCAL, () => answerLocals(declaration));
  const localCarries = (declaration: ts.VariableDeclaration): boolean => {
    const joining = assumption;
    if (joining?.group === undefined || locals.has(declaration)) return localStorage(declaration).carries;
    joining.group.set(declaration, PENDING_LOCAL);
    joining.typed.add(declaration);
    locals.set(declaration, PENDING_LOCAL);
    return false;
  };

  const bindingCarries = (node: ts.Identifier): boolean => {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (declaration === undefined) return true;
    // An untyped or `any` parameter is checker `any` (above); a syntactically annotated one is typed by its
    // annotation, and the flow rule checks every argument against it. (#7354 W2) A JSDoc-tagged one is not: the
    // parameter contract says whether it holds the dynamic value.
    if (ts.isParameter(declaration))
      return ts.isFunctionDeclaration(declaration.parent) && parameterIsDynamic(declaration.parent, declaration);
    if (!ts.isVariableDeclaration(declaration)) return true;
    if (assumption?.typed.has(declaration)) return false;
    // A top-level declaration's storage is a global, whose home the classifier names: only a script `var` of the
    // program can have the dynamic home (a lexical, ES-module or ambient global is typed by its declaration, and
    // the resolver refuses a dynamic store into it). Any other variable is a local.
    return isScriptVar(declaration) ? scriptVarHome(declaration) === "dynamic" : localCarries(declaration);
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    if (callee === undefined) return true;
    return once(results, callee, true, () => resultIsDynamic(callee, carries));
  };
  // Fail-closed: a kind not modelled here may be the dynamic value.
  const carries = (expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    if (checker.getTypeAtLocation(node) === any) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node);
    if (ts.isCallExpression(node)) return callCarries(node);
    if (ts.isConditionalExpression(node)) return carries(node.whenTrue) || carries(node.whenFalse);
    if (ts.isBinaryExpression(node)) return binaryCarries(node);
    // (#7350 B3a) A constant a realm constructor holds (`Number.MAX_VALUE`) is folded to its number.
    if (ts.isPropertyAccessExpression(node) && realmConstantRead(node, pristine) !== undefined) return false;
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals, and the prefix operators whose result is a number or a
      // Boolean whatever the operand (`-v`, `!v`, `++v`). Every other kind (members, calls of anything but a source
      // function, object and array literals, closures, templates, `this`, `void`) is not modelled yet and may be the
      // dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.PrefixUnaryExpression:
      case ts.SyntaxKind.DeleteExpression:
        return false;
      default:
        return true;
    }
  };
  const binaryCarries = (node: ts.BinaryExpression): boolean => {
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.EqualsToken:
        return carries(node.right);
      // The value is one of the operands (`||`, `&&`, `??` and their assignments) or a dynamic `+` of them.
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.PlusEqualsToken:
        return carries(node.left) || carries(node.right);
      default:
        // Every other binary operator answers a number, a BigInt or a Boolean.
        return false;
    }
  };
  return {
    scriptVarHome,
    carries,
    localNeedsDynamicCarrier: (declaration) => !isScriptVar(declaration) && localStorage(declaration).carrier,
  };
}

/** (#7372) A script `var`, its storage a global: a top-level statement's, or one nested in top-level code. */
function isScriptVar(declaration: ts.VariableDeclaration): boolean {
  return isTopLevelStatementDeclaration(declaration) || isModuleInitVarList(declaration.parent, "with-for-in-heads");
}

function isUnannotatedLocal(
  declaration: ts.VariableDeclaration,
): declaration is ts.VariableDeclaration & { readonly name: ts.Identifier } {
  return (
    ts.isIdentifier(declaration.name) && syntacticAnnotation(declaration) === undefined && !isScriptVar(declaration)
  );
}

/**
 * (#7354 L0b) A first value the lane has no typed slot for: a string (its representation is the program's own type),
 * and (#7687) `undefined` or `null`, which the local would be bound to by tag.
 */
function slotlessValue(checker: ts.TypeChecker, declaration: ts.VariableDeclaration): boolean {
  const { initializer } = declaration;
  return (
    initializer !== undefined &&
    (checker.getTypeAtLocation(initializer).flags &
      (ts.TypeFlags.StringLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) !==
      0
  );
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
