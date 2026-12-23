// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2856 Capability C — checker-backed module-binding identity shared by the
// selector and AST→IR builder. This module is deliberately leaf-shaped so the
// fallback gate can import it without pulling in codegen/index.ts.

import { updatedIdentifier, isJsPropertyDeclarationTarget, stripParens } from "../../shared/binding-writes.js";
import { isExternalDeclaredClass, typeHasBigIntMember } from "../../checker/type-mapper.js";
import { checkerOracleOf, type TypeOracle, type UndefinedRead } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { dynamicCallArgumentAdmissible, type OperandFamily } from "../analysis/operand-admissibility.js";
import * as bindingValue from "./module-binding-value-kinds.js";
import { updateRetypesModuleBinding } from "./update-retyped-bindings.js";
import { isBoundedPreparedAccessorClass } from "../classes/class-accessor-safety.js";
import { irModuleGlobalBindingId, irModuleTdzGlobalBindingId } from "../abi-bindings.js";
import {
  irPreparedNestedOrdinaryClass,
  irPreparedNestedOrdinaryClassBindingName,
  type IrBindingId,
  type IrClassId,
  type IrNestedClassFieldCallAdmission,
  type IrSourceId,
  type IrUnitId,
} from "../identity.js";
import type { IrClassShape } from "../nodes.js";
import type { IrSelectionOptions } from "../selection-options.js";
import type { BigIntOperandPredicate } from "../dynamic/bigint-operand-refusal.js";
import { makeFnctorArrayMethodPlan, type IrFnctorArrayMethodPlan } from "../classes/fnctor-array-method.js";
export type { IrFnctorArrayMethodPlan } from "../classes/fnctor-array-method.js";
import { heterogeneousAssignmentRetypesModuleBinding } from "./heterogeneous-module-bindings.js";
import {
  certifiedScriptVarKind,
  certifiedScriptVarUse,
  certifiedScriptVarWriteMatches,
} from "./module-binding-certified-homes.js";
import { stringBindingReadIsValue } from "./module-binding-string.js";
import {
  carrierLeafReads,
  isModuleInitGlobalDeclaration,
  moduleBindingDeclarationOrder,
  moduleBindingLexicalFlags as lexicalFlags,
} from "./module-init-vars.js";
import {
  withBodyReferenceSymbol,
  isTopLevelStatementDeclaration,
  type ScriptVarModel,
} from "../../shared/var-declaration-lists.js";
import {
  IrPlanningIdentityInvariantError,
  requireIrPlanningOwnerUnitId,
  requireIrPlanningSourceId,
  type IrPlanningIdentityContext,
  type IrPlanningIdentityInvariantCode,
} from "../planning-identity.js";

export type IrPrimitiveExpressionFamily = "number" | "boolean" | "string";
export type IrDeclaredPrimitiveExpressionFamily = IrPrimitiveExpressionFamily | "primitive-union";

export type IrLegacyLocalClassExpressionResolver = (expression: ts.Expression) => string | undefined;

/** Exact local-class evidence retained across the legacy class-name seam. */
export interface IrLocalClassExpressionIdentity {
  readonly classId: IrClassId;
  readonly legacyName: string;
}

export type IrLocalClassExpressionResolver = (expression: ts.Expression) => IrLocalClassExpressionIdentity | undefined;

function planningInvariant(code: IrPlanningIdentityInvariantCode, message: string): never {
  throw new IrPlanningIdentityInvariantError(code, message);
}

function rethrowPlanningInvariant(error: unknown): void {
  if (error instanceof IrPlanningIdentityInvariantError) throw error;
}

/**
 * Build a checker-backed resolver from an expression's exact instance type to
 * one projected top-level source class. Textual names are deliberately not a
 * fallback: aliases, duplicate declarations, constructor objects, and
 * unprojected classes must not acquire class-instance evidence by spelling.
 */
export function makeIrLocalClassExpressionResolver(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  projectedShapes: ReadonlyMap<string, IrClassShape>,
): IrLegacyLocalClassExpressionResolver;
export function makeIrLocalClassExpressionResolver(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  projectedShapes: ReadonlyMap<string, IrClassShape>,
  identityContext: IrPlanningIdentityContext,
  fieldCallAdmission?: IrNestedClassFieldCallAdmission,
): IrLocalClassExpressionResolver;
export function makeIrLocalClassExpressionResolver(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  projectedShapes: ReadonlyMap<string, IrClassShape>,
  identityContext?: IrPlanningIdentityContext,
  fieldCallAdmission?: IrNestedClassFieldCallAdmission,
): IrLegacyLocalClassExpressionResolver | IrLocalClassExpressionResolver {
  if (identityContext) {
    return makeIrIdentityLocalClassExpressionResolver(
      checker,
      sourceFile,
      projectedShapes,
      identityContext,
      fieldCallAdmission,
    );
  }
  return makeIrLegacyLocalClassExpressionResolver(checker, sourceFile, projectedShapes);
}

/** Existing name-projected resolver retained for the temporary class-shape API. */
export function makeIrLegacyLocalClassExpressionResolver(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  projectedShapes: ReadonlyMap<string, IrClassShape>,
): IrLegacyLocalClassExpressionResolver {
  const declarations: { readonly name: string; readonly symbol: ts.Symbol }[] = [];
  const nameCounts = new Map<string, number>();
  const symbolCounts = new Map<ts.Symbol, number>();
  for (const statement of sourceFile.statements) {
    if (!ts.isClassDeclaration(statement) || !statement.name) continue;
    const name = statement.name.text;
    const shape = projectedShapes.get(name);
    if (!shape || shape.className !== name) continue;
    const symbol = checker.getSymbolAtLocation(statement.name);
    if (!symbol) continue;
    declarations.push({ name, symbol });
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    symbolCounts.set(symbol, (symbolCounts.get(symbol) ?? 0) + 1);
  }

  const classNameBySymbol = new Map<ts.Symbol, string>();
  for (const declaration of declarations) {
    if (nameCounts.get(declaration.name) !== 1 || symbolCounts.get(declaration.symbol) !== 1) continue;
    classNameBySymbol.set(declaration.symbol, declaration.name);
  }

  const exactProjectedType = (expression: ts.Expression): string | undefined => {
    try {
      const type = checker.getTypeAtLocation(expression);
      if (
        type.isUnionOrIntersection() ||
        type.aliasSymbol !== undefined ||
        (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.Never)) !==
          0 ||
        type.getCallSignatures().length !== 0 ||
        type.getConstructSignatures().length !== 0
      ) {
        return undefined;
      }
      const symbol = type.getSymbol();
      return symbol ? classNameBySymbol.get(symbol) : undefined;
    } catch {
      return undefined;
    }
  };

  const resolveExpression = (rawExpression: ts.Expression, seen: Set<ts.VariableDeclaration>): string | undefined => {
    let expression = stripParens(rawExpression);
    while (
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression)
    ) {
      expression = stripParens(expression.expression);
    }

    const projected = exactProjectedType(expression);
    if (!projected) return undefined;
    if (ts.isConditionalExpression(expression)) {
      const whenTrue = resolveExpression(expression.whenTrue, new Set(seen));
      const whenFalse = resolveExpression(expression.whenFalse, new Set(seen));
      return whenTrue === projected && whenFalse === projected ? projected : undefined;
    }
    if (!ts.isIdentifier(expression)) return projected;

    const symbol = checker.getSymbolAtLocation(expression);
    const declaration = symbol?.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration)) {
      if (seen.has(declaration) || !declaration.initializer || (declaration.parent.flags & ts.NodeFlags.Const) === 0) {
        return undefined;
      }
      seen.add(declaration);
      return resolveExpression(declaration.initializer, seen) === projected ? projected : undefined;
    }
    if (declaration && ts.isParameter(declaration)) {
      const typeNode = declaration.type;
      return typeNode &&
        ts.isTypeReferenceNode(typeNode) &&
        ts.isIdentifier(typeNode.typeName) &&
        typeNode.typeName.text === projected
        ? projected
        : undefined;
    }
    // Binding elements, imports, and other alias-like value declarations need
    // their own producer proof before they can become class-instance evidence.
    if (declaration) return undefined;
    return projected;
  };

  return (expression) => resolveExpression(expression, new Set());
}

/** Explicit structural factory; the four-argument overload above is equivalent. */
export function makeIrIdentityLocalClassExpressionResolver(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  projectedShapes: ReadonlyMap<string, IrClassShape>,
  identityContext: IrPlanningIdentityContext,
  /** (#3522 F4) The one proof-derived admitted-class marker; never recomputed here. */
  fieldCallAdmission?: IrNestedClassFieldCallAdmission,
): IrLocalClassExpressionResolver {
  const sourceId = requireIrPlanningSourceId(identityContext, sourceFile);
  if (identityContext.sourceFileBySourceId.get(sourceId) !== sourceFile) {
    return planningInvariant(
      "source-record-mismatch",
      `local-class source ${sourceFile.fileName} does not resolve back to the exact planning SourceFile`,
    );
  }

  interface ProjectedClass extends IrLocalClassExpressionIdentity {
    readonly declaration: ts.ClassDeclaration | ts.ClassExpression;
    readonly symbol: ts.Symbol;
  }

  const projectedByClassId = new Map<IrClassId, ProjectedClass>();
  const declarationCounts = new Map<ts.ClassDeclaration | ts.ClassExpression, number>();
  const symbolCounts = new Map<ts.Symbol, number>();
  const candidates: ProjectedClass[] = [];
  for (const record of identityContext.inventory.classes) {
    if (record.sourceId !== sourceId) continue;
    const statement = identityContext.declarationByClassId.get(record.id);
    if (!statement || (!ts.isClassDeclaration(statement) && !ts.isClassExpression(statement))) continue;
    // Existing nested accessor preparation intentionally leaves its containing
    // function on the direct path. Only the bounded ordinary-class family owns
    // the constructor/method/caller graph atomically, so only that family may
    // widen local-class expression resolution beyond source-file declarations.
    if (statement.parent !== sourceFile && !irPreparedNestedOrdinaryClass(statement, fieldCallAdmission)) continue;
    const legacyName =
      statement.parent === sourceFile && ts.isClassDeclaration(statement)
        ? statement.name?.text
        : irPreparedNestedOrdinaryClassBindingName(statement, fieldCallAdmission);
    if (legacyName === undefined) continue;
    const shape = projectedShapes.get(legacyName);
    if (!shape) continue;
    const classId = record.id;
    if (classId === undefined || identityContext.declarationByClassId.get(classId) !== statement) {
      return planningInvariant(
        "missing-class-declaration",
        `projected local class ${legacyName} has no exact structural class identity`,
      );
    }
    if (shape.classId !== classId) {
      return planningInvariant(
        "class-record-mismatch",
        `projected local class ${legacyName} carries ${shape.classId} instead of ${classId}`,
      );
    }
    const symbol = statement.name
      ? checker.getSymbolAtLocation(statement.name)
      : checker.getTypeAtLocation(statement).getSymbol();
    if (!symbol) continue;
    const candidate = { classId, legacyName, declaration: statement, symbol };
    candidates.push(candidate);
    declarationCounts.set(statement, (declarationCounts.get(statement) ?? 0) + 1);
    symbolCounts.set(symbol, (symbolCounts.get(symbol) ?? 0) + 1);
  }
  for (const candidate of candidates) {
    if (declarationCounts.get(candidate.declaration) !== 1 || symbolCounts.get(candidate.symbol) !== 1) continue;
    if (projectedByClassId.has(candidate.classId)) {
      return planningInvariant(
        "duplicate-class-declaration",
        `class identity ${candidate.classId} occurs more than once in the local-class projection`,
      );
    }
    projectedByClassId.set(candidate.classId, candidate);
  }

  const assertExpressionSource = (expression: ts.Expression): void => {
    const expressionSource = expression.getSourceFile();
    const expressionSourceId = requireIrPlanningSourceId(identityContext, expressionSource);
    if (expressionSource !== sourceFile || expressionSourceId !== sourceId) {
      planningInvariant(
        "source-record-mismatch",
        `local-class expression source ${expressionSource.fileName} is outside ${sourceFile.fileName}`,
      );
    }
  };

  const projectedClassForSymbol = (symbol: ts.Symbol | undefined): ProjectedClass | undefined => {
    if (!symbol) return undefined;
    const declarations = [symbol.valueDeclaration, ...(symbol.declarations ?? [])].filter(
      (declaration, index, all): declaration is ts.ClassDeclaration | ts.ClassExpression =>
        declaration !== undefined &&
        (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) &&
        all.indexOf(declaration) === index,
    );
    if (declarations.length !== 1) return undefined;
    const declaration = declarations[0]!;
    const classId = identityContext.classIdByDeclaration.get(declaration);
    if (classId === undefined || identityContext.declarationByClassId.get(classId) !== declaration) return undefined;
    const projected = projectedByClassId.get(classId);
    return projected?.declaration === declaration ? projected : undefined;
  };

  const exactProjectedType = (expression: ts.Expression): ProjectedClass | undefined => {
    try {
      const type = checker.getTypeAtLocation(expression);
      if (
        type.isUnionOrIntersection() ||
        type.aliasSymbol !== undefined ||
        (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.Never)) !==
          0 ||
        type.getCallSignatures().length !== 0 ||
        type.getConstructSignatures().length !== 0
      ) {
        return undefined;
      }
      return projectedClassForSymbol(type.getSymbol());
    } catch (error) {
      rethrowPlanningInvariant(error);
      return undefined;
    }
  };

  const parameterProjectedType = (parameter: ts.ParameterDeclaration): ProjectedClass | undefined => {
    const typeNode = parameter.type;
    if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
    try {
      // Resolve the annotation's symbol itself. De-aliasing or comparing its
      // text would let a same-spelled alias/shadow stand in for another class.
      return projectedClassForSymbol(checker.getSymbolAtLocation(typeNode.typeName));
    } catch (error) {
      rethrowPlanningInvariant(error);
      return undefined;
    }
  };

  const resolveExpression = (
    rawExpression: ts.Expression,
    seen: Set<ts.VariableDeclaration>,
  ): ProjectedClass | undefined => {
    let expression = stripParens(rawExpression);
    while (
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression)
    ) {
      expression = stripParens(expression.expression);
    }

    const projected = exactProjectedType(expression);
    if (!projected) return undefined;
    if (ts.isConditionalExpression(expression)) {
      const whenTrue = resolveExpression(expression.whenTrue, new Set(seen));
      const whenFalse = resolveExpression(expression.whenFalse, new Set(seen));
      return whenTrue?.classId === projected.classId && whenFalse?.classId === projected.classId
        ? projected
        : undefined;
    }
    if (!ts.isIdentifier(expression)) return projected;

    try {
      const symbol = checker.getSymbolAtLocation(expression);
      const declaration = symbol?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration)) {
        if (
          seen.has(declaration) ||
          !declaration.initializer ||
          (declaration.parent.flags & ts.NodeFlags.Const) === 0
        ) {
          return undefined;
        }
        const nextSeen = new Set(seen);
        nextSeen.add(declaration);
        return resolveExpression(declaration.initializer, nextSeen)?.classId === projected.classId
          ? projected
          : undefined;
      }
      if (declaration && ts.isParameter(declaration)) {
        return parameterProjectedType(declaration)?.classId === projected.classId ? projected : undefined;
      }
      // Binding elements, imports, and other alias-like value declarations
      // require their own producer proof before they become class evidence.
      if (declaration) return undefined;
      return projected;
    } catch (error) {
      rethrowPlanningInvariant(error);
      return undefined;
    }
  };

  return (expression) => {
    assertExpressionSource(expression);
    const projected = resolveExpression(expression, new Set());
    return projected ? { classId: projected.classId, legacyName: projected.legacyName } : undefined;
  };
}

