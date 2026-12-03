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
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): that needs evidence of a dynamic
 * value (`evident`), because a local widened on a guess is boxed where from-ast lowers its stores typed, while one
 * left typed only lets from-ast refuse a mismatched store by name.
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
import { isReceiverBindingFunction } from "../shared/body-references-own-this.js";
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
 * What a walk asks of a value: `MAY_CARRY`, fail-closed, whether it may be the dynamic value; `EVIDENT`, whether it
 * is known to be: the checker types it `any`, it reads a dynamic parameter or a local known to hold one, or it is a
 * member of such a value or of the ambient `this`. The evident walk asks no program-wide question (a script `var`'s
 * home, a function's result), so a local's answer depends on the locals of its function only.
 */
type Question = "may-carry" | "evident";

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
  const once = <K, V>(memo: Map<K, V>, key: K, pending: V, answer: () => V): V => {
    if (memo.has(key)) return memo.get(key)!;
    memo.set(key, pending);
    const value = answeringOwnStores(undefined, answer);
    memo.set(key, value);
    return value;
  };
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything, which is no evidence that it is the dynamic value.
  const storeCarries = (write: IdentifierWrite, question: Question): boolean =>
    write.kind === "value" ? walk(write.expr, question) : question === "may-carry" && write.kind !== "numeric";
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
      () => scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, "may-carry")) ?? true,
    );
  };
  const classify = irOwnedScriptVarHome(checker, startupSources, dynamicCarrier ? storesCarry : undefined);
  const scriptVarHome = (declaration: IrModuleBindingDeclaration) =>
    once(homes, declaration, "dynamic", () => classify(declaration));
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    (initializer) => walk(initializer, "evident"),
    (write) => storeCarries(write, "evident"),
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
          walk(declaration.initializer, "may-carry")),
    );

  const bindingCarries = (node: ts.Identifier, question: Question): boolean => {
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
    if (!isModuleInitGlobalDeclaration(declaration, "with-for-in-heads"))
      return question === "evident" ? locals.evident(declaration) : localCarries(declaration);
    return (
      question === "may-carry" && (moduleLiteralHomes.has(declaration) || scriptVarHome(declaration) === "dynamic")
    );
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    if (callee === undefined) return true;
    return once(results, callee, true, () => resultIsDynamic(callee, carries));
  };
  const walk = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    if (checker.getTypeAtLocation(node) === any) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, question) || walk(node.whenFalse, question);
    if (ts.isBinaryExpression(node)) return binaryCarries(node, question);
    // Nothing else is evidence: whatever the checker types, from-ast may lower it typed.
    if (question === "evident") return readsDynamicReceiver(node);
    if (ts.isCallExpression(node)) return callCarries(node);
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
  // A member of a dynamic receiver, and the result of a call through one, come from the dynamic dispatcher whatever
  // the checker types them (`this.pos` in a constructor function's method).
  const readsDynamicReceiver = (node: ts.Expression): boolean => {
    const access = ts.isCallExpression(node) ? skipOuterExpressions(node.expression) : node;
    if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return false;
    return isAmbientThis(access.expression) || walk(access.expression, "evident");
  };
  const binaryCarries = (node: ts.BinaryExpression, question: Question): boolean => {
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.EqualsToken:
        return walk(node.right, question);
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
      default:
        // Every other binary operator answers a number, a BigInt or a Boolean.
        return false;
    }
  };
  const carries: Carries = (expression) => walk(expression, "may-carry");
  return {
    scriptVarHome,
    moduleLiteralVars: moduleLiteralHomes,
    carries,
    localNeedsDynamicCarrier: (declaration) =>
      !isModuleInitGlobalDeclaration(declaration, "with-for-in-heads") && locals.storage(declaration).carrier,
  };
}

/**
 * The `this` of a function that is no class member, which this lane binds through `dyn.current_this`: the dynamic
 * receiver. An arrow function inherits it.
 */
function isAmbientThis(node: ts.Expression): boolean {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
  const binder = ts.findAncestor(node, (ancestor) => isReceiverBindingFunction(ancestor) || ts.isClassLike(ancestor));
  return binder !== undefined && (ts.isFunctionExpression(binder) || ts.isFunctionDeclaration(binder));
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
