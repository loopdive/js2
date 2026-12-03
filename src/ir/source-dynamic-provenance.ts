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
 * so its answer is never less dynamic than the IR's, only more (a typed value the carrier boxes). (#7687) The one
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): there an unmodelled kind the checker
 * types a number or a Boolean is taken as typed, and so is a local created with one, because widening needs evidence
 * of a dynamic value, while leaving the local typed only lets from-ast refuse a mismatched store by name.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned). Each answer is computed once per program. A question met again while it is being answered counts
 * as dynamic, which only ever moves a value into the carrier, never out of it. The exceptions are a script `var`'s
 * own direct read inside the values it stores (`x = x + 1`: if every other value is typed, so is that one) and
 * the locals answered together (`source-dynamic-locals.ts`).
 */
import { ts } from "../ts-api.js";
import { isVarDeclarationList } from "../shared/var-declaration-lists.js";
import { skipOuterExpressions, type IdentifierWrite } from "../shared/binding-writes.js";
import { preparedBindingRewritten, scriptVarWrites } from "./module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../shared/annexb-block-functions.js";
import { irOwnedScriptVarHome } from "./module-binding-script-var-home.js";
import { isModuleInitGlobalDeclaration } from "./module-init-vars.js";
import type { IrModuleBindingDeclaration, IrScriptVarHome } from "./module-bindings.js";
import { realmConstantRead } from "./realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { syntacticAnnotation } from "./select-expression-structure.js";

type Carries = (expression: ts.Expression) => boolean;
/**
 * What a walk takes for a value it cannot settle from the syntax: an expression kind it does not model, given the
 * checker's type of it, and a local, whose first value from-ast types by lowering it.
 */
interface Unsettled {
  readonly unmodelled: (type: ts.Type) => boolean;
  readonly local: (declaration: ts.VariableDeclaration) => boolean;
}

export interface SourceDynamicProvenance {
  /** The resolver's `scriptVarHome` option. */
  readonly scriptVarHome: (declaration: IrModuleBindingDeclaration) => IrScriptVarHome | undefined;
  readonly moduleLiteralVars: ReadonlySet<ts.VariableDeclaration>;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
}

/** A leaf module runs its initializer before any importing module can call back into it. */
function leafModule(
  source: ts.SourceFile,
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
): boolean {
  return (
    ts.isExternalModule(source) &&
    !resolvedDependencies?.get(source)?.length &&
    !source.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) ||
        ts.isImportEqualsDeclaration(statement) ||
        (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined),
    )
  );
}