/** Explicit compatibility boundary for consumers that still require a class name. */
export function projectIrLocalClassExpressionResolverToLegacy(
  resolver: IrLocalClassExpressionResolver,
): IrLegacyLocalClassExpressionResolver {
  return (expression) => resolver(expression)?.legacyName;
}

/**
 * Build a checker-backed Array/tuple predicate for selector-only method
 * routing. The IR front-end currently lowers vec `.push(...)`, but not the
 * wider Array prototype surface. Keeping this proof separate from primitive
 * classification lets local classes with methods such as `indexOf` retain
 * ordinary class dispatch while real arrays reject before claim.
 */
function makeIrArrayExpressionPredicate(checker: ts.TypeChecker): (expr: ts.Expression) => boolean {
  return (expr) => {
    try {
      const type = checker.getTypeAtLocation(stripParens(expr));
      if (type.isUnion()) {
        const members = type.types.filter(
          (member) => (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) === 0,
        );
        return (
          members.length > 0 && members.every((member) => checker.isArrayType(member) || checker.isTupleType(member))
        );
      }
      return checker.isArrayType(type) || checker.isTupleType(type);
    } catch {
      return false;
    }
  };
}

/**
 * (#7106) Build a checker-backed reader of an unwrapped key's number literal
 * type (`const k = 0.5; a[k]` → 0.5), the selector's reader for
 * `staticElementKey`, which says why only a refusal may rest on it.
 */
function makeIrNumberLiteralTypeValue(checker: ts.TypeChecker): (expr: ts.Expression) => number | undefined {
  return (expr) => {
    try {
      const type = checker.getTypeAtLocation(expr);
      return type.isNumberLiteral() ? type.value : undefined;
    } catch {
      return undefined;
    }
  };
}

/**
 * Build a checker-backed proof that an expression has the ambient lib
 * `RegExp` type. Host-free backends use this only to keep RegExp prototype
 * calls on the native legacy path; user classes that happen to be named
 * `RegExp` must retain normal IR class dispatch.
 */
export function makeIrRegExpExpressionPredicate(checker: ts.TypeChecker): (expr: ts.Expression) => boolean {
  const isAmbientRegExp = (type: ts.Type): boolean => {
    const symbol = type.aliasSymbol ?? type.getSymbol();
    if (symbol?.getName() !== "RegExp") return false;
    const declarations = symbol.getDeclarations() ?? [];
    return (
      declarations.length > 0 && declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile)
    );
  };

  return (expr) => {
    try {
      const type = checker.getTypeAtLocation(stripParens(expr));
      if (type.isUnion()) {
        const members = type.types.filter(
          (member) => (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) === 0,
        );
        return members.length > 0 && members.every(isAmbientRegExp);
      }
      return isAmbientRegExp(type);
    } catch {
      return false;
    }
  };
}

/**
 * Build a checker-only ambient-binding predicate. Unlike the full module binding resolver, this exposes no source
 * storage capability, so backends without module-global lowering can still distinguish the real lib `Math` object
 * from a source declaration or parameter with the same name.
 *
 * `quantifier` picks how many of the symbol's declarations must be declaration-file ones: `"some"` (the default) is
 * the ambient test; `"every"` (#7118) is the stricter lib-only test — a script's `function Number() {}` merges with
 * the lib's `declare var Number`, so "some" calls it ambient and "every" does not. `"no-user"` (#7106) also accepts a
 * symbol with no declaration at all, the intrinsic `undefined`. `"every-but-expando"` (#7350, `pristineBuiltinGlobal`
 * only, whose escape rule guards the folds) also accepts a JS expando, `X.k = v;`, which binds nothing.
 */
export function makeIrAmbientBindingPredicate(
  checker: ts.TypeChecker,
  quantifier: "some" | "every" | "every-but-expando" | "no-user" = "some",
): (node: ts.Identifier) => boolean {
  const isLib = (declaration: ts.Declaration): boolean => declaration.getSourceFile().isDeclarationFile;
  const expando = quantifier === "every-but-expando";
  const binds = (d: ts.Declaration) => !isLib(d) && !(expando && isJsPropertyDeclarationTarget(d));
  return (node) => {
    try {
      const symbol = checker.getSymbolAtLocation(node) ?? withBodyReferenceSymbol(node, checker);
      if (symbol === undefined) return false;
      const declarations = [symbol.valueDeclaration, ...(symbol.declarations ?? [])].filter(
        (declaration): declaration is ts.Declaration => declaration !== undefined,
      );
      if (quantifier === "some") return declarations.some(isLib);
      return (quantifier === "no-user" || declarations.some(isLib)) && !declarations.some(binds);
    } catch {
      return false;
    }
  };
}

/**
 * Classify the receiver's declared checker surface for builtin-name routing.
 * This is intentionally distinct from the provenance-safe classifier below:
 * an invalid `const x: string = 1` must still be recognised as a primitive
 * builtin receiver and rejected before claim, while class/extern receivers
 * with the same method name keep ordinary dispatch. Mixed or nullable unions
 * containing a primitive get a sentinel family so they reject conservatively;
 * `any` and `unknown` remain unproven.
 */
export function makeIrDeclaredPrimitiveExpressionClassifier(
  checker: ts.TypeChecker,
): (expr: ts.Expression) => IrDeclaredPrimitiveExpressionFamily | undefined {
  const classifyType = (type: ts.Type): IrDeclaredPrimitiveExpressionFamily | undefined => {
    if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return undefined;
    if (type.isUnion()) {
      const families = new Set<IrPrimitiveExpressionFamily>();
      let sawNonPrimitive = false;
      let sawNullish = false;
      for (const member of type.types) {
        if ((member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) !== 0) {
          sawNullish = true;
          continue;
        }
        const family = classifyType(member);
        if (family === "primitive-union") {
          sawNonPrimitive = true;
        } else if (family !== undefined) {
          families.add(family);
        } else {
          sawNonPrimitive = true;
        }
      }
      if (families.size === 0) return undefined;
      if (families.size !== 1 || sawNonPrimitive || sawNullish) return "primitive-union";
      return families.values().next().value;
    }
    if ((type.flags & ts.TypeFlags.NumberLike) !== 0) return "number";
    if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) return "boolean";
    if ((type.flags & ts.TypeFlags.StringLike) !== 0) return "string";
    return undefined;
  };

  return (expr) => {
    try {
      return classifyType(checker.getTypeAtLocation(stripParens(expr)));
    } catch {
      return undefined;
    }
  };
}

type IrPrimitiveExpressionClassifier = (expr: ts.Expression) => IrPrimitiveExpressionFamily | undefined;

const primitiveClassifiers = new WeakMap<ts.TypeChecker, IrPrimitiveExpressionClassifier>();

/**
 * The provenance-safe primitive classifier for coercion-sensitive builtin
 * acceptance, one per checker (it is pure over the checker). This follows
 * local initializers and ignores type assertions, so diagnostics-off
 * annotations cannot masquerade as runtime evidence. Use
 * makeIrDeclaredPrimitiveExpressionClassifier for routing.
 */
export function makeIrPrimitiveExpressionClassifier(checker: ts.TypeChecker): IrPrimitiveExpressionClassifier {
  let classify = primitiveClassifiers.get(checker);
  if (classify === undefined) primitiveClassifiers.set(checker, (classify = primitiveExpressionClassifier(checker)));
  return classify;
}

function primitiveExpressionClassifier(checker: ts.TypeChecker): IrPrimitiveExpressionClassifier {
  const classifyType = (type: ts.Type): IrPrimitiveExpressionFamily | undefined => {
    if (type.isUnion()) {
      const families = type.types.map(classifyType);
      const first = families[0];
      return first !== undefined && families.every((family) => family === first) ? first : undefined;
    }
    if ((type.flags & ts.TypeFlags.NumberLike) !== 0) return "number";
    if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) return "boolean";
    if ((type.flags & ts.TypeFlags.StringLike) !== 0) return "string";
    return undefined;
  };

  const classifyExpression = (
    expr: ts.Expression,
    seen: Set<ts.VariableDeclaration>,
  ): IrPrimitiveExpressionFamily | undefined => {
    try {
      const candidate = stripParens(expr);
      // A type assertion is not runtime evidence. Follow the represented
      // value so diagnostics-off inputs such as `"x" as number` cannot make
      // a coercion-sensitive builtin claim the function.
      if (
        ts.isAsExpression(candidate) ||
        ts.isTypeAssertionExpression(candidate) ||
        ts.isSatisfiesExpression(candidate) ||
        ts.isNonNullExpression(candidate)
      ) {
        return classifyExpression(candidate.expression, seen);
      }
      const family = classifyType(checker.getTypeAtLocation(candidate));
      if (family === undefined || !ts.isIdentifier(candidate)) return family;

      const symbol = checker.getSymbolAtLocation(candidate);
      const declaration = [symbol?.valueDeclaration, ...(symbol?.declarations ?? [])].find(
        (node): node is ts.VariableDeclaration =>
          node !== undefined && ts.isVariableDeclaration(node) && node.getSourceFile() === candidate.getSourceFile(),
      );
      if (!declaration) return family; // parameters and checker-owned nonlocals
      if (!declaration.initializer || seen.has(declaration)) return undefined;
      const nextSeen = new Set(seen);
      nextSeen.add(declaration);
      return classifyExpression(declaration.initializer, nextSeen) === family ? family : undefined;
    } catch {
      return undefined;
    }
  };

  return (expr) => classifyExpression(expr, new Set());
}

/**
 * (#7106) The checker-backed selection options every IR selection planner
 * passes (`codegen/index.ts`, `legacy/ir-bridge/integration.ts`, the linear backend, the
 * fallback gate): one factory, so the planners cannot drift apart.
 */
export function makeIrCheckerSelectionOptions(
  checker: ts.TypeChecker,
): Pick<
  IrSelectionOptions,
  | "classifyPrimitiveExpression"
  | "classifyDeclaredPrimitiveExpression"
  | "isArrayExpression"
  | "isRegExpExpression"
  | "numberLiteralTypeValue"
  | "isGlobalBinding"
> {
  return {
    classifyPrimitiveExpression: makeIrPrimitiveExpressionClassifier(checker),
    classifyDeclaredPrimitiveExpression: makeIrDeclaredPrimitiveExpressionClassifier(checker),
    isArrayExpression: makeIrArrayExpressionPredicate(checker),
    isRegExpExpression: makeIrRegExpExpressionPredicate(checker),
    numberLiteralTypeValue: makeIrNumberLiteralTypeValue(checker),
    isGlobalBinding: makeIrAmbientBindingPredicate(checker, "no-user"),
  };
}

const bigIntOperandPredicates = new WeakMap<ts.TypeChecker, BigIntOperandPredicate>();

/**
 * (#7525) The `isBigIntOperand` selection and builder option. One predicate per checker, so the selector and the
 * builder ask the same one. Not part of `makeIrCheckerSelectionOptions`, which also feeds the linear planner.
 */
export function bigIntOperandOption(checker: ts.TypeChecker): { isBigIntOperand: BigIntOperandPredicate } {
  let predicate = bigIntOperandPredicates.get(checker);
  if (predicate === undefined) {
    predicate = (expr) => {
      try {
        return typeHasBigIntMember(checker.getTypeAtLocation(expr));
      } catch {
        return false;
      }
    };
    bigIntOperandPredicates.set(checker, predicate);
  }
  return { isBigIntOperand: predicate };
}

export type IrModuleBindingValueKind = bindingValue.IrModuleBindingValueKind;
export type IrScriptVarHome = bindingValue.IrScriptVarHome;
export {
  capabilityExternBindingOptions, // (#7274) DOM + native-buffer providers, for both planning sites
  isIrModuleStructValueKind,
  isIrModuleMapValueKind,
  isIrModuleNativeBufferValueKind,
  isIrModuleReferenceValueKind,
  abiPinnedCapability,
} from "./module-binding-value-kinds.js";
// (#7108) Re-exported so the codegen driver reaches it over its existing edge to this module.
export { makeIrArrayElementFamilyClassifier } from "../array-methods/element-family.js";
// (#7439) Re-exported so identifier-read.ts reaches the per-checker oracle over this module's existing ir -> checker edge.
export { checkerOracleOf } from "../../checker/oracle.js";

/** A module binding's declaration: a top-level identifier declaration or (#7106 S5) a script `var` leaf. */
export type IrModuleBindingDeclaration = ts.VariableDeclaration | ts.BindingElement;

/** Name-compatible binding evidence used only by the pre-R1 planning seam. */
export interface IrLegacyModuleBindingIdentity {
  /** The checker-resolved top-level declaration. Node identity is the key. */
  readonly declaration: IrModuleBindingDeclaration;
  readonly mutable: boolean;
  readonly valueKind: IrModuleBindingValueKind;
}

/** Exact binding evidence for one AST use site and its terminal owner. */
export interface IrModuleBindingIdentity extends IrLegacyModuleBindingIdentity {
  readonly ownerUnitId: IrUnitId;
  /** Module-init terminal that owns the declaration's persistent storage. */
  readonly storageOwnerUnitId: IrUnitId;
  /** Stable across every use site of the exact source declaration. */
  readonly globalBindingId: IrBindingId;
  /** Separate storage identity for the declaration's TDZ state. */
  readonly tdzBindingId: IrBindingId;
  readonly sourceId: IrSourceId;
  /** Top-level declaration order within the exact source. */
  readonly declarationOrdinal: number;
}

/**
 * Structural module-binding result used at the integration boundary.
 *
 * The selector-facing resolver remains conservative (`undefined` means do
 * not claim), but module-init integration must distinguish an ordinary source
 * capability gap from a broken checker/selection promise. In particular, a
 * real top-level lexical with an unsupported representation is expected; a
 * node that is no longer the direct declaration the selector assessed is an
 * invariant.
 */
/**
 * (#5285) WHICH refusal an `unsupported` inspection came from. Every arm below
 * is one `return { kind: "unsupported" }` in `inspectDirectBinding`, plus two
 * the survey itself owns because the resolver is never asked:
 * `destructuring-pattern` (the name is not an identifier, so there is no
 * one-to-one legacy slot) and `inspection-threw` (a checker failure, which the
 * production path deliberately re-raises but a census must not lose).
 *
 * The field is recorded, never read by the production path — it exists so the
 * census can report a per-file category multiset instead of a bare count.
 */
export type IrModuleBindingRefusalArm =
  | "ambient-declaration"
  | "write-to-immutable"
  | "heterogeneous-assignment-retype"
  | "no-value-kind"
  | "write-value-mismatch"
  | "script-var-use-site"
  | "destructuring-pattern"
  | "inspection-threw";

/**
 * (#5285) One unrepresentable top-level declaration, as reported by
 * `surveyModuleBindingRefusals` (`legacy/ir-bridge/integration.ts`). Declared here rather
 * than beside the survey because `ir/outcomes.ts` carries the list on the
 * `<module-init>` row and must not take an edge on `legacy/ir-bridge/integration.ts`.
 *
 * `name` is `d.name.text`, never a source slice: the corpus carries a
 * non-ASCII binding (`const id = café`, `tests/dogfood/corpus/escapes-unicode.js`).
 */
