// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Binding-identity analysis for primitive-initialized module bindings whose
 * compatibility slot must widen after a heterogeneous assignment.
 *
 * This lives beside the IR module-binding resolver because both sides of the
 * compile-once boundary must consume the same verdict:
 *
 * - direct codegen allocates the legacy `__mod_*` slot as `externref`;
 * - IR selection must not claim that slot as an `f64`/`i32` binding while its
 *   dynamic read/write coercions remain outside the admitted module surface.
 *
 * The analysis is registry-free and queries only the TypeOracle. That keeps it
 * usable by both checker and in-house oracle lanes without importing codegen
 * into IR.
 *
 * (#8391) The function-level locals (`dynamic/source-dynamic-locals.ts`) ask
 * the one-store question here too: {@link storeRetypes}.
 */
import {
  identifierWriteFact,
  identifierWriteTag,
  checkerOracleOf,
  jsTagsOfFact,
  type JsTag,
  type TypeOracle,
} from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { identifierWritesOf, skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";

type HeterogeneousBindingOracle = Pick<
  TypeOracle,
  "staticJsTypeOf" | "typeFactOf" | "propertyFactOf" | "variableDeclarationOf"
>;
type HeterogeneousBindingQuerySource = ts.TypeChecker | HeterogeneousBindingOracle;

const analysisCache = new WeakMap<object, WeakMap<ts.SourceFile, ReadonlySet<string>>>();

function queryOracle(source: HeterogeneousBindingQuerySource): HeterogeneousBindingOracle {
  if ("staticJsTypeOf" in source && "propertyFactOf" in source && "variableDeclarationOf" in source) return source;
  return checkerOracleOf(source);
}

/** Primitive initializers whose specialized Wasm slots cannot hold another JS tag. */
export const HETEROGENEOUS_PRIMITIVE_SLOT_TAGS: ReadonlySet<JsTag> = new Set<JsTag>([
  "number",
  "string",
  "boolean",
  "bigint",
]);

/** True when `node` is hoisted to module scope, outside every function/class owner. */
function isModuleScoped(node: ts.Node): boolean {
  for (let parent = node.parent; parent !== undefined && !ts.isSourceFile(parent); parent = parent.parent) {
    if (
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isArrowFunction(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isConstructorDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isModuleDeclaration(parent)
    ) {
      return false;
    }
  }
  return true;
}

/** Whether `write` can outgrow the specialized slot selected for `declTag`. */
function assignmentWidens(
  oracle: HeterogeneousBindingOracle,
  declaration: ts.VariableDeclaration,
  declTag: JsTag,
  write: IdentifierWrite,
): boolean {
  const annotated = declaration.type !== undefined;
  if (!annotated && write.kind === "value" && write.expr.kind === ts.SyntaxKind.ThisKeyword) return true;
  // (#4495) Shared with the function-local analysis: what the write stores.
  const assignedTag = identifierWriteTag(oracle, write, declTag, annotated);
  // `mixed` is unconstrainable, not evidence that the value keeps declTag.
  return assignedTag === "mixed" || assignedTag !== declTag;
}

/**
 * (#8391) The first value, an initializer or (#9382) its type, is of one JavaScript type, or (#9764) an object or a
 * function, and `write` stores a value known to be of another, on some path at least. Unlike in {@link assignmentWidens}
 * a value of unknown type is no evidence, as it may well be a number (`b + 5` of a boolean `b`): the locals ask
 * separately whether a store is the dynamic value. (#9382) Of a logical expression without a type each side is asked.
 */
export function storeRetypes(
  source: HeterogeneousBindingQuerySource,
  first: ts.Expression | JsTag,
  write: IdentifierWrite,
): boolean {
  const oracle = queryOracle(source);
  const initialTags =
    typeof first === "string" ? new Set([first]) : (literalTags(first) ?? jsTagsOfFact(oracle.typeFactOf(first)));
  const [initialTag] = initialTags;
  if (initialTag === undefined || (initialTags.size > 1 && [...initialTags].some(isPrimitiveTag))) return false;
  // (#9408) The checker gives a sum of a Boolean no type, but no sum is a Boolean.
  if (initialTag === "boolean" && write.kind === "value" && isSum(write.expr)) return true;
  const stored = identifierWriteFact(oracle, write);
  // `null` has no object's slot, although it shares the tag.
  if (stored?.kind === "null") return true;
  const storedTags =
    stored === undefined
      ? [identifierWriteTag(oracle, write, initialTag, false)]
      : [...((write.kind === "value" && literalTags(write.expr)) || jsTagsOfFact(stored))];
  if (storedTags.length === 0 && write.kind === "value") {
    const sides = logicalSides(write.expr);
    return sides.some((expr) => storeRetypes(oracle, first, { ...write, expr }));
  }
  return storedTags.some((tag) => tag !== "mixed" && !initialTags.has(tag));
}

const isPrimitiveTag = (tag: JsTag): boolean => tag !== "object" && tag !== "function";

/** The tag of a literal whose type may only say "some object" (`object`), which does not tell a function from others. */
function literalTags(expression: ts.Expression): ReadonlySet<JsTag> | undefined {
  const node = skipOuterExpressions(expression);
  if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return new Set(["function"]);
  return ts.isRegularExpressionLiteral(node) ? new Set(["object"]) : undefined;
}

/** `a + b` or `a += b`. */
function isSum(expression: ts.Expression): boolean {
  const node = skipOuterExpressions(expression);
  return (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.PlusToken || node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
  );
}

/** The operands of `a && b`, `a || b` and `a ?? b`, whose value is one of them. */
function logicalSides(expression: ts.Expression): readonly ts.Expression[] {
  const node = skipOuterExpressions(expression);
  return ts.isBinaryExpression(node) && LOGICAL_OPERATORS.has(node.operatorToken.kind) ? [node.left, node.right] : [];
}

const LOGICAL_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/** True when `expression` is a literal `void <expr>`, ignoring parentheses. */
function isSyntacticVoidPlaceholder(expression: ts.Expression): boolean {
  let current = expression;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return ts.isVoidExpression(current);
}

/** True when `node` sits in the dynamically-resolved body of a `with`. */
function isInsideWithBody(node: ts.Node): boolean {
  let previous: ts.Node | undefined;
  for (let current: ts.Node | undefined = node; current; previous = current, current = current.parent) {
    if (previous !== undefined && ts.isWithStatement(current) && current.statement === previous) return true;
  }
  return false;
}

/** Module-scoped `var`/`let` declarations keyed by their source binding name. */
function collectModuleScopedVarsByName(sourceFile: ts.SourceFile): Map<string, ts.VariableDeclaration> {
  const byName = new Map<string, ts.VariableDeclaration>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isModuleScoped(node)) {
      if (!byName.has(node.name.text)) byName.set(node.name.text, node);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  return byName;
}

/**
 * Names of module bindings whose primitive initializer cannot constrain every
 * later plain assignment.
 *
 * The walk crosses nested functions because they may write module bindings.
 * Ordinary targets resolve by declaration identity. Only inside a `with` body,
 * where the checker intentionally cannot resolve a bare identifier, is a
 * source-local name fallback admissible.
 */
export function collectHeterogeneouslyAssignedModuleVarNames(
  source: HeterogeneousBindingQuerySource,
  sourceFile: ts.SourceFile,
): ReadonlySet<string> {
  const oracle = queryOracle(source);
  let bySource = analysisCache.get(oracle);
  if (!bySource) {
    bySource = new WeakMap();
    analysisCache.set(oracle, bySource);
  }
  const cached = bySource.get(sourceFile);
  if (cached) return cached;

  const widened = new Set<string>();
  const propagationEdges = new Map<string, string[]>();
  const moduleVarsByName = sourceFile.text.includes("with")
    ? collectModuleScopedVarsByName(sourceFile)
    : new Map<string, ts.VariableDeclaration>();
  const declTagCache = new WeakMap<ts.VariableDeclaration, JsTag | "none">();

  const initializerTagOf = (declaration: ts.VariableDeclaration): JsTag | "none" => {
    const cachedTag = declTagCache.get(declaration);
    if (cachedTag !== undefined) return cachedTag;
    let tag: JsTag | "none" = "none";
    if (declaration.initializer && ts.isIdentifier(declaration.name) && isModuleScoped(declaration)) {
      // An explicit annotation constrains only the writes TypeScript checked
      // against it (see `identifierWriteTag`); an `any` / `unknown` value still
      // widens, as in the function-local analysis.
      const candidate = oracle.staticJsTypeOf(declaration.initializer);
      if (candidate !== "mixed" && HETEROGENEOUS_PRIMITIVE_SLOT_TAGS.has(candidate)) tag = candidate;
      // A SYNTACTIC `void 0` is the downlevelled shape of an unassigned `let`
      // (`var x = void 0;`), and it lands on the same specialized numeric slot
      // an unadorned `var x;` would have escaped. It is admitted here so a
      // later heterogeneous assignment widens it, while "the initializer's
      // type happens to be undefined" (optional reads, delete sentinels) keeps
      // its slot — those are real values, not a placeholder for one.
      else if (candidate === "undefined" && isSyntacticVoidPlaceholder(declaration.initializer)) tag = candidate;
    }
    declTagCache.set(declaration, tag);
    return tag;
  };

  const unwrapIdentifier = (expression: ts.Expression): ts.Identifier | undefined => {
    let current = expression;
    while (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
    }
    return ts.isIdentifier(current) ? current : undefined;
  };

  // (#4495) Every identifier store counts — plain and logical assignment (the
  // logical forms store conditionally, but "conditionally an object" is the
  // same representation question as "always an object" for a Wasm slot),
  // compound assignment, destructuring, for-in/for-of heads and `var`
  // re-declarations. `++`/`--` are left to update-retyped-bindings.ts
  // (#4208 S2), whose IR-owned module init this analysis would otherwise demote.
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node, { updates: false })) recordWrite(write);
    ts.forEachChild(node, visit);
  };
  const recordWrite = (write: IdentifierWrite): void => {
    const target = write.target;
    if (widened.has(target.text)) return;
    const declaration = oracle.variableDeclarationOf(target);
    // A declarator's own initializer is its slot's tag, not a later write.
    if (declaration?.name === target) return;
    if (declaration !== undefined && declaration.getSourceFile() === sourceFile) {
      const declTag = initializerTagOf(declaration);
      if (declTag !== "none") {
        if (assignmentWidens(oracle, declaration, declTag, write)) widened.add(target.text);
        // A checked write into an annotated binding stores its declared type.
        const rhs = write.kind === "value" && declaration.type === undefined ? unwrapIdentifier(write.expr) : undefined;
        if (rhs !== undefined) {
          const rhsDeclaration = oracle.variableDeclarationOf(rhs);
          if (
            rhsDeclaration !== undefined &&
            ts.isIdentifier(rhsDeclaration.name) &&
            rhsDeclaration.getSourceFile() === sourceFile &&
            isModuleScoped(rhsDeclaration)
          ) {
            const targets = propagationEdges.get(rhsDeclaration.name.text) ?? [];
            targets.push(target.text);
            propagationEdges.set(rhsDeclaration.name.text, targets);
          }
        }
      }
    } else if (declaration === undefined && moduleVarsByName.size > 0 && isInsideWithBody(target)) {
      // `with` can dynamically resolve the target to the object environment,
      // so only an unresolved identifier may use this deliberately name-keyed
      // fallback. A normally resolved local or cross-file binding of the same
      // name cannot widen it.
      const named = moduleVarsByName.get(target.text);
      if (named !== undefined && initializerTagOf(named) !== "none") widened.add(target.text);
    }
  };
  visit(sourceFile);

  // A specialized binding can also receive values through another mutable
  // binding. Resolve that small dependency graph to keep dynamic assignments
  // in the same externref carrier (`var a = false; var b = a; a = null;
  // b = a`). The direct pass above seeds the graph; propagation is bounded by
  // the number of module bindings and does not inspect unrelated locals.
  const pending = [...widened];
  for (let index = 0; index < pending.length; index++) {
    const sourceName = pending[index]!;
    for (const target of propagationEdges.get(sourceName) ?? []) {
      if (widened.has(target)) continue;
      widened.add(target);
      pending.push(target);
    }
  }
  bySource.set(sourceFile, widened);
  return widened;
}

/** Whether one exact declaration owns a legacy slot widened by the analysis. */
export function heterogeneousAssignmentRetypesModuleBinding(
  source: HeterogeneousBindingQuerySource,
  declaration: ts.VariableDeclaration | ts.BindingElement,
): boolean {
  return (
    ts.isIdentifier(declaration.name) &&
    collectHeterogeneouslyAssignedModuleVarNames(source, declaration.getSourceFile()).has(declaration.name.text)
  );
}