/** A module-private `var` with a supported literal needs its value and initial undefined in one carrier. */
function collectModuleLiteralVars(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
): ReadonlySet<ts.VariableDeclaration> {
  const vars = new Set<ts.VariableDeclaration>();
  for (const source of sources) {
    if (!leafModule(source, resolvedDependencies)) continue;
    const module = checker.getSymbolAtLocation(source);
    if (!module) continue;
    const exported = new Set(
      checker
        .getExportsOfModule(module)
        .map((symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)),
    );
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement) || !isVarDeclarationList(statement.declarationList)) continue;
      if (statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.type || !ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        const initializer = skipOuterExpressions(declaration.initializer);
        if (!ts.isArrayLiteralExpression(initializer) && !ts.isStringLiteralLike(initializer)) continue;
        const symbol = checker.getSymbolAtLocation(declaration.name);
        if (symbol?.declarations?.length === 1 && symbol.valueDeclaration === declaration && !exported.has(symbol))
          vars.add(declaration);
      }
    }
  }
  return vars;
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
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.FunctionDeclaration, parameter: ts.ParameterDeclaration) => boolean,
): SourceDynamicProvenance {
  const any = checker.getAnyType();
  const moduleLiteralHomes = collectModuleLiteralVars(
    checker,
    dynamicCarrier ? startupSources : [],
    resolvedDependencies,
  );
  const homes = new Map<IrModuleBindingDeclaration, IrScriptVarHome | undefined>();
  const results = new Map<ts.FunctionDeclaration, boolean>();
  // The script `var` whose own stores are being answered.
  let ownStores: ts.VariableDeclaration | undefined;
  const answeringOwnStores = <V>(declaration: ts.VariableDeclaration | undefined, answer: () => V): V => {
    const outer = ownStores;
    ownStores = declaration;
    try {
      return answer();
    } finally {
      ownStores = outer;
    }
  };
  // A question answered on its own assumes nothing typed, so no memo rests on an assumption.
  const isolated = <V>(answer: () => V): V => answeringOwnStores(undefined, () => locals.outside(answer));
  const once = <K, V>(memo: Map<K, V>, key: K, pending: V, answer: () => V): V => {
    if (memo.has(key)) return memo.get(key)!;
    memo.set(key, pending);
    const value = isolated(answer);
    memo.set(key, value);
    return value;
  };
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything.
  const storeCarries = (write: IdentifierWrite, unsettled: Unsettled): boolean =>
    write.kind === "value" ? walk(write.expr, unsettled) : write.kind !== "numeric";
  // Every store, the declaration's own included. Fail-closed: without a write list (`with`, direct `eval`) anything
  // may be stored. (#7372 2a-3) An Annex B block function of the name stores a function object.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean => {
    if (
      ts.isIdentifier(declaration.name) &&
      annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text)
    )
      return true;
    return answeringOwnStores(
      declaration,
      () => scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, FAIL_CLOSED)) ?? true,
    );
  };
  const classify = irOwnedScriptVarHome(checker, startupSources, dynamicCarrier ? storesCarry : undefined);
  const scriptVarHome = (declaration: IrModuleBindingDeclaration) =>
    once(homes, declaration, "dynamic", () => classify(declaration));
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    (initializer) => walk(initializer, EVIDENCE),
    (write) => storeCarries(write, EVIDENCE),
    isolated,
  );
  // from-ast is the authority on a local's first value: an unannotated local it does not widen holds the dynamic
  // value exactly when that value may be it; one without an initializer (a catch binding too) starts as `undefined`.
  const beliefs = new Map<ts.VariableDeclaration, boolean>();
  const localCarries = (declaration: ts.VariableDeclaration): boolean =>
    once(
      beliefs,
      declaration,
      true,
      () =>
        syntacticAnnotation(declaration) === undefined &&
        (locals.storage(declaration).carrier ||
          declaration.initializer === undefined ||
          walk(declaration.initializer, FAIL_CLOSED)),
    );
  const FAIL_CLOSED: Unsettled = { unmodelled: () => true, local: localCarries };
  // (#7687) What widens a local: a value the checker types neither a number nor a Boolean, and a local known to hold
  // the dynamic value. A guess would box a local that from-ast lowers typed (`n = s.length`, `a = n`).
  const EVIDENCE: Unsettled = {
    unmodelled: (type) => (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) === 0,
    local: locals.read,
  };

  const bindingCarries = (node: ts.Identifier, unsettled: Unsettled): boolean => {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (declaration === undefined) return true;
    // An untyped or `any` parameter is checker `any` (above); a syntactically annotated one is typed by its
    // annotation, and the flow rule checks every argument against it. (#7354 W2) A JSDoc-tagged one is not: the
    // parameter contract says whether it holds the dynamic value.
    if (ts.isParameter(declaration))
      return ts.isFunctionDeclaration(declaration.parent) && parameterIsDynamic(declaration.parent, declaration);
    if (!ts.isVariableDeclaration(declaration)) return true;
    if (declaration === ownStores) return false;
    // A module-init global's storage is a global, whose home the classifier names: only a script `var` of the
    // program can have the dynamic home (a lexical, ES-module or ambient global is typed by its declaration, and
    // the resolver refuses a dynamic store into it). Any other variable is a local.
    return isModuleInitGlobalDeclaration(declaration, "with-for-in-heads")
      ? moduleLiteralHomes.has(declaration) || scriptVarHome(declaration) === "dynamic"
      : unsettled.local(declaration);
  };
  const callCarries = (call: ts.CallExpression, type: ts.Type, unsettled: Unsettled): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    if (callee === undefined) return unsettled.unmodelled(type);
    return once(results, callee, true, () => resultIsDynamic(callee, carries));
  };
  const walk = (expression: ts.Expression, unsettled: Unsettled): boolean => {
    const node = skipOuterExpressions(expression);
    const type = checker.getTypeAtLocation(node);
    if (type === any) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, unsettled);
    if (ts.isCallExpression(node)) return callCarries(node, type, unsettled);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, unsettled) || walk(node.whenFalse, unsettled);
    if (ts.isBinaryExpression(node)) return binaryCarries(node, unsettled);
    // (#7350 B3a) A constant a realm constructor holds (`Number.MAX_VALUE`) is folded to its number.
    if (ts.isPropertyAccessExpression(node) && realmConstantRead(node, pristine) !== undefined) return false;
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals, and the update and prefix operators whose result is a
      // number or a Boolean whatever the operand (`-v`, `!v`, `++v`, `v++`). Every other kind (members, calls of
      // anything but a source function, object and array literals, closures, templates, `this`, `void`) is not
      // modelled yet.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.PrefixUnaryExpression:
      case ts.SyntaxKind.PostfixUnaryExpression:
      case ts.SyntaxKind.DeleteExpression:
        return false;
      default:
        return unsettled.unmodelled(type);
    }
  };
  const binaryCarries = (node: ts.BinaryExpression, unsettled: Unsettled): boolean => {
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.EqualsToken:
        return walk(node.right, unsettled);
      // The value is one of the operands (`||`, `&&`, `??` and their assignments) or a dynamic `+` of them.
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.PlusEqualsToken:
        return walk(node.left, unsettled) || walk(node.right, unsettled);
      default:
        // Every other binary operator answers a number, a BigInt or a Boolean.
        return false;
    }
  };
  const carries: Carries = (expression) => walk(expression, FAIL_CLOSED);
  return {
    scriptVarHome,
    moduleLiteralVars: moduleLiteralHomes,
    carries,
    localNeedsDynamicCarrier: (declaration) =>
      !isModuleInitGlobalDeclaration(declaration, "with-for-in-heads") && locals.storage(declaration).carrier,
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