export interface IrModuleBindingRefusal {
  readonly name: string;
  readonly declaredType: string;
  readonly initializerKind: string | undefined;
  readonly arm: IrModuleBindingRefusalArm;
}

export type IrLegacyModuleBindingInspection =
  | { readonly kind: "supported"; readonly identity: IrLegacyModuleBindingIdentity }
  | {
      readonly kind: "unsupported";
      readonly declaration: IrModuleBindingDeclaration;
      readonly arm: IrModuleBindingRefusalArm;
    }
  | { readonly kind: "not-direct" };

export type IrModuleBindingInspection =
  | { readonly kind: "supported"; readonly identity: IrModuleBindingIdentity }
  | {
      readonly kind: "unsupported";
      readonly declaration: IrModuleBindingDeclaration;
      readonly arm: IrModuleBindingRefusalArm;
    }
  | { readonly kind: "not-direct" };

/**
 * Exact top-level native RegExp carrier that can be consumed by the standalone
 * IR bridge. The binding stays outside the general module-value projection:
 * only `.test(subject)` receives this proof, and the real legacy-allocated
 * externref global remains the receiver at runtime.
 */
export interface IrStaticRegExpTestPlan {
  readonly declaration: ts.VariableDeclaration;
  readonly pattern: string;
  readonly flags: string;
  /** Structural fields are present on the identity-aware production resolver. */
  readonly globalBindingId?: IrBindingId;
  readonly storageOwnerUnitId?: IrUnitId;
  readonly sourceId?: IrSourceId;
  readonly declarationOrdinal?: number;
}

export interface IrStaticNumericArrayPlan {
  readonly declaration: ts.VariableDeclaration;
  readonly globalBindingId?: IrBindingId;
  readonly storageOwnerUnitId?: IrUnitId;
  readonly sourceId?: IrSourceId;
  readonly declarationOrdinal?: number;
}

/**
 * Exact retained function-object receiver plus one directly assigned method.
 *
 * This is intentionally not a direct-call plan: lowering must still perform a
 * live receiver-preserving method dispatch so `Parser.parse` observes
 * `this === Parser` and later property writes remain visible.
 */
export interface IrRetainedFunctionMethodPlan {
  readonly receiverDeclaration: ts.VariableDeclaration;
  readonly receiverTarget: ts.FunctionExpression;
  readonly methodTarget: ts.FunctionExpression;
  readonly receiverName: string;
  readonly methodName: string;
  readonly arity: number;
  /** Structural fields are present on the identity-aware production resolver. */
  readonly receiverUnitId?: IrUnitId;
  readonly methodUnitId?: IrUnitId;
  readonly receiverGlobalBindingId?: IrBindingId;
  readonly receiverStorageOwnerUnitId?: IrUnitId;
  readonly receiverSourceId?: IrSourceId;
  readonly receiverDeclarationOrdinal?: number;
}

/** One exact `.call(thisArg, ...args)` reference to a stable source function. */
export interface IrStableFunctionCallSite {
  readonly call: ts.CallExpression;
  readonly receiver: ts.Expression;
  readonly arguments: readonly ts.Expression[];
}

/**
 * Checker-backed proof that a top-level FunctionDeclaration is referenced
 * only through fixed-arity `.call(thisArg, ...args)` sites.
 *
 * The selector consumes this proof to expose the declaration's ambient
 * `this` as the non-fast dynamic carrier. Lowering still owns the executable
 * receiver bridge; this record carries only exact source identity and the
 * complete, stable call-site population.
 */
export interface IrStableFunctionCallPlan {
  readonly declaration: ts.FunctionDeclaration;
  readonly signature: ts.Signature;
  readonly targetName: string;
  /** Source parameter count, excluding the leading `.call` receiver. */
  readonly arity: number;
  readonly callSites: readonly IrStableFunctionCallSite[];
  /** Structural fields are present on the identity-aware production resolver. */
  readonly targetUnitId?: IrUnitId;
  readonly sourceId?: IrSourceId;
}

interface IrModuleBindingResolverSurface<TIdentity, TInspection> {
  (node: ts.Identifier, writeValue?: ts.Expression): TIdentity | undefined;
  /**
   * Inspect the exact source declaration without swallowing checker failures.
   * Integration uses this after a module-init claim, where an unexpected
   * checker throw is an Invariant rather than an Unsupported capability.
   */
  readonly inspectDirectBinding: (node: ts.Identifier, writeValue?: ts.Expression) => TInspection;
  /** True for any checker-owned top-level lexical, including unsupported reps. */
  readonly isDirectModuleBinding: (node: ts.Identifier) => boolean;
  /** True when the identifier resolves to an ambient declaration-file symbol. */
  readonly isAmbientBinding: (node: ts.Identifier) => boolean;
  /** (#7118) Every declaration of the identifier's symbol is a lib one. */
  readonly isLibOnlyBinding: (node: ts.Identifier) => boolean;
  /** (#7439) What a read spelled `undefined` reads, from the compile's oracle. */
  readonly undefinedReadOf: (node: ts.Identifier) => UndefinedRead;
  /** Resolve a local variable use to its exact declaration for alias tracking. */
  readonly localVariableDeclaration: (node: ts.Identifier) => ts.VariableDeclaration | undefined;
  /** Resolve any same-source local value use to its exact lexical declaration. */
  readonly localValueDeclaration: (node: ts.Identifier) => ts.Declaration | undefined;
  /** Module extern arguments must keep their exact branded parameter ABI. */
  readonly externCallArgumentsMatch: (call: ts.CallExpression | ts.NewExpression) => boolean;
  /** True when a value can cross an extern member boundary without GC-ref boxing. */
  readonly externValueIsPassable: (value: ts.Expression) => boolean;
  /** Checker-backed scalar result family for provenance-preserving consumers. */
  readonly scalarExpressionFamily: (expr: ts.Expression) => "f64" | "boolean" | undefined;
  /** True when f64 `.toString()` lowers through the host string import. */
  readonly supportsHostNumberToString: boolean;
  /** Prove an initializer/RHS matches the binding's actual IR representation. */
  readonly bindingValueMatches: (node: ts.Identifier, value: ts.Expression) => boolean;
  /** (#7346) A read of a `string` binding that is an ordinary string value (`module-binding-string.ts`). */
  readonly readsStringValue: (node: ts.Identifier) => boolean;
  /**
   * Prove an exact source-owned static RegExp carrier for standalone `.test`.
   * General RegExp values remain unsupported module bindings.
   */
  readonly staticRegExpTestPlan: (node: ts.Expression) => IrStaticRegExpTestPlan | undefined;
  /** Exact stable top-level numeric array used at a direct-call vec boundary. */
  readonly staticNumericArrayPlan: (node: ts.Expression) => IrStaticNumericArrayPlan | undefined;
  /** Exact retained function-object method call whose receiver must stay live. */
  readonly retainedFunctionMethodPlan: (call: ts.CallExpression) => IrRetainedFunctionMethodPlan | undefined;
  /** Exact inherited Array HOF call on a stable user-constructor instance. */
  readonly fnctorArrayMethodPlan: (call: ts.CallExpression) => IrFnctorArrayMethodPlan | undefined;
  /**
   * Exact top-level function whose complete reference population is
   * fixed-arity `.call(thisArg, ...args)`. Accepts either the declaration or
   * one of its certified call expressions.
   */
  readonly stableFunctionCallPlan: (
    node: ts.FunctionDeclaration | ts.CallExpression,
  ) => IrStableFunctionCallPlan | undefined;
}

export interface IrLegacyModuleBindingResolver extends IrModuleBindingResolverSurface<
  IrLegacyModuleBindingIdentity,
  IrLegacyModuleBindingInspection
> {}

export interface IrModuleBindingResolver extends IrModuleBindingResolverSurface<
  IrModuleBindingIdentity,
  IrModuleBindingInspection
> {}

export interface IrModuleBindingResolverOptions {
  /** Actual legacy storage choice for an ordinary TS `number`. */
  readonly numberStorage: "f64" | "i32";
  /** Extern-class globals exist only on the linear backend's host lane; default false. */
  readonly allowHostExterns?: boolean;
  readonly resolveCapabilityExternBinding?: bindingValue.IrModuleCapabilityExternResolver;
  /**
   * (#7274) True when a capability var's read hands its handle straight to the
   * provider's own certified operation (`buffer.byteLength`), so the read is
   * not an extern value reaching the enclosing call.
   */
  readonly consumesCapabilityHandle?: (node: ts.Identifier) => boolean;
  /**
   * Builtin Map uses an externref slot only in host-string mode (default false).
   * Native-string lanes store it as `(ref null $Map)`, outside this surface.
   */
  readonly allowBuiltinMapExtern?: boolean;
  /**
   * (#4461) The complementary capability: native-string / standalone lanes
   * store a builtin `Map` in the WasmGC `$Map` struct (#1103a). Exactly one of
   * this and {@link allowBuiltinMapExtern} may be true — they are the two
   * carriers of the same source binding, and admitting both would let the
   * selector claim a representation the active backend cannot lower.
   */
  readonly allowNativeMapStorage?: boolean;
  /** Provisional selector-only access to the bounded top-level accessor family. */
  readonly allowBoundedTopLevelAccessorSelectionCandidates?: boolean;
  /** Whole-program fnctor gate proof for one-write intrinsic Array prototypes. */
  readonly stableFnctorArrayPrototypeNames?: ReadonlySet<string>;
  /** Oracle shared with legacy module-global allocation when one is active. */
  readonly oracle?: TypeOracle;
  /**
   * (#7105) The home of a top-level `var`, where the pipeline names one.
   * Codegen's classifier (`scriptVarHome`) names the carrier of legacy's
   * `__mod_<name>` slot for a script `var` where the IR may share it, and
   * the binding resolves only through that carrier's value kind; the Prepared
   * path's (`irOwnedScriptVarHome`) homes (#7685) a module `var` as well. A
   * module `var` without a home keeps the #2949 scalar rule. Absent ⇒ no
   * `var` has a home: scripts stay excluded (the pre-#7105 rule).
   */
  readonly scriptVarHome?: (declaration: IrModuleBindingDeclaration) => IrScriptVarHome | undefined;
  /** (#7831) A `let`/`const`'s home where the pipeline allocates its own globals; only `dynamic` is read. */
  readonly lexicalHome?: (declaration: IrModuleBindingDeclaration) => IrScriptVarHome | undefined;
  /** (#7377) Which `var` lists declare script vars (`isModuleInitVarList`): the pipeline's own model. */
  readonly scriptVarModel: ScriptVarModel;
}

const selectedTopLevelAccessorUnitIdsByContext = new WeakMap<IrPlanningIdentityContext, ReadonlySet<IrUnitId>>();

/** Scope exact selected accessor ownership across one synchronous prepared lowering pass. */
export function withSelectedTopLevelAccessorUnitIds<T>(
  identityContext: IrPlanningIdentityContext,
  unitIds: ReadonlySet<IrUnitId>,
  run: () => T,
): T {
  const previous = selectedTopLevelAccessorUnitIdsByContext.get(identityContext);
  selectedTopLevelAccessorUnitIdsByContext.set(identityContext, new Set(unitIds));
  try {
    return run();
  } finally {
    if (previous) selectedTopLevelAccessorUnitIdsByContext.set(identityContext, previous);
    else selectedTopLevelAccessorUnitIdsByContext.delete(identityContext);
  }
}

// Builtins which are deliberately excluded by isExternalDeclaredClass but are
// registered in the legacy extern-class table on the JS-host lane. This keeps
// the already-landed #2856 C3 const-Map read path intact.
const MODULE_EXTERN_BUILTINS = new Set(["Map"]);
const NON_F64_NATIVE_NUMBER_ALIASES = new Set(["i8", "i16", "i32", "u8", "u16", "u32", "f32"]);

// ── (#4218 Phase 1) Binding queries through the oracle ────────────────
//
// #4218 P1: the memoized checker oracle and the in-house binder share declaration lookup.
// The checker can additionally recover lexical var declarations obscured by a with environment.
type BindingQuerySource = ts.TypeChecker | Pick<TypeOracle, "valueDeclarationOf" | "declarationsOf">;

/** Ordered declaration candidates: value declaration first, then the full
 * merged list — the exact priority the raw
 * `[symbol.valueDeclaration, ...symbol.declarations]` idiom encoded. */
export function bindingDeclarationCandidates(
  node: ts.Identifier,
  source: BindingQuerySource,
  model?: ScriptVarModel,
): readonly (ts.Declaration | undefined)[] {
  const lexical = "resolveName" in source && model === "with-for-in-of-heads" && withBodyReferenceSymbol(node, source);
  if (lexical) return lexical.declarations ?? [];
  const oracle = "declarationsOf" in source ? source : checkerOracleOf(source);
  const candidates = [oracle.valueDeclarationOf(node), ...oracle.declarationsOf(node)];
  return scriptVarBehindLibGlobal(node, candidates) ?? candidates;
}

/**
 * (#7287) A call `v(…)` in statement position whose callee is a script `var`
 * in its dynamic module home: the Stage-4 dynamic call through that home, not
 * a call-graph edge. Statement position only: a lib-named `var`'s call result
 * is typed by the lib signature. Every argument must cross into the carrier
 * (`dynamicCallArgumentAdmissible`). The selector and from-ast each pass their
 * own resolver's answer for the callee.
 */
export function isStatementDynamicModuleCall(
  call: ts.CallExpression,
  isDynamicModuleBinding: (callee: ts.Identifier) => boolean,
): boolean {
  return (
    ts.isExpressionStatement(call.parent) &&
    ts.isIdentifier(call.expression) &&
    isDynamicModuleBinding(call.expression) &&
    call.arguments.every((argument) => dynamicCallArgumentAdmissible(syntacticArgumentFamily(argument)))
  );
}

/** The families `dynamicCallArgumentAdmissible` refuses that an argument shows syntactically. */
function syntacticArgumentFamily(argument: ts.Expression): OperandFamily {
  const value = stripParens(argument);
  if (value.kind === ts.SyntaxKind.NullKeyword) return "nullish";
  return ts.isArrayLiteralExpression(value) ? "vec<other>" : "unknown";
}

/**
 * (#7287) A script's top-level `var NAME` and a lib global of the same name
 * (the test262 prelude's `var print = …` against lib.dom's
 * `declare function print`) are a duplicate identifier to the checker, which
 * binds every use to the lib declaration alone. At run time the script `var`
 * IS the global binding — legacy binds its `__mod_NAME` slot by name — so a
 * use whose every declaration is a lib one takes the file's unique top-level
 * `var` of that name. A redeclared `var` stays unresolved, as an ordinary
 * redeclaration does without `allowRedeclaredVar`.
 */
function scriptVarBehindLibGlobal(
  node: ts.Identifier,
  candidates: readonly (ts.Declaration | undefined)[],
): readonly IrModuleBindingDeclaration[] | undefined {
  const sourceFile = node.getSourceFile();
  if (ts.isExternalModule(sourceFile)) return undefined;
  const declared = candidates.filter((candidate) => candidate !== undefined);
  if (declared.length === 0 || !declared.every((candidate) => candidate.getSourceFile().isDeclarationFile)) {
    return undefined;
  }
  const vars = sourceFile.statements.flatMap((statement) =>
    ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.filter(
          (declaration) =>
            ts.isIdentifier(declaration.name) && declaration.name.text === node.text && lexicalFlags(declaration) === 0,
        )
      : [],
  );
  return vars.length === 1 ? vars : undefined;
}

function isModuleBindingDeclaration(
  candidate: ts.Declaration | undefined,
  sourceFile: ts.SourceFile,
  model: ScriptVarModel,
): candidate is IrModuleBindingDeclaration {
  if (!candidate || candidate.getSourceFile() !== sourceFile) return false;
  const declaration = ts.isVariableDeclaration(candidate) || ts.isBindingElement(candidate) ? candidate : undefined;
  return (
    declaration !== undefined && ts.isIdentifier(declaration.name) && isModuleInitGlobalDeclaration(declaration, model)
  );
}

/**
 * The module-init global declarations `node`'s binding has in its own file under `model`, in source order. (#7106,
 * #7372 1b) A script may repeat `var x` (S11.6.1_A2.1_T1's `var x = 1; … var x = 1;`): one binding with one global,
 * the first declaration its canonical identity and each later one a write.
 */
export function moduleBindingDeclarations(
  node: ts.Identifier,
  checker: ts.TypeChecker,
  model: ScriptVarModel,
): IrModuleBindingDeclaration[] {
  const sourceFile = node.getSourceFile();
  const direct = new Set<IrModuleBindingDeclaration>();
  for (const candidate of bindingDeclarationCandidates(node, checker, model))
    if (isModuleBindingDeclaration(candidate, sourceFile, model)) direct.add(candidate);
  return [...direct].sort((a, b) => a.pos - b.pos);
}

function uniqueTopLevelVariableDeclaration(
  node: ts.Identifier,
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  allowRedeclaredVar = false,
): IrModuleBindingDeclaration | undefined {
  const ordered = moduleBindingDeclarations(node, checker, model);
  if (ordered.length === 1) return ordered[0];
  if (!allowRedeclaredVar || ordered.length === 0) return undefined;
  return ordered.some((declaration) => lexicalFlags(declaration) !== 0) ? undefined : ordered[0];
}

function directTopLevelDeclaration(
  node: ts.Identifier,
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  scriptVar?: Pick<IrModuleBindingResolverOptions, "scriptVarHome">,
): IrModuleBindingDeclaration | undefined {
  const sourceFile = node.getSourceFile();
  const declaration = uniqueTopLevelVariableDeclaration(node, checker, model, true);
  if (!declaration) return undefined;
  const candidates = bindingDeclarationCandidates(node, checker, model);
  if (candidates.length === 0) return undefined;
  if (lexicalFlags(declaration) !== 0) return declaration;

  // (#7105) A `var` the pipeline's classifier gives a home (a script's, or
  // (#7685) on the Prepared path a module's) is that home, repeated or not (see
  // `IrModuleBindingResolverOptions.scriptVarHome`).
  //
  // #2949 Acorn follow-up — without a home, only a unique `var` of an ES
  // module's own top-level statement binds: it has one checker identity and
  // one `__mod_*` slot, so scalar reads/writes can share that slot with IR
  // just like `let`. A script's, a nested or a merged/repeated one has
  // hoisting/global-alias rules wider than that capability.
  const home = scriptVarHomeOf(declaration, scriptVar);
  if (home === undefined && !(ts.isExternalModule(sourceFile) && isTopLevelStatementDeclaration(declaration)))
    return undefined;
  const declaredType = checker.getTypeAtLocation(declaration.name);
  if (
    home !== "dynamic" &&
    (declaredType.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) === 0 &&
    !updateRetypesModuleBinding(checker, declaration) &&
    scriptVarReferenceKind(home, declaration, declaredType, checker) === undefined
  ) {
    return undefined;
  }
  const sameSourceDeclarations = new Set(
    candidates.filter(
      (candidate): candidate is ts.Declaration =>
        candidate !== undefined && candidate.getSourceFile() === sourceFile && !ts.isExportSpecifier(candidate),
    ),
  );
  if (!sameSourceDeclarations.has(declaration)) return undefined;
  if (sameSourceDeclarations.size === 1) return declaration;
  // (#7106) Redeclarations of a homed `var` only — a merged function/class
  // declaration of the same name still rejects. A JS property declaration on
  // the binding is not a second binding.
  const allDirectVars = [...sameSourceDeclarations].every(
    (candidate) => isModuleBindingDeclaration(candidate, sourceFile, model) || isJsPropertyDeclarationTarget(candidate),
  );
  return home !== undefined && allDirectVars ? declaration : undefined;
}

/**
 * (#7105) The pipeline classifier's home for a top-level `var`; `undefined`
 * for a lexical one, and wherever the classifier names no home.
 */
function scriptVarHomeOf(
  declaration: IrModuleBindingDeclaration,
  options: Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome"> | undefined,
): IrScriptVarHome | undefined {
  // (#7953) A lexical pattern leaf holds a [[Get]]'s answer: its home is asked before any typed kind of its checker type.
  if (lexicalFlags(declaration) !== 0)
    return ts.isBindingElement(declaration) ? options?.lexicalHome?.(declaration) : undefined;
  // (#7106 lever L2) Every home passes the one rule for a declaration that may never run.
  return bindingValue.reachableScriptVarHome(declaration, options?.scriptVarHome?.(declaration));
}

/** The storage the pipeline owns as the dynamic carrier: a `var`'s dynamic home, or (#7831) a `let`/`const`'s. */
function ownsDynamicHome(declaration: IrModuleBindingDeclaration, options: IrModuleBindingResolverOptions): boolean {
  if (lexicalFlags(declaration) === 0) return scriptVarHomeOf(declaration, options) === "dynamic";
  return options.lexicalHome?.(declaration) === "dynamic";
}

/**
 * (#7125) The value kind a script `var` in a reference-carrier home binds as.
 * Such a slot was not widened (every legacy arm that widens a `var` slot
 * widens it to `externref`, the `dynamic` home), so it binds through the kind
 * whose storage `resolveModuleBindingGlobal` names for that carrier, and only
 * when the checker type agrees. A `dynamic` home needs no such agreement and
 * a `typed` one resolves through `scalarKind`. (#7252) A `class-instance` home
 * binds only when every write constructs the one class the checker names.
 * (#7106 lever S2) A `regexp-match` home needs no checker agreement: legacy's
 * #1914 inference already proved every write a match result.
 */
function scriptVarReferenceKind(
  home: IrScriptVarHome | undefined,
  declaration: IrModuleBindingDeclaration,
  declaredType: ts.Type,
  checker: ts.TypeChecker,
): IrModuleBindingValueKind | undefined {
  const certified = certifiedScriptVarKind(home, checker, declaration, declaredType);
  if (certified) return certified;
  return home === "string" && isModuleStringStorageType(declaredType, checker) ? { kind: "string" } : undefined;
}

function localVariableDeclaration(node: ts.Identifier, checker: ts.TypeChecker): ts.VariableDeclaration | undefined {
  const sourceFile = node.getSourceFile();
  const candidates = bindingDeclarationCandidates(node, checker);
  return candidates.find(
    (candidate): candidate is ts.VariableDeclaration =>
      candidate !== undefined && ts.isVariableDeclaration(candidate) && candidate.getSourceFile() === sourceFile,
  );
}

export function localValueDeclaration(node: ts.Identifier, checker: ts.TypeChecker): ts.Declaration | undefined {
  const sourceFile = node.getSourceFile();
  const candidates = bindingDeclarationCandidates(node, checker);
  return candidates.find(
    (
      candidate,
    ): candidate is ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration | ts.FunctionDeclaration =>
      candidate !== undefined &&
      candidate.getSourceFile() === sourceFile &&
      (ts.isVariableDeclaration(candidate) ||
        ts.isBindingElement(candidate) ||
        ts.isParameter(candidate) ||
        ts.isFunctionDeclaration(candidate)),
  );
}

function scalarKind(type: ts.Type, options: IrModuleBindingResolverOptions): IrModuleBindingValueKind | undefined {
  const alias = type.aliasSymbol?.name;
  if (alias === "f64" && (type.flags & ts.TypeFlags.NumberLike) !== 0) {
    return { kind: "f64" };
  }
  if (alias && NON_F64_NATIVE_NUMBER_ALIASES.has(alias) && (type.flags & ts.TypeFlags.NumberLike) !== 0) {
    return undefined;
  }
  if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) {
    return { kind: "i32", semantic: "boolean" };
  }
  if ((type.flags & ts.TypeFlags.NumberLike) !== 0) {
    // IR's semantic `number` remains f64. Fast mode stores ordinary numbers
    // as i32 in the legacy ABI, so claiming here would create f64/i32 body,
    // return, and module-init mismatches. Explicit f64 aliases were handled
    // above; numeric i32 aliases are not inferred because the checker erases
    // their storage-significant alias at this lookup site.
    return options.numberStorage === "f64" ? { kind: "f64" } : undefined;
  }
  return undefined;
}

function externClassNameForType(
  type: ts.Type,
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
): string | undefined {
  const nonNull = checker.getNonNullableType(type);
  const className = nonNull.getSymbol()?.name ?? nonNull.aliasSymbol?.name;
  if (!className) return undefined;
  const builtinExtern =
    MODULE_EXTERN_BUILTINS.has(className) &&
    options.allowBuiltinMapExtern === true &&
    (nonNull.getSymbol()?.declarations ?? []).some((declaration) => declaration.getSourceFile().isDeclarationFile);
  if (MODULE_EXTERN_BUILTINS.has(className)) return builtinExtern ? className : undefined;
  return isExternalDeclaredClass(nonNull, checker) ? className : undefined;
}

/**
 * (#4461) Prove a declared type is the ambient lib `Map`, the one builtin whose
 * host-free carrier is the native `$Map` struct.
 *
 * The proof is deliberately the same shape as `externClassNameForType`'s
 * builtin arm — ambient (declaration-file) declarations only — so a user class
 * named `Map` keeps ordinary class dispatch instead of acquiring collection
 * storage by spelling. A nullable annotation is rejected outright: the legacy
 * slot is `(ref null $Map)` but the IR has no null-carrying native-map value,
 * so a source that can hold `null` must stay on the direct path.
 */
function isNativeMapStorageType(
  type: ts.Type,
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
): boolean {
  if (options.allowNativeMapStorage !== true) return false;
  if (type.isUnion()) return false;
  const nonNull = checker.getNonNullableType(type);
  if (nonNull !== type) return false;
  const symbol = nonNull.getSymbol() ?? nonNull.aliasSymbol;
  if (symbol?.name !== "Map") return false;
  const declarations = symbol.getDeclarations() ?? [];
  return declarations.length > 0 && declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile);
}

/**
 * (#3523 R4-M1) Prove a declared type is the plain JS `string`.
 *
 * Widening first is load-bearing, not a nicety: `const s = "plain"` has the
 * LITERAL type `"plain"`, so a bare `StringLike` test on the declared type
 * would accept it while a `string` annotation and a literal `const` took
 * different paths. `getBaseTypeOfLiteralType` collapses both to `string`.
 *
 * Everything that is merely string-ADJACENT is refused. A union (including
 * `string | undefined`) is refused because the legacy slot holds exactly one
 * carrier and the IR has no null-carrying string value; a template-literal or
 * string-mapping type (`` `a${string}` ``, `Uppercase<T>`) is refused because
 * it survives widening with its own flag, and admitting it would claim a
 * storage decision this slice never measured. The residual `String` WRAPPER
 * object is not `StringLike` at all, so it never reaches here.
 */
function isModuleStringStorageType(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.isUnion()) return false;
  try {
    return (checker.getBaseTypeOfLiteralType(type).flags & ts.TypeFlags.String) !== 0;
  } catch {
    return false;
  }
}

/**
 * (#5289) Prove a declared type is the DYNAMIC one — `any` or `unknown`.
 *
 * The predicate deliberately mirrors `resolveWasmType`'s own deciding branch
 * in `src/codegen/index.ts` (`ctx.fast && tsType.flags & (Any | Unknown)`)
 * rather than re-deriving a narrower notion of "dynamic". That branch is the
 * function that ALLOCATES the legacy `__mod_*` slot, so matching it exactly is
 * what makes `resolveModuleBindingGlobal`'s storage-agreement check a real
 * agreement test: both sides are answering from the same source fact.
 *
 * A union is refused for the same reason the `string` arm refuses one — the
 * checker's `any` is not a union, so a union reaching here is some other type
 * that merely contains a dynamic member, and admitting it would claim a
 * storage decision this issue never measured.
 */
function isModuleDynamicStorageType(type: ts.Type): boolean {
  if (type.isUnion()) return false;
  return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
}

/**
 * (#4461) The one initializer shape a native-`$Map` module binding admits:
 * `new Map()` / `new Map<K, V>()` against the ambient constructor, zero
 * runtime arguments. `new Map(iterable)` needs the `__map_new_from_arr`
 * drive that this storage slice does not lower, so it is refused before claim.
 */
function isNativeMapConstruction(checker: ts.TypeChecker, value: ts.Expression): boolean {
  const candidate = stripParens(value);
  if (!ts.isNewExpression(candidate)) return false;
  if (!ts.isIdentifier(candidate.expression) || candidate.expression.text !== "Map") return false;
  if ((candidate.arguments?.length ?? 0) !== 0) return false;
  try {
    const declaration = checker.getResolvedSignature(candidate)?.getDeclaration();
    return declaration?.getSourceFile().isDeclarationFile === true;
  } catch {
    return false;
  }
}

/**
 * Prove the narrow same-file extern factory used by the calendar example.
 *
 * A source function's return annotation alone is not provenance: with
 * semantic diagnostics skipped, `function fake(): HTMLElement { return 1 as
 * any; }` still has an extern-looking call type. Require a direct call to the
 * exact top-level FunctionDeclaration, an explicit extern return annotation,
 * one final return, and a return source that is independently known to be a
 * host extern. A returned local must be a top-level `const` in the factory so
 * its initializer remains the value actually returned.
 */
function sameFileExternFactoryCallIsProven(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  options: IrModuleBindingResolverOptions,
  seen: Set<ts.Node>,
): boolean {
  if (
    call.questionDotToken ||
    call.typeArguments?.length ||
    !ts.isIdentifier(call.expression) ||
    call.arguments.some(ts.isSpreadElement)
  ) {
    return false;
  }
  const signature = checker.getResolvedSignature(call);
  const declaration = signature?.getDeclaration();
  if (
    !signature ||
    !declaration ||
    !ts.isFunctionDeclaration(declaration) ||
    !declaration.name ||
    !declaration.body ||
    !declaration.type ||
    declaration.parent !== call.getSourceFile() ||
    declaration.getSourceFile() !== call.getSourceFile() ||
    declaration.asteriskToken ||
    declaration.typeParameters?.length ||
    declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ||
    seen.has(declaration)
  ) {
    return false;
  }

  const calleeSymbol = checker.getSymbolAtLocation(call.expression);
  if (
    calleeSymbol?.valueDeclaration !== declaration &&
    !(calleeSymbol?.declarations ?? []).some((candidate) => candidate === declaration)
  ) {
    return false;
  }

  const annotatedReturn = checker.getTypeFromTypeNode(declaration.type);
  if (
    annotatedReturn.isUnion() &&
    annotatedReturn.types.some((member) => (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0)
  ) {
    return false;
  }
  if (!externClassNameForType(annotatedReturn, checker, options)) return false;
  const statements = declaration.body.statements;
  const finalStatement = statements[statements.length - 1];
  if (!finalStatement || !ts.isReturnStatement(finalStatement) || !finalStatement.expression) return false;

  let earlierReturn = false;
  const findEarlierReturn = (node: ts.Node): void => {
    if (earlierReturn) return;
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node)
    ) {
      return;
    }
    if (ts.isReturnStatement(node)) {
      earlierReturn = true;
      return;
    }
    node.forEachChild(findEarlierReturn);
  };
  for (const statement of statements.slice(0, -1)) findEarlierReturn(statement);
  if (earlierReturn) return false;

  const returned = stripParens(finalStatement.expression);
  let source = returned;
  if (ts.isIdentifier(returned)) {
    const symbol = checker.getSymbolAtLocation(returned);
    const variable = [symbol?.valueDeclaration, ...(symbol?.declarations ?? [])].find(
      (candidate): candidate is ts.VariableDeclaration =>
        candidate !== undefined &&
        ts.isVariableDeclaration(candidate) &&
        ts.isVariableStatement(candidate.parent.parent) &&
        candidate.parent.parent.parent === declaration.body,
    );
    if (
      !variable?.initializer ||
      !ts.isVariableDeclarationList(variable.parent) ||
      (variable.parent.flags & ts.NodeFlags.Const) === 0
    ) {
      return false;
    }

    // `const` is the provenance anchor, but diagnostics-off sources can still
    // contain illegal writes. Reject those explicitly rather than trusting
    // the checker diagnostic to have stopped compilation. Nested functions
    // are also outside this exact factory shape because they could mutate a
    // captured binding before the final return.
    let bindingMayChange = false;
    const isReturnedBinding = (node: ts.Identifier): boolean => checker.getSymbolAtLocation(node) === symbol;
    const assignmentTargetWritesBinding = (target: ts.Expression): boolean => {
      const candidate = stripParens(target);
      if (ts.isIdentifier(candidate)) return isReturnedBinding(candidate);
      if (ts.isBinaryExpression(candidate) && candidate.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        return assignmentTargetWritesBinding(candidate.left);
      }
      if (ts.isArrayLiteralExpression(candidate)) {
        return candidate.elements.some(
          (element) =>
            !ts.isOmittedExpression(element) &&
            assignmentTargetWritesBinding(ts.isSpreadElement(element) ? element.expression : element),
        );
      }
      if (ts.isObjectLiteralExpression(candidate)) {
        return candidate.properties.some((property) => {
          if (ts.isShorthandPropertyAssignment(property)) return isReturnedBinding(property.name);
          if (ts.isPropertyAssignment(property)) return assignmentTargetWritesBinding(property.initializer);
          if (ts.isSpreadAssignment(property)) return assignmentTargetWritesBinding(property.expression);
          return false;
        });
      }
      return false;
    };
    const visitForWrites = (node: ts.Node): void => {
      if (bindingMayChange) return;
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)
      ) {
        bindingMayChange = true;
        return;
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (
          operator >= ts.SyntaxKind.FirstAssignment &&
          operator <= ts.SyntaxKind.LastAssignment &&
          assignmentTargetWritesBinding(node.left)
        ) {
          bindingMayChange = true;
          return;
        }
      }
      if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
        const target = updatedIdentifier(node);
        if (target && isReturnedBinding(target)) {
          bindingMayChange = true;
          return;
        }
      }
      if (
        (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
        !ts.isVariableDeclarationList(node.initializer) &&
        assignmentTargetWritesBinding(node.initializer)
      ) {
        bindingMayChange = true;
        return;
      }
      node.forEachChild(visitForWrites);
    };
    for (const statement of statements.slice(0, -1)) visitForWrites(statement);
    if (bindingMayChange) return false;
    source = stripParens(variable.initializer);
  }

  // A parameter merely moves the provenance obligation to the call site.
  // This narrow proof intentionally does not perform interprocedural argument
  // substitution, so reject direct/aliased parameter forwarding instead of
  // trusting an extern-looking annotation under diagnostics-off compilation.
  const forwardsParameter = (candidate: ts.Expression, seenVariables = new Set<ts.VariableDeclaration>()): boolean => {
    const value = stripParens(candidate);
    if (
      ts.isAsExpression(value) ||
      ts.isTypeAssertionExpression(value) ||
      ts.isSatisfiesExpression(value) ||
      ts.isNonNullExpression(value)
    ) {
      return forwardsParameter(value.expression, seenVariables);
    }
    if (!ts.isIdentifier(value)) return false;
    const symbol = checker.getSymbolAtLocation(value);
    const declarations = [symbol?.valueDeclaration, ...(symbol?.declarations ?? [])].filter(
      (node): node is ts.Declaration => node !== undefined,
    );
    if (declarations.some(ts.isParameter)) return true;
    const variable = declarations.find(ts.isVariableDeclaration);
    if (!variable?.initializer || seenVariables.has(variable)) return false;
    const nextSeen = new Set(seenVariables);
    nextSeen.add(variable);
    return forwardsParameter(variable.initializer, nextSeen);
  };
  if (forwardsParameter(source)) return false;

  try {
    if (!checker.isTypeAssignableTo(checker.getTypeAtLocation(source), annotatedReturn)) return false;
  } catch {
    return false;
  }
  const nextSeen = new Set(seen);
  nextSeen.add(declaration);
  return externValueSourceIsProven(checker, source, options, nextSeen);
}

function externValueSourceIsProven(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  options: IrModuleBindingResolverOptions,
  seen: Set<ts.Node> = new Set(),
): boolean {
  const value = stripParens(expr);
  if (value.kind === ts.SyntaxKind.NullKeyword) return true;
  if (seen.has(value) || moduleExternValueNeedsLegacy(value)) return false;
  seen.add(value);
  if (!externClassNameForType(checker.getTypeAtLocation(value), checker, options)) return false;
  if (ts.isObjectLiteralExpression(value)) return false;
  if (ts.isAsExpression(value) || ts.isTypeAssertionExpression(value) || ts.isNonNullExpression(value)) {
    return externValueSourceIsProven(checker, value.expression, options, seen);
  }
  if (ts.isIdentifier(value)) {
    if (directTopLevelDeclaration(value, checker, options.scriptVarModel)) return true;
    const symbol = checker.getSymbolAtLocation(value);
    const declarations = [symbol?.valueDeclaration, ...(symbol?.declarations ?? [])].filter(
      (declaration): declaration is ts.Declaration => declaration !== undefined,
    );
    if (declarations.some((declaration) => declaration.getSourceFile().isDeclarationFile)) return true;
    const parameter = declarations.find(ts.isParameter);
    if (parameter) return true;
    const variable = declarations.find(ts.isVariableDeclaration);
    return variable?.initializer ? externValueSourceIsProven(checker, variable.initializer, options, seen) : false;
  }
  if (ts.isPropertyAccessExpression(value)) {
    const symbol = checker.getSymbolAtLocation(value.name);
    return (symbol?.declarations ?? []).some((declaration) => declaration.getSourceFile().isDeclarationFile);
  }
  if (ts.isCallExpression(value)) {
    const signatureDeclaration = checker.getResolvedSignature(value)?.getDeclaration();
    if (signatureDeclaration?.getSourceFile().isDeclarationFile === true) return true;
    return sameFileExternFactoryCallIsProven(checker, value, options, seen);
  }
  if (ts.isNewExpression(value)) {
    return checker.getResolvedSignature(value)?.getDeclaration()?.getSourceFile().isDeclarationFile === true;
  }
  return false;
}

function externValueIsPassable(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  options: IrModuleBindingResolverOptions,
): boolean {
  const value = stripParens(expr);
  // Without the resolved legacy ValType, null is ambiguous: externref accepts
  // it, while nullable scalar declarations still use f64/i32 and reject it.
  if (value.kind === ts.SyntaxKind.NullKeyword) return false;
  const type = checker.getTypeAtLocation(value);
  if ((type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike)) !== 0) {
    return true;
  }
  if (!externClassNameForType(type, checker, options)) return false;
  return externValueSourceIsProven(checker, value, options);
}

/** True when a value position inside `node` reads a reference-kind module binding. */
function nodeContainsModuleExtern(
  node: ts.Node,
  resolve: (node: ts.Identifier) => IrLegacyModuleBindingIdentity | undefined,
  consumesHandle: ((node: ts.Identifier) => boolean) | undefined,
): boolean {
  let found = false;
  const visit = (candidate: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(candidate)) {
      const candidateKind = resolve(candidate)?.valueKind;
      if (
        candidateKind !== undefined &&
        bindingValue.isIrModuleReferenceValueKind(candidateKind) &&
        consumesHandle?.(candidate) !== true
      ) {
        found = true;
        return;
      }
    }
    candidate.forEachChild(visit);
  };
  visit(node);
  return found;
}

function callReceiverIsModuleExtern(
  call: ts.CallExpression,
  resolve: (node: ts.Identifier) => IrLegacyModuleBindingIdentity | undefined,
): boolean {
  const visit = (expr: ts.Expression): boolean => {
    const candidate = stripParens(expr);
    if (ts.isIdentifier(candidate)) {
      const valueKind = resolve(candidate)?.valueKind;
      return valueKind !== undefined && bindingValue.isIrModuleReferenceValueKind(valueKind);
    }
    if (ts.isPropertyAccessExpression(candidate)) return visit(candidate.expression);
    if (ts.isCallExpression(candidate)) return visit(candidate.expression);
    return false;
  };
  return ts.isPropertyAccessExpression(call.expression) && visit(call.expression.expression);
}

/**
 * Extern-valued conditionals and short-circuit expressions need control-flow
 * lowering that can preserve the branded externref on every arm. Capability C
 * deliberately leaves those shapes on the legacy path instead of accepting
 * them through checker assignability and failing after the IR claim.
 */
export function moduleExternValueNeedsLegacy(expr: ts.Expression): boolean {
  let needsLegacy = false;
  const visit = (node: ts.Node): void => {
    if (needsLegacy) return;
    if (
      ts.isConditionalExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isArrayLiteralExpression(node) ||
      (ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
          node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken))
    ) {
      needsLegacy = true;
      return;
    }
    node.forEachChild(visit);
  };
  visit(stripParens(expr));
  return needsLegacy;
}

function writeValueMatches(
  checker: ts.TypeChecker,
  declaration: IrModuleBindingDeclaration,
  targetKind: IrModuleBindingValueKind,
  value: ts.Expression,
  options: IrModuleBindingResolverOptions,
  classifyPrimitiveExpression: (expr: ts.Expression) => IrPrimitiveExpressionFamily | undefined,
  resolve: (node: ts.Identifier) => IrLegacyModuleBindingIdentity | undefined,
): boolean {
  const valueExpr = stripParens(value);
  // (#7106, #7831) An owned dynamic home accepts any value: the IR lowers it to the
  // dynamic carrier or refuses the unit when it has no boxing producer. A bare
  // `null` is the exception the builder refuses at the write (from-ast's `null`
  // arm: `nullValueAdmissible` has no dynamic carrier for it). #7127 lowers it;
  // when that lands, this refusal goes.
  if (targetKind.kind === "dynamic" && ownsDynamicHome(declaration, options))
    return valueExpr.kind !== ts.SyntaxKind.NullKeyword;
  if (targetKind.kind === "dynamic") {
    // The current IR boxing producer accepts exactly the three primitive
    // families. Object/wrapper initializers still receive the same widened
    // compatibility slot but cause module-init selection to demote until IR
    // has an object-to-dynamic materializer.
    return classifyPrimitiveExpression(valueExpr) !== undefined;
  }
  // Dynamic += returns its carrier, even when the checker infers a number.
  if (ts.isBinaryExpression(valueExpr) && valueExpr.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) {
    const left = stripParens(valueExpr.left);
    if (ts.isIdentifier(left) && resolve(left)?.valueKind.kind === "dynamic") return false;
  }
  // (#7106 S5) Only the carrier takes a carrier leaf's read: its checker type is no evidence.
  if (carrierLeafReads(valueExpr, resolve, options.scriptVarModel).length > 0) return false;
  // (#7288) …nor a direct read of any binding whose slot is the carrier (a
  // hoisted `var` read before its declaration): it lowers as a dynamic value.
  if (ts.isIdentifier(valueExpr) && resolve(valueExpr)?.valueKind.kind === "dynamic") return false;
  const certifiedWrite = certifiedScriptVarWriteMatches(checker, declaration, targetKind, valueExpr);
  if (certifiedWrite !== undefined) return certifiedWrite;
  if (targetKind.kind === "native-map") {
    // The native `$Map` carrier has exactly one producer in this slice.
    return isNativeMapConstruction(checker, valueExpr);
  }
  if (targetKind.kind === "string") {
    // Representation agreement only; isPhase1Expr separately checks lowering.
    // Follow provenance so a type assertion cannot claim a string carrier.
    return classifyPrimitiveExpression(valueExpr) === "string";
  }
  // A capability kind is certified for a variable declaration only.
  if (bindingValue.isCapabilityExternKind(targetKind))
    return (
      ts.isVariableDeclaration(declaration) &&
      bindingValue.capabilityExternWriteMatches(
        options.resolveCapabilityExternBinding,
        declaration,
        valueExpr,
        targetKind,
      )
    );
  if (targetKind.kind === "extern") {
    if (moduleExternValueNeedsLegacy(valueExpr)) return false;
    if (valueExpr.kind === ts.SyntaxKind.NullKeyword) return true;
    try {
      return (
        externValueSourceIsProven(checker, valueExpr, options) &&
        checker.isTypeAssignableTo(checker.getTypeAtLocation(valueExpr), checker.getTypeAtLocation(declaration.name))
      );
    } catch {
      return false;
    }
  }
  let scalarShapeIsLowerable = true;
  const checkScalarShape = (node: ts.Node): void => {
    if (!scalarShapeIsLowerable) return;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const operandType = checker.getTypeAtLocation(stripParens(node.operand));
      if ((operandType.flags & ts.TypeFlags.BooleanLike) === 0) {
        scalarShapeIsLowerable = false;
        return;
      }
    }
    if (ts.isConditionalExpression(node)) {
      const conditionType = checker.getTypeAtLocation(stripParens(node.condition));
      if ((conditionType.flags & ts.TypeFlags.BooleanLike) === 0) {
        scalarShapeIsLowerable = false;
        return;
      }
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) {
        const leftType = checker.getTypeAtLocation(stripParens(node.left));
        const rightType = checker.getTypeAtLocation(stripParens(node.right));
        if ((leftType.flags & ts.TypeFlags.BooleanLike) === 0 || (rightType.flags & ts.TypeFlags.BooleanLike) === 0) {
          scalarShapeIsLowerable = false;
          return;
        }
      }
      if (operator === ts.SyntaxKind.QuestionQuestionToken) {
        const leftType = checker.getTypeAtLocation(stripParens(node.left));
        if ((leftType.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) !== 0) {
          scalarShapeIsLowerable = false;
          return;
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const receiverType = checker.getTypeAtLocation(stripParens(node.expression.expression));
      const receiverIsNumber = (receiverType.flags & ts.TypeFlags.NumberLike) !== 0;
      const receiverIsBoolean = (receiverType.flags & ts.TypeFlags.BooleanLike) !== 0;
      const supportedNumberString =
        receiverIsNumber &&
        !receiverIsBoolean &&
        node.expression.name.text === "toString" &&
        node.arguments.length === 0 &&
        node.questionDotToken === undefined &&
        node.expression.questionDotToken === undefined;
      if ((receiverIsNumber || receiverIsBoolean) && !supportedNumberString) {
        scalarShapeIsLowerable = false;
        return;
      }
    }
    node.forEachChild(checkScalarShape);
  };
  checkScalarShape(valueExpr);
  if (!scalarShapeIsLowerable) return false;
  const valueKind = scalarKind(checker.getTypeAtLocation(valueExpr), options);
  if (!valueKind || valueKind.kind !== targetKind.kind) return false;
  return targetKind.kind !== "i32" || (valueKind.kind === "i32" && valueKind.semantic === targetKind.semantic);
}

function exactTopLevelVariableDeclaration(
  node: ts.Identifier,
  checker: ts.TypeChecker,
  model: ScriptVarModel,
): ts.VariableDeclaration | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol) return undefined;
  const sourceFile = node.getSourceFile();
  const candidates = [symbol.valueDeclaration, ...(symbol.declarations ?? [])];
  const declarations = new Set(
    candidates.filter(
      (candidate): candidate is ts.VariableDeclaration =>
        isModuleBindingDeclaration(candidate, sourceFile, model) && ts.isVariableDeclaration(candidate),
    ),
  );
  return declarations.size === 1 ? [...declarations][0] : undefined;
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function identifierIsWritten(node: ts.Identifier): boolean {
  let target: ts.Node = node;
  let parent = target.parent;
  while (
    (ts.isParenthesizedExpression(parent) && parent.expression === target) ||
    (ts.isArrayLiteralExpression(parent) && parent.elements.includes(target as ts.Expression)) ||
    (ts.isObjectLiteralExpression(parent) && parent.properties.includes(target as ts.ObjectLiteralElementLike)) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === target) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === target) ||
    (ts.isSpreadElement(parent) && parent.expression === target) ||
    (ts.isSpreadAssignment(parent) && parent.expression === target)
  ) {
    target = parent;
    parent = target.parent;
  }
  if (ts.isBinaryExpression(parent) && parent.left === target && isAssignmentOperator(parent.operatorToken.kind)) {
    return true;
  }
  if (
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return true;
  }
  return (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === target;
}

function isVarModuleDeclaration(declaration: ts.VariableDeclaration): boolean {
  return (
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0
  );
}

function sourceBindingIsStable(checker: ts.TypeChecker, declaration: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(declaration.name)) return false;
  const symbol = checker.getSymbolAtLocation(declaration.name);
  if (!symbol) return false;
  let stable = true;
  const visit = (node: ts.Node): void => {
    if (!stable) return;
    if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol && identifierIsWritten(node)) {
      stable = false;
      return;
    }
    node.forEachChild(visit);
  };
  declaration.getSourceFile().forEachChild(visit);
  return stable;
}

function matchingRetainedMethodAssignment(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  receiverSymbol: ts.Symbol,
  methodName: string,
): ts.BinaryExpression | undefined {
  const writes: ts.BinaryExpression[] = [];
  let unsupportedWrite = false;
  const visit = (node: ts.Node): void => {
    if (unsupportedWrite) return;
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.name.text === methodName &&
      checker.getSymbolAtLocation(node.expression) === receiverSymbol
    ) {
      const parent = node.parent;
      if (
        ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        writes.push(parent);
      } else if (
        (ts.isBinaryExpression(parent) && parent.left === node && isAssignmentOperator(parent.operatorToken.kind)) ||
        ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
          (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
        (ts.isDeleteExpression(parent) && parent.expression === node)
      ) {
        unsupportedWrite = true;
        return;
      }
    }
    node.forEachChild(visit);
  };
  sourceFile.forEachChild(visit);
  if (unsupportedWrite || writes.length !== 1) return undefined;
  const assignment = writes[0]!;
  return ts.isExpressionStatement(assignment.parent) && assignment.parent.parent === sourceFile
    ? assignment
    : undefined;
}

/**
 * Prove that a retained-call argument can cross the receiver-first dynamic
 * dispatcher bridge without a build-time representation guess.
 *
 * Dynamic values pass through, numbers and strings have canonical boxes, and
 * reference values use the established externalization path. Boolean values
 * deliberately remain excluded: their i32 carrier is ambiguous at this seam
 * unless the lowerer also receives an exact boolean-brand proof.
 */
function retainedMethodArgumentIsBridgeable(checker: ts.TypeChecker, argument: ts.Expression): boolean {
  const type = checker.getTypeAtLocation(stripParens(argument));
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  if ((type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike)) !== 0) return true;
  if ((type.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)) !== 0) return true;
  return false;
}

function makeRetainedFunctionMethodPlan(
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  call: ts.CallExpression,
): IrRetainedFunctionMethodPlan | undefined {
  if (
    call.questionDotToken ||
    call.typeArguments?.length ||
    !ts.isPropertyAccessExpression(call.expression) ||
    !ts.isIdentifier(call.expression.expression) ||
    !ts.isIdentifier(call.expression.name) ||
    call.arguments.some(ts.isSpreadElement)
  ) {
    return undefined;
  }
  if (call.arguments.some((argument) => !retainedMethodArgumentIsBridgeable(checker, argument))) {
    return undefined;
  }
  const receiver = call.expression.expression;
  const receiverDeclaration = exactTopLevelVariableDeclaration(receiver, checker, model);
  const receiverTarget = receiverDeclaration?.initializer ? stripParens(receiverDeclaration.initializer) : undefined;
  if (
    !receiverDeclaration ||
    !receiverTarget ||
    !ts.isFunctionExpression(receiverTarget) ||
    !isVarModuleDeclaration(receiverDeclaration) ||
    !sourceBindingIsStable(checker, receiverDeclaration)
  ) {
    return undefined;
  }
  const receiverSymbol = checker.getSymbolAtLocation(receiver);
  if (!receiverSymbol || checker.getSymbolAtLocation(receiverDeclaration.name) !== receiverSymbol) return undefined;
  const methodName = call.expression.name.text;
  const assignment = matchingRetainedMethodAssignment(
    checker,
    receiverDeclaration.getSourceFile(),
    receiverSymbol,
    methodName,
  );
  const methodTarget = assignment ? stripParens(assignment.right) : undefined;
  if (
    !methodTarget ||
    !ts.isFunctionExpression(methodTarget) ||
    methodTarget.asteriskToken ||
    methodTarget.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ||
    methodTarget.typeParameters?.length ||
    call.arguments.length !== methodTarget.parameters.length ||
    methodTarget.parameters.some(
      (parameter) =>
        !ts.isIdentifier(parameter.name) ||
        parameter.dotDotDotToken !== undefined ||
        parameter.questionToken !== undefined ||
        parameter.initializer !== undefined,
    )
  ) {
    return undefined;
  }
  return {
    receiverDeclaration,
    receiverTarget,
    methodTarget,
    receiverName: receiver.text,
    methodName,
    arity: call.arguments.length,
  };
}

function exactTopLevelFunctionDeclaration(
  node: ts.Identifier,
  checker: ts.TypeChecker,
): ts.FunctionDeclaration | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol) return undefined;
  const sourceFile = node.getSourceFile();
  const declarations = new Set(
    [symbol.valueDeclaration, ...(symbol.declarations ?? [])].filter(
      (candidate): candidate is ts.FunctionDeclaration =>
        candidate !== undefined &&
        ts.isFunctionDeclaration(candidate) &&
        candidate.getSourceFile() === sourceFile &&
        candidate.parent === sourceFile &&
        candidate.name !== undefined,
    ),
  );
  if (declarations.size !== 1) return undefined;
  const declaration = [...declarations][0]!;
  return checker.getSymbolAtLocation(declaration.name!) === symbol ? declaration : undefined;
}

function stableCallReceiverIsAdmissible(receiver: ts.Expression): boolean {
  // The executable #3796 bridge currently proves only Acorn's exact live
  // receiver carrier. Do not use checker nullability here: allowJs/strict:false
  // and unresolved type parameters can erase the evidence needed to
  // distinguish a live receiver from the unbound/null sentinel.
  return stripParens(receiver).kind === ts.SyntaxKind.ThisKeyword;
}

function containsOptionalChainSegment(node: ts.Node): boolean {
  let found = false;
  const visit = (candidate: ts.Node): void => {
    if (found) return;
    if (
      (ts.isPropertyAccessExpression(candidate) ||
        ts.isElementAccessExpression(candidate) ||
        ts.isCallExpression(candidate)) &&
      candidate.questionDotToken !== undefined
    ) {
      found = true;
      return;
    }
    candidate.forEachChild(visit);
  };
  visit(node);
  return found;
}

export function sourceModuleExportsSymbol(
  sourceFile: ts.SourceFile,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return true;
  try {
    return checker.getExportsOfModule(moduleSymbol).some((exported) => {
      const target = (exported.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(exported) : exported;
      return target === symbol;
    });
  } catch {
    // Export identity is part of the closed-world proof. A checker failure
    // cannot safely be interpreted as "module-private".
    return true;
  }
}

function stableCallSiteForReference(
  reference: ts.Identifier,
  declaration: ts.FunctionDeclaration,
): IrStableFunctionCallSite | undefined {
  const access = reference.parent;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.expression !== reference ||
    access.questionDotToken !== undefined ||
    access.name.text !== "call"
  ) {
    return undefined;
  }
  const call = access.parent;
  if (
    !ts.isCallExpression(call) ||
    call.expression !== access ||
    call.questionDotToken !== undefined ||
    call.typeArguments?.length ||
    call.arguments.length !== declaration.parameters.length + 1 ||
    call.arguments.some(ts.isSpreadElement) ||
    containsOptionalChainSegment(call)
  ) {
    return undefined;
  }
  const receiver = call.arguments[0]!;
  if (!stableCallReceiverIsAdmissible(receiver)) return undefined;
  return { call, receiver, arguments: call.arguments.slice(1) };
}

function targetThisUsesOnlyDynamicMemberRoots(declaration: ts.FunctionDeclaration): boolean {
  const body = declaration.body;
  if (!body || containsOptionalChainSegment(body)) return false;
  let sawThis = false;
  let supported = true;
  const visit = (node: ts.Node): void => {
    if (!supported) return;
    if (
      node !== body &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isConstructorDeclaration(node))
    ) {
      return;
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      sawThis = true;
      const parent = node.parent;
      const memberRootIsRead = (access: ts.Expression): boolean => {
        const use = access.parent;
        if (ts.isBinaryExpression(use) && use.left === access && isAssignmentOperator(use.operatorToken.kind)) {
          return false;
        }
        if (
          (ts.isPrefixUnaryExpression(use) || ts.isPostfixUnaryExpression(use)) &&
          use.operand === access &&
          (use.operator === ts.SyntaxKind.PlusPlusToken || use.operator === ts.SyntaxKind.MinusMinusToken)
        ) {
          return false;
        }
        return !(ts.isDeleteExpression(use) && use.expression === access);
      };
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === node &&
        parent.questionDotToken === undefined &&
        memberRootIsRead(parent)
      ) {
        return;
      }
      if (
        ts.isElementAccessExpression(parent) &&
        parent.expression === node &&
        parent.questionDotToken === undefined &&
        memberRootIsRead(parent) &&
        (ts.isStringLiteralLike(stripParens(parent.argumentExpression)) ||
          ts.isNumericLiteral(stripParens(parent.argumentExpression)))
      ) {
        return;
      }
      supported = false;
      return;
    }
    node.forEachChild(visit);
  };
  body.forEachChild(visit);
  return sawThis && supported;
}

function makeStableFunctionCallPlan(
  checker: ts.TypeChecker,
  node: ts.FunctionDeclaration | ts.CallExpression,
  cache: Map<ts.FunctionDeclaration, IrStableFunctionCallPlan | null>,
): IrStableFunctionCallPlan | undefined {
  const targetIdentifier = ts.isFunctionDeclaration(node)
    ? node.name
    : ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)
      ? node.expression.expression
      : undefined;
  if (!targetIdentifier) return undefined;
  const declaration = exactTopLevelFunctionDeclaration(targetIdentifier, checker);
  const sourceFile = declaration?.getSourceFile();
  const declarationSymbol = declaration?.name ? checker.getSymbolAtLocation(declaration.name) : undefined;
  if (
    !declaration ||
    !sourceFile ||
    !declarationSymbol ||
    // A source-local scan is whole-program proof only for a module-private
    // declaration. Global scripts and exported declarations can acquire
    // references from other files that are absent from this traversal.
    !ts.isExternalModule(sourceFile) ||
    declaration.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword,
    ) ||
    sourceModuleExportsSymbol(sourceFile, declarationSymbol, checker) ||
    !declaration.body ||
    declaration.asteriskToken ||
    declaration.typeParameters?.length ||
    declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ||
    declaration.parameters.length !== 4 ||
    declaration.parameters.some(
      (parameter) =>
        !ts.isIdentifier(parameter.name) ||
        parameter.name.text === "this" ||
        parameter.dotDotDotToken !== undefined ||
        parameter.questionToken !== undefined ||
        parameter.initializer !== undefined,
    ) ||
    !targetThisUsesOnlyDynamicMemberRoots(declaration)
  ) {
    return undefined;
  }
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature || signature.getParameters().length !== declaration.parameters.length) return undefined;

  let plan = cache.get(declaration);
  if (plan === null) return undefined;
  if (plan === undefined) {
    const symbol = checker.getSymbolAtLocation(declaration.name!);
    if (!symbol) {
      cache.set(declaration, null);
      return undefined;
    }
    const callSites: IrStableFunctionCallSite[] = [];
    let stable = true;
    const visit = (candidate: ts.Node): void => {
      if (!stable) return;
      if (
        ts.isIdentifier(candidate) &&
        candidate !== declaration.name &&
        checker.getSymbolAtLocation(candidate) === symbol
      ) {
        const callSite = stableCallSiteForReference(candidate, declaration);
        if (!callSite) {
          stable = false;
          return;
        }
        callSites.push(callSite);
      }
      candidate.forEachChild(visit);
    };
    declaration.getSourceFile().forEachChild(visit);
    plan =
      stable && callSites.length > 0
        ? {
            declaration,
            signature,
            targetName: declaration.name!.text,
            arity: declaration.parameters.length,
            callSites,
          }
        : null;
    cache.set(declaration, plan);
  }
  if (!plan) return undefined;
  return ts.isCallExpression(node) && !plan.callSites.some((site) => site.call === node) ? undefined : plan;
}

function staticStringFromExpression(
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  expression: ts.Expression,
  seen: Set<ts.VariableDeclaration>,
): string | undefined {
  const value = stripParens(expression);
  if (ts.isStringLiteralLike(value)) return value.text;
  if (ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticStringFromExpression(checker, model, value.left, new Set(seen));
    if (left === undefined) return undefined;
    const right = staticStringFromExpression(checker, model, value.right, new Set(seen));
    return right === undefined ? undefined : left + right;
  }
  if (!ts.isIdentifier(value)) return undefined;
  const declaration = exactTopLevelVariableDeclaration(value, checker, model);
  if (!declaration?.initializer || seen.has(declaration) || !sourceBindingIsStable(checker, declaration)) {
    return undefined;
  }
  const nextSeen = new Set(seen);
  nextSeen.add(declaration);
  return staticStringFromExpression(checker, model, declaration.initializer, nextSeen);
}

function staticRegExpInitializer(
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  initializer: ts.Expression,
): { readonly pattern: string; readonly flags: string } | undefined {
  const value = stripParens(initializer);
  if (value.kind === ts.SyntaxKind.RegularExpressionLiteral) {
    const text = value.getText();
    const lastSlash = text.lastIndexOf("/");
    if (lastSlash <= 0) return undefined;
    return { pattern: text.slice(1, lastSlash), flags: text.slice(lastSlash + 1) };
  }
  if (!ts.isNewExpression(value) && !ts.isCallExpression(value)) return undefined;
  if (!ts.isIdentifier(value.expression) || value.expression.text !== "RegExp") return undefined;
  const constructorSymbol = checker.getSymbolAtLocation(value.expression);
  if (
    constructorSymbol &&
    (constructorSymbol.declarations ?? []).some((declaration) => !declaration.getSourceFile().isDeclarationFile)
  ) {
    return undefined;
  }
  const args = value.arguments ?? [];
  if (args.length < 1 || args.length > 2 || args.some(ts.isSpreadElement)) return undefined;
  const pattern = staticStringFromExpression(checker, model, args[0]!, new Set());
  if (pattern === undefined) return undefined;
  const flags = args[1] === undefined ? "" : staticStringFromExpression(checker, model, args[1], new Set());
  if (flags === undefined || flags.includes("g") || flags.includes("y")) return undefined;
  return { pattern, flags };
}

function makeStaticRegExpTestPlan(
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  node: ts.Expression,
): IrStaticRegExpTestPlan | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  const declaration = exactTopLevelVariableDeclaration(node, checker, model);
  if (
    !declaration?.initializer ||
    !isVarModuleDeclaration(declaration) ||
    !sourceBindingIsStable(checker, declaration)
  ) {
    return undefined;
  }
  const initializer = staticRegExpInitializer(checker, model, declaration.initializer);
  return initializer ? { declaration, ...initializer } : undefined;
}

function makeStaticNumericArrayPlan(
  checker: ts.TypeChecker,
  model: ScriptVarModel,
  node: ts.Expression,
): IrStaticNumericArrayPlan | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  const declaration = exactTopLevelVariableDeclaration(node, checker, model);
  if (
    !declaration?.initializer ||
    !isVarModuleDeclaration(declaration) ||
    !ts.isArrayLiteralExpression(stripParens(declaration.initializer)) ||
    !sourceBindingIsStable(checker, declaration)
  ) {
    return undefined;
  }
  const type = checker.getTypeAtLocation(declaration.name);
  const element = type.getNumberIndexType();
  return element && (element.flags & ts.TypeFlags.NumberLike) !== 0 ? { declaration } : undefined;
}

export function makeIrLegacyModuleBindingResolver(
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
): IrLegacyModuleBindingResolver {
  const isAmbientBinding = makeIrAmbientBindingPredicate(checker);
  const classifyPrimitiveExpression = makeIrPrimitiveExpressionClassifier(checker);
  const isLibOnlyBinding = makeIrAmbientBindingPredicate(checker, "every");
  const resolveCapabilityExtern = options.resolveCapabilityExternBinding;
  const stableFunctionCallPlans = new Map<ts.FunctionDeclaration, IrStableFunctionCallPlan | null>();
  const inspectDirectBinding = (node: ts.Identifier, writeValue?: ts.Expression): IrLegacyModuleBindingInspection => {
    const declaration = directTopLevelDeclaration(node, checker, options.scriptVarModel, options);
    if (!declaration) return { kind: "not-direct" };
    const statement = declaration.parent.parent;
    // Ambient declarations establish a real checker identity but allocate no
    // legacy `__mod_*` slot. Keep them visible to isDirectModuleBinding below
    // so leaked flat scope names cannot impersonate them, while declining
    // them as supported storage here.
    if (
      declaration.getSourceFile().isDeclarationFile ||
      (ts.isVariableStatement(statement) &&
        statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword))
    ) {
      return { kind: "unsupported", declaration, arm: "ambient-declaration" };
    }
    const declaredLexical = lexicalFlags(declaration);
    const lexical = declaredLexical !== 0 && ts.isVariableDeclaration(declaration) ? declaration : undefined;
    const mutable = (declaredLexical & ts.NodeFlags.Const) === 0;
    if (writeValue !== undefined && !mutable) return { kind: "unsupported", declaration, arm: "write-to-immutable" };

    // #4204/#4206 — direct codegen widens this binding's compatibility slot
    // to externref. IR cannot yet own the corresponding general dynamic
    // assignment/read boundaries, so reject before claim instead of resolving
    // the same slot as f64/i32 and tripping the Program ABI invariant later.
    // (#7132) A script var whose actual sole legacy home is dynamic already
    // shares the IR dynamic carrier. Keep the general heterogeneous refusal
    // for every other home; do not infer storage from the checker type alone.
    const dynamicHome = ownsDynamicHome(declaration, options);
    // (#8466) A write to a `const` stores nothing, but widens the slot the ordinary pipeline shares with legacy.
    if (
      (mutable || !options.lexicalHome) &&
      !dynamicHome &&
      heterogeneousAssignmentRetypesModuleBinding(options.oracle ?? checker, declaration)
    ) {
      return { kind: "unsupported", declaration, arm: "heterogeneous-assignment-retype" };
    }

    const declaredType = checker.getTypeAtLocation(declaration.name);
    const home = scriptVarHomeOf(declaration, options);
    // (#7274) A provider-certified script var in the externref dynamic home
    // keeps its provider's typed handle on the same slot.
    const scriptVarCapability =
      home === "dynamic" && ts.isVariableDeclaration(declaration)
        ? bindingValue.resolveCapabilityExternKind(resolveCapabilityExtern, declaration, writeValue)
        : undefined;
    // #4208 S2 — a non-fast update target whose initializer representation
    // cannot hold the Number written by `++` / `--` uses the IR dynamic
    // carrier. Fast mode has a `$AnyValue` dynamic carrier while compatibility
    // allocation currently widens these globals to externref, so it stays on
    // direct codegen until that ABI is unified.
    let valueKind =
      scriptVarCapability ??
      (home === "dynamic" ||
      (options.numberStorage === "f64" && updateRetypesModuleBinding(checker, declaration)) ||
      // (#8378) A `let`/`const` the checker types as a number, a store of which may be a BigInt.
      (lexical && (declaredType.flags & ts.TypeFlags.NumberLike) !== 0 && ownsDynamicHome(lexical, options))
        ? ({ kind: "dynamic" } as const)
        : (scalarKind(declaredType, options) ?? scriptVarReferenceKind(home, declaration, declaredType, checker)));
    // A Prepared lexical home can override a scalar inferred from the library signature.
    if (valueKind && lexical && dynamicHome) valueKind = { kind: "dynamic" };
    if (!valueKind && lexical && options.allowHostExterns === true) {
      const className = externClassNameForType(declaredType, checker, options);
      if (className) {
        valueKind = { kind: "extern", className };
      }
    }
    if (!valueKind && lexical)
      valueKind = bindingValue.resolveCapabilityExternKind(resolveCapabilityExtern, lexical, writeValue);
    // (#4461) Host-free carrier for the same builtin. Deliberately NOT folded
    // into the arm above: `allowHostExterns` is false on this lane, and the
    // resulting storage is the native `$Map` struct rather than an externref.
    if (!valueKind && lexical && isNativeMapStorageType(declaredType, checker, options)) {
      valueKind = { kind: "native-map", className: "Map" } as const;
    }
    // (#3523 R4-M1) Lexical strings use one value kind and the actual backend's allocated string carrier.
    // Script var homes are resolved above. Compatibility vars that can be read before their initializer can
    // instead widen to externref, so treating them as lexical strings would break the Program ABI.
    if (!valueKind && lexical && !dynamicHome && isModuleStringStorageType(declaredType, checker)) {
      // Standalone Prepared globals cannot reserve a non-scalar string. Use the existing JS carrier.
      valueKind =
        options.lexicalHome &&
        options.allowHostExterns === false &&
        lexical.getSourceFile().flags & ts.NodeFlags.JavaScriptFile &&
        !ts.isExternalModule(lexical.getSourceFile())
          ? ({ kind: "dynamic" } as const)
          : ({ kind: "string" } as const);
    }
    // (#5289) An `any`/`unknown` module binding. ONE kind for both lanes, like the `string` arm above: legacy's
    // allocation (`resolveWasmType`, src/codegen/index.ts) and IR's resolution (`resolveIrDynamicCarrierType`,
    // src/codegen/any-helpers.ts) choose the carrier by ONE function of ONE flag (`ctx.fast` → `(ref null
    // $AnyValue)`, else externref). `resolveModuleBindingGlobal`'s `dynamic` arm already calls the second, so
    // admitting the binding does not WIDEN the storage-agreement check: a lane whose slot was widened for another
    // reason disagrees loudly as an `abi-type-index-mismatch`, never silently.
    //
    // `let`/`const` only, deliberately excluding `var`, on the same measured grounds as R4-M1's string arm: every
    // legacy arm that widens a module slot away from the checker-inferred type is `var`-specific, and the widened
    // carrier is `externref`, which in FAST mode is not the dynamic carrier; that disagreement is only reportable as
    // a hard Program-ABI invariant, so the arm excludes it by construction.
    //
    // (#7831) So has a `let`/`const` in its dynamic home; the ordinary pipeline, on legacy's slots, names none.
    if (!valueKind && lexical && (isModuleDynamicStorageType(declaredType) || dynamicHome))
      valueKind = { kind: "dynamic" } as const;
    if (!valueKind) return { kind: "unsupported", declaration, arm: "no-value-kind" };
    const capabilityCertified = scriptVarCapability !== undefined;
    if (!certifiedScriptVarUse(valueKind, capabilityCertified, node, declaration, classifyPrimitiveExpression))
      return { kind: "unsupported", declaration, arm: "script-var-use-site" };
    if (
      writeValue !== undefined &&
      !writeValueMatches(checker, declaration, valueKind, writeValue, options, classifyPrimitiveExpression, resolve)
    ) {
      return { kind: "unsupported", declaration, arm: "write-value-mismatch" };
    }
    return { kind: "supported", identity: { declaration, mutable, valueKind } };
  };
  const resolve = (node: ts.Identifier, writeValue?: ts.Expression): IrLegacyModuleBindingIdentity | undefined => {
    try {
      const inspected = inspectDirectBinding(node, writeValue);
      return inspected.kind === "supported" ? inspected.identity : undefined;
    } catch {
      return undefined;
    }
  };
  return Object.assign(resolve, {
    inspectDirectBinding,
    isDirectModuleBinding(node: ts.Identifier): boolean {
      try {
        return directTopLevelDeclaration(node, checker, options.scriptVarModel, options) !== undefined;
      } catch {
        return false;
      }
    },
    isAmbientBinding,
    isLibOnlyBinding,
    undefinedReadOf: (node: ts.Identifier) => (options.oracle ?? checkerOracleOf(checker)).undefinedReadOf(node),
    readsStringValue: (node: ts.Identifier) =>
      stringBindingReadIsValue(checker, node, resolve, classifyPrimitiveExpression, isLibOnlyBinding),
    localVariableDeclaration(node: ts.Identifier): ts.VariableDeclaration | undefined {
      try {
        return localVariableDeclaration(node, checker);
      } catch {
        return undefined;
      }
    },
    localValueDeclaration(node: ts.Identifier): ts.Declaration | undefined {
      try {
        return localValueDeclaration(node, checker);
      } catch {
        return undefined;
      }
    },
    externCallArgumentsMatch(call: ts.CallExpression | ts.NewExpression): boolean {
      try {
        const containsModuleExtern = (node: ts.Node): boolean =>
          nodeContainsModuleExtern(node, resolve, options.consumesCapabilityHandle);
        const callArguments = call.arguments ?? [];
        const signature = checker.getResolvedSignature(call);
        const moduleExternReceiver = ts.isCallExpression(call) && callReceiverIsModuleExtern(call, resolve);
        if (!signature) return !moduleExternReceiver && !callArguments.some(containsModuleExtern);
        const parameters = signature.getParameters();
        const argumentMatches = (rawArgument: ts.Expression, parameterIndex: number): boolean => {
          const argument = stripParens(rawArgument);
          if (moduleExternReceiver && !externValueIsPassable(checker, argument, options)) return false;
          if (!ts.isIdentifier(argument)) return !containsModuleExtern(argument);
          const binding = resolve(argument);
          // (#4461) A native `$Map` binding has no cross-boundary parameter
          // ABI at all — the struct reference cannot be branded against a
          // declared parameter class the way an externref handle can — so it
          // is refused as an argument outright rather than brand-matched.
          if (!binding) return true;
          const bindingKind = binding.valueKind;
          if (bindingKind.kind === "native-map") return false;
          const bindingClassName = bindingValue.externBoundaryClassName(bindingKind);
          if (bindingClassName === undefined) return true;
          const parameter = parameters[parameterIndex];
          const parameterDeclaration = parameter?.valueDeclaration ?? parameter?.declarations?.[0];
          if (
            !parameter ||
            !parameterDeclaration ||
            (ts.isParameter(parameterDeclaration) && parameterDeclaration.dotDotDotToken)
          ) {
            return false;
          }
          const parameterType = checker.getNonNullableType(
            checker.getTypeOfSymbolAtLocation(parameter, parameterDeclaration),
          );
          const parameterClassName = parameterType.getSymbol()?.name ?? parameterType.aliasSymbol?.name;
          return parameterClassName === bindingClassName;
        };
        let parameterIndex = 0;
        for (const rawArgument of callArguments) {
          if (ts.isSpreadElement(rawArgument)) {
            const spreadSource = stripParens(rawArgument.expression);
            if (!ts.isArrayLiteralExpression(spreadSource)) return false;
            for (const element of spreadSource.elements) {
              if (ts.isOmittedExpression(element) || ts.isSpreadElement(element)) return false;
              if (!argumentMatches(element, parameterIndex)) return false;
              parameterIndex++;
            }
            continue;
          }
          if (!argumentMatches(rawArgument, parameterIndex)) return false;
          parameterIndex++;
        }
        return true;
      } catch {
        return false;
      }
    },
    externValueIsPassable(value: ts.Expression): boolean {
      try {
        return externValueIsPassable(checker, value, options);
      } catch {
        return false;
      }
    },
    scalarExpressionFamily(expr: ts.Expression): "f64" | "boolean" | undefined {
      try {
        const type = checker.getTypeAtLocation(stripParens(expr));
        if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) return "boolean";
        if ((type.flags & ts.TypeFlags.NumberLike) !== 0) return "f64";
        return undefined;
      } catch {
        return undefined;
      }
    },
    supportsHostNumberToString: options.allowHostExterns === true,
    bindingValueMatches(node: ts.Identifier, value: ts.Expression): boolean {
      try {
        const identity = resolve(node);
        if (!identity) return false;
        return writeValueMatches(
          checker,
          identity.declaration,
          identity.valueKind,
          value,
          options,
          classifyPrimitiveExpression,
          resolve,
        );
      } catch {
        return false;
      }
    },
    staticRegExpTestPlan(node: ts.Expression): IrStaticRegExpTestPlan | undefined {
      try {
        return makeStaticRegExpTestPlan(checker, options.scriptVarModel, node);
      } catch {
        return undefined;
      }
    },
    staticNumericArrayPlan(node: ts.Expression): IrStaticNumericArrayPlan | undefined {
      try {
        return makeStaticNumericArrayPlan(checker, options.scriptVarModel, node);
      } catch {
        return undefined;
      }
    },
    retainedFunctionMethodPlan(call: ts.CallExpression): IrRetainedFunctionMethodPlan | undefined {
      try {
        return makeRetainedFunctionMethodPlan(checker, options.scriptVarModel, call);
      } catch {
        return undefined;
      }
    },
    fnctorArrayMethodPlan(call: ts.CallExpression): IrFnctorArrayMethodPlan | undefined {
      try {
        return makeFnctorArrayMethodPlan(checker, call, options.stableFnctorArrayPrototypeNames);
      } catch {
        return undefined;
      }
    },
    stableFunctionCallPlan(node: ts.FunctionDeclaration | ts.CallExpression): IrStableFunctionCallPlan | undefined {
      if (options.numberStorage !== "f64") return undefined;
      try {
        return makeStableFunctionCallPlan(checker, node, stableFunctionCallPlans);
      } catch {
        return undefined;
      }
    },
  });
}

export function makeIrModuleBindingResolver(
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
): IrLegacyModuleBindingResolver;
export function makeIrModuleBindingResolver(
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
  identityContext: IrPlanningIdentityContext,
): IrModuleBindingResolver;
export function makeIrModuleBindingResolver(
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
  identityContext?: IrPlanningIdentityContext,
): IrLegacyModuleBindingResolver | IrModuleBindingResolver {
  const legacy = makeIrLegacyModuleBindingResolver(checker, options);
  if (!identityContext) return legacy;

  const ownerAt = (node: ts.Node): IrUnitId => requireIrPlanningOwnerUnitId(identityContext, node);
  const bindingLocation = (
    declaration: IrModuleBindingDeclaration,
  ): Pick<
    IrModuleBindingIdentity,
    "globalBindingId" | "tdzBindingId" | "storageOwnerUnitId" | "sourceId" | "declarationOrdinal"
  > => {
    const sourceFile = declaration.getSourceFile();
    const sourceId = requireIrPlanningSourceId(identityContext, sourceFile);
    if (identityContext.sourceFileBySourceId.get(sourceId) !== sourceFile) {
      return planningInvariant(
        "source-record-mismatch",
        `module binding source ${sourceFile.fileName} does not resolve back to the exact planning SourceFile`,
      );
    }
    const declarationOrdinal = moduleBindingDeclarationOrder(sourceFile, options.scriptVarModel).indexOf(declaration);
    if (declarationOrdinal < 0) {
      return planningInvariant(
        "source-record-mismatch",
        `module binding declaration is not in the exact top-level population of ${sourceFile.fileName}`,
      );
    }
    return {
      globalBindingId: irModuleGlobalBindingId(sourceId, declarationOrdinal),
      tdzBindingId: irModuleTdzGlobalBindingId(sourceId, declarationOrdinal),
      storageOwnerUnitId: requireIrPlanningOwnerUnitId(identityContext, declaration),
      sourceId,
      declarationOrdinal,
    };
  };
  const bindingIdentity = (
    identity: IrLegacyModuleBindingIdentity,
  ): Pick<
    IrModuleBindingIdentity,
    "globalBindingId" | "tdzBindingId" | "storageOwnerUnitId" | "sourceId" | "declarationOrdinal"
  > => bindingLocation(identity.declaration);
  const nestedAccessorDynamicBinding = (
    ownerUnitId: IrUnitId,
    node: ts.Identifier,
    inspected: IrLegacyModuleBindingInspection,
    writeValue?: ts.Expression,
  ): IrLegacyModuleBindingIdentity | undefined => {
    if (inspected.kind === "supported") return undefined;
    const owner = identityContext.terminalByUnitId.get(ownerUnitId);
    const ownerDeclaration = identityContext.declarationByUnitId.get(ownerUnitId);
    const ownerClass = ownerDeclaration?.parent;
    const boundedTopLevelAccessor =
      owner?.containingTerminalOwnerId === undefined &&
      ownerClass !== undefined &&
      (ts.isClassDeclaration(ownerClass) || ts.isClassExpression(ownerClass)) &&
      isBoundedPreparedAccessorClass(ownerClass);
    const boundedSelectionCandidate =
      options.allowBoundedTopLevelAccessorSelectionCandidates === true && boundedTopLevelAccessor;
    const exactSelectedTopLevelAccessor =
      boundedTopLevelAccessor &&
      selectedTopLevelAccessorUnitIdsByContext.get(identityContext)?.has(ownerUnitId) === true;
    const declaration =
      inspected.kind === "unsupported"
        ? inspected.declaration
        : uniqueTopLevelVariableDeclaration(node, checker, options.scriptVarModel);
    if (
      (owner?.containingTerminalOwnerId === undefined &&
        !boundedSelectionCandidate &&
        !exactSelectedTopLevelAccessor) ||
      !ownerDeclaration ||
      !ts.isSetAccessorDeclaration(ownerDeclaration) ||
      ownerDeclaration.parameters.length !== 1 ||
      !ts.isIdentifier(ownerDeclaration.parameters[0]!.name) ||
      !declaration ||
      !ts.isIdentifier(declaration.name) ||
      declaration.initializer !== undefined ||
      !ts.isVariableDeclarationList(declaration.parent) ||
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      return undefined;
    }
    const declaredType = checker.getTypeAtLocation(declaration.name);
    if ((declaredType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0) return undefined;
    if (writeValue !== undefined) {
      if (!ts.isIdentifier(writeValue)) return undefined;
      const parameterName = ownerDeclaration.parameters[0]!.name as ts.Identifier;
      if (checker.getSymbolAtLocation(writeValue) !== checker.getSymbolAtLocation(parameterName)) return undefined;
    }
    return { declaration, mutable: true, valueKind: { kind: "dynamic" } };
  };
  const inspectDirectBinding = (node: ts.Identifier, writeValue?: ts.Expression): IrModuleBindingInspection => {
    const ownerUnitId = ownerAt(node);
    const inspected = legacy.inspectDirectBinding(node, writeValue);
    const identity =
      inspected.kind === "supported"
        ? inspected.identity
        : nestedAccessorDynamicBinding(ownerUnitId, node, inspected, writeValue);
    if (identity) {
      return { kind: "supported", identity: { ...identity, ownerUnitId, ...bindingIdentity(identity) } };
    }
    return inspected.kind === "unsupported" ? inspected : { kind: "not-direct" };
  };
  const resolve = (node: ts.Identifier, writeValue?: ts.Expression): IrModuleBindingIdentity | undefined => {
    try {
      const inspected = inspectDirectBinding(node, writeValue);
      return inspected.kind === "supported" ? inspected.identity : undefined;
    } catch (error) {
      rethrowPlanningInvariant(error);
      return undefined;
    }
  };

  return Object.assign(resolve, {
    inspectDirectBinding,
    isDirectModuleBinding(node: ts.Identifier): boolean {
      ownerAt(node);
      return legacy.isDirectModuleBinding(node);
    },
    isAmbientBinding(node: ts.Identifier): boolean {
      ownerAt(node);
      return legacy.isAmbientBinding(node);
    },
    isLibOnlyBinding(node: ts.Identifier): boolean {
      ownerAt(node);
      return legacy.isLibOnlyBinding(node);
    },
    undefinedReadOf(node: ts.Identifier): UndefinedRead {
      ownerAt(node);
      return legacy.undefinedReadOf(node);
    },
    localVariableDeclaration(node: ts.Identifier): ts.VariableDeclaration | undefined {
      ownerAt(node);
      return legacy.localVariableDeclaration(node);
    },
    localValueDeclaration(node: ts.Identifier): ts.Declaration | undefined {
      ownerAt(node);
      return legacy.localValueDeclaration(node);
    },
    externCallArgumentsMatch(call: ts.CallExpression | ts.NewExpression): boolean {
      ownerAt(call);
      return legacy.externCallArgumentsMatch(call);
    },
    externValueIsPassable(value: ts.Expression): boolean {
      ownerAt(value);
      return legacy.externValueIsPassable(value);
    },
    scalarExpressionFamily(expr: ts.Expression): "f64" | "boolean" | undefined {
      ownerAt(expr);
      return legacy.scalarExpressionFamily(expr);
    },
    supportsHostNumberToString: legacy.supportsHostNumberToString,
    bindingValueMatches(node: ts.Identifier, value: ts.Expression): boolean {
      ownerAt(node);
      return legacy.bindingValueMatches(node, value);
    },
    readsStringValue(node: ts.Identifier): boolean {
      ownerAt(node);
      return legacy.readsStringValue(node);
    },
    staticRegExpTestPlan(node: ts.Expression): IrStaticRegExpTestPlan | undefined {
      ownerAt(node);
      const plan = legacy.staticRegExpTestPlan(node);
      return plan ? { ...plan, ...bindingLocation(plan.declaration) } : undefined;
    },
    staticNumericArrayPlan(node: ts.Expression): IrStaticNumericArrayPlan | undefined {
      ownerAt(node);
      const plan = legacy.staticNumericArrayPlan(node);
      return plan ? { ...plan, ...bindingLocation(plan.declaration) } : undefined;
    },
    retainedFunctionMethodPlan(call: ts.CallExpression): IrRetainedFunctionMethodPlan | undefined {
      ownerAt(call);
      const plan = legacy.retainedFunctionMethodPlan(call);
      if (!plan) return undefined;
      const receiverUnitId = identityContext.unitIdByDeclaration.get(plan.receiverTarget);
      const methodUnitId = identityContext.unitIdByDeclaration.get(plan.methodTarget);
      if (
        receiverUnitId === undefined ||
        methodUnitId === undefined ||
        identityContext.declarationByUnitId.get(receiverUnitId) !== plan.receiverTarget ||
        identityContext.declarationByUnitId.get(methodUnitId) !== plan.methodTarget
      ) {
        return planningInvariant(
          "missing-unit-declaration",
          `retained ${plan.receiverName}.${plan.methodName} call has no exact function-expression identity`,
        );
      }
      const receiverLocation = bindingLocation(plan.receiverDeclaration);
      return {
        ...plan,
        receiverUnitId,
        methodUnitId,
        receiverGlobalBindingId: receiverLocation.globalBindingId,
        receiverStorageOwnerUnitId: receiverLocation.storageOwnerUnitId,
        receiverSourceId: receiverLocation.sourceId,
        receiverDeclarationOrdinal: receiverLocation.declarationOrdinal,
      };
    },
    fnctorArrayMethodPlan(call: ts.CallExpression): IrFnctorArrayMethodPlan | undefined {
      ownerAt(call);
      const plan = legacy.fnctorArrayMethodPlan(call);
      if (!plan) return undefined;
      const receiverLocation = bindingLocation(plan.receiverDeclaration);
      return {
        ...plan,
        receiverGlobalBindingId: receiverLocation.globalBindingId,
        receiverStorageOwnerUnitId: receiverLocation.storageOwnerUnitId,
        receiverSourceId: receiverLocation.sourceId,
        receiverDeclarationOrdinal: receiverLocation.declarationOrdinal,
      };
    },
    stableFunctionCallPlan(node: ts.FunctionDeclaration | ts.CallExpression): IrStableFunctionCallPlan | undefined {
      ownerAt(node);
      const plan = legacy.stableFunctionCallPlan(node);
      if (!plan) return undefined;
      for (const site of plan.callSites) ownerAt(site.call);
      const targetUnitId = identityContext.unitIdByDeclaration.get(plan.declaration);
      if (targetUnitId === undefined || identityContext.declarationByUnitId.get(targetUnitId) !== plan.declaration) {
        return planningInvariant(
          "missing-unit-declaration",
          `stable .call target ${plan.targetName} has no exact function-declaration identity`,
        );
      }
      const sourceId = requireIrPlanningSourceId(identityContext, plan.declaration.getSourceFile());
      return { ...plan, targetUnitId, sourceId };
    },
  });
}

/** Explicit structural factory; the three-argument overload above is equivalent. */
export function makeIrIdentityModuleBindingResolver(
  checker: ts.TypeChecker,
  options: IrModuleBindingResolverOptions,
  identityContext: IrPlanningIdentityContext,
): IrModuleBindingResolver {
  return makeIrModuleBindingResolver(checker, options, identityContext);
}

/** Drop the owner sidecar only at a deliberately name-era compatibility boundary. */
export function projectIrModuleBindingIdentityToLegacy(
  identity: IrModuleBindingIdentity,
): IrLegacyModuleBindingIdentity {
  return {
    declaration: identity.declaration,
    mutable: identity.mutable,
    valueKind: identity.valueKind,
  };
}

/** Explicit compatibility adapter for selector/integration consumers not yet owner-aware. */
export function projectIrModuleBindingResolverToLegacy(
  resolver: IrModuleBindingResolver,
): IrLegacyModuleBindingResolver {
  const inspectDirectBinding = (node: ts.Identifier, writeValue?: ts.Expression): IrLegacyModuleBindingInspection => {
    const inspected = resolver.inspectDirectBinding(node, writeValue);
    return inspected.kind === "supported"
      ? { kind: "supported", identity: projectIrModuleBindingIdentityToLegacy(inspected.identity) }
      : inspected;
  };
  const resolve = (node: ts.Identifier, writeValue?: ts.Expression): IrLegacyModuleBindingIdentity | undefined => {
    const identity = resolver(node, writeValue);
    return identity ? projectIrModuleBindingIdentityToLegacy(identity) : undefined;
  };
  return Object.assign(resolve, {
    inspectDirectBinding,
    isDirectModuleBinding: (node: ts.Identifier) => resolver.isDirectModuleBinding(node),
    isAmbientBinding: (node: ts.Identifier) => resolver.isAmbientBinding(node),
    isLibOnlyBinding: (node: ts.Identifier) => resolver.isLibOnlyBinding(node),
    undefinedReadOf: (node: ts.Identifier) => resolver.undefinedReadOf(node),
    localVariableDeclaration: (node: ts.Identifier) => resolver.localVariableDeclaration(node),
    localValueDeclaration: (node: ts.Identifier) => resolver.localValueDeclaration(node),
    externCallArgumentsMatch: (call: ts.CallExpression | ts.NewExpression) => resolver.externCallArgumentsMatch(call),
    externValueIsPassable: (value: ts.Expression) => resolver.externValueIsPassable(value),
    scalarExpressionFamily: (expr: ts.Expression) => resolver.scalarExpressionFamily(expr),
    supportsHostNumberToString: resolver.supportsHostNumberToString,
    bindingValueMatches: (node: ts.Identifier, value: ts.Expression) => resolver.bindingValueMatches(node, value),
    readsStringValue: (node: ts.Identifier) => resolver.readsStringValue(node),
    staticRegExpTestPlan: (node: ts.Expression) => resolver.staticRegExpTestPlan(node),
    staticNumericArrayPlan: (node: ts.Expression) => resolver.staticNumericArrayPlan(node),
    retainedFunctionMethodPlan: (call: ts.CallExpression) => resolver.retainedFunctionMethodPlan(call),
    fnctorArrayMethodPlan: (call: ts.CallExpression) => resolver.fnctorArrayMethodPlan(call),
    stableFunctionCallPlan: (node: ts.FunctionDeclaration | ts.CallExpression) => {
      const plan = resolver.stableFunctionCallPlan(node);
      if (!plan) return undefined;
      return {
        declaration: plan.declaration,
        signature: plan.signature,
        targetName: plan.targetName,
        arity: plan.arity,
        callSites: plan.callSites,
      };
    },
  });
}
