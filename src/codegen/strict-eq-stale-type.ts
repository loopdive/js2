// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Runtime-carrier guards for expressions whose checker type is stale after
 * a heterogeneous binding or indexed/union-alias property write. Arithmetic,
 * storage and output consumers must preserve it until the actual JS operation.
 */
import { ts } from "../ts-api.js";
import { moduleGlobalIsDynamicButStaticallyPrimitive } from "./declarations/heterogeneous-scalar-var-widening.js";
import { bindingHasCrossDomainAssignment } from "./analysis/mixed-assignment-carrier.js";
import { bindingEscapesAsValue } from "./analysis/binding-value-escape.js";
import { outermostParenthesized, stripParens } from "../shared/binding-writes.js";
import { paramReadTypeIsGuess } from "./js-default-param-type-guess.js";
import { jsTagOfFact } from "../checker/oracle.js";
import type { CodegenContext, FunctionContext } from "./context/types.js";
import type { ValType } from "../ir/types.js";

const indexedStaleProperties = new WeakMap<CodegenContext, Set<ts.Declaration>>();

export function markIndexedPropertyStale(ctx: CodegenContext, property: ts.Declaration): void {
  let stale = indexedStaleProperties.get(ctx);
  if (stale === undefined) {
    stale = new Set<ts.Declaration>();
    indexedStaleProperties.set(ctx, stale);
  }
  stale.add(property);
}

/** Whether the checker type excludes values the shared carrier analysis admits. */
export function expressionHasWidenedStaticType(ctx: CodegenContext, expr: ts.Expression, seen?: Set<ts.Node>): boolean {
  seen ??= new Set<ts.Node>();
  if (seen.has(expr)) return false;
  seen.add(expr);
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr)) {
    expr = expr.expression;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return (
      expressionHasWidenedStaticType(ctx, expr.left, seen) || expressionHasWidenedStaticType(ctx, expr.right, seen)
    );
  }

  if (ts.isIdentifier(expr)) {
    const declaration = ctx.oracle.variableDeclarationOf(expr);
    if (declaration) {
      if (bindingHasCrossDomainAssignment(ctx, declaration)) return true;
      if (!declaration.type && declaration.initializer) {
        return expressionHasWidenedStaticType(ctx, declaration.initializer, seen);
      }
    }
  }
  const returning = resultOwner(ctx, expr);
  if (returning !== undefined && resultIsWidened(ctx, returning, seen)) return true;
  if (!indexedStaleProperties.get(ctx)?.size) return false;

  let key: string | undefined;
  let receiver: ts.Expression | undefined;
  let propertyNode: ts.Node | undefined;
  if (ts.isPropertyAccessExpression(expr)) {
    key = expr.name.text;
    receiver = expr.expression;
    propertyNode = expr.name;
  } else if (ts.isElementAccessExpression(expr)) {
    propertyNode = expr.argumentExpression;
    let keyExpr: ts.Expression = expr.argumentExpression;
    while (
      ts.isParenthesizedExpression(keyExpr) ||
      ts.isAsExpression(keyExpr) ||
      ts.isSatisfiesExpression(keyExpr) ||
      ts.isTypeAssertionExpression(keyExpr) ||
      ts.isNonNullExpression(keyExpr)
    ) {
      keyExpr = keyExpr.expression;
    }
    if (ts.isStringLiteralLike(keyExpr)) {
      key = keyExpr.text;
    } else if (ts.isNumericLiteral(keyExpr)) {
      const numericKey = Number(keyExpr.text);
      if (Number.isFinite(numericKey)) key = String(numericKey);
    }
    receiver = expr.expression;
  }
  if (receiver === undefined || key === undefined) return false;
  const property =
    (propertyNode ? ctx.oracle.declarationsOf(propertyNode)[0] : undefined) ?? ctx.oracle.declarationsOf(expr)[0];
  const stale = property !== undefined && indexedStaleProperties.get(ctx)?.has(property) === true;
  if (!stale) return false;
  const propertyKey = key;
  const propertyReceiver = receiver;
  return (
    ctx.oracle.typeFactOf(propertyReceiver).kind === "object" &&
    ctx.oracle.propertyFactOf(propertyReceiver, propertyKey).kind !== "unresolvable"
  );
}

/** (#8524) The function whose result `expr` is: of a direct or method call. */
function resultOwner(ctx: CodegenContext, expr: ts.Expression): ts.FunctionLikeDeclaration | undefined {
  if (!ts.isCallExpression(expr)) return undefined;
  const callee = stripParens(expr.expression);
  if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) return callee;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  if (!ts.isIdentifier(name)) return undefined;
  const declaration = ctx.oracle.valueDeclarationOf(name);
  if (declaration === undefined) return undefined;
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) return declaration;
  const value =
    ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration) ? declaration.initializer : undefined;
  const fn = value && stripParens(value);
  return fn && (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) ? fn : undefined;
}

/**
 * (#8524) Whether every call of `fn` is made through its own name, so that it expects the slot `fn` has. A closure that
 * is a value (`a.map(f)`, `f = c ? g : h`) is called with the slot of the checker's signature. A method may be one too:
 * extracted, bound or passed, it answers what it does without the widening. A getter has too many readers. So has a
 * method that a string conversion calls (`toString`, `[Symbol.toPrimitive]`): it casts a dynamic result to a string.
 */
function isOnlyCalledByName(ctx: CodegenContext, fn: ts.FunctionLikeDeclaration): boolean {
  if (ts.isMethodDeclaration(fn)) return !ts.isComputedPropertyName(fn.name) && fn.name.text !== "toString";
  if (ts.isFunctionDeclaration(fn)) return !bindingEscapesAsValue(ctx, fn);
  if (ts.isFunctionExpression(fn) && fn.name && bindingEscapesAsValue(ctx, fn)) return false;
  if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn)) return false;
  const value = outermostParenthesized(fn);
  const { parent } = value;
  if (ts.isCallExpression(parent)) return parent.expression === value;
  if (!ts.isVariableDeclaration(parent)) return false;
  const isExported = (ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Export) !== 0;
  return !isExported && !bindingEscapesAsValue(ctx, parent);
}

/**
 * (#8524) Whether `fn` has a dynamic result slot, because it may return another type than the primitive that the
 * checker infers. An object result keeps its slot: the verdict also covers an object that only grows properties. So
 * does every result on WASI, whose printer writes `[object]` for a dynamic value.
 */
export function primitiveResultIsRetyped(
  ctx: CodegenContext,
  fn: ts.FunctionLikeDeclaration,
  seen?: Set<ts.Node>,
): boolean {
  if (ctx.wasi || !functionReturnsWidenedValue(ctx, fn, seen) || !isOnlyCalledByName(ctx, fn)) return false;
  const returns = ctx.oracle.signatureOf(fn)?.returns;
  const tag = returns && jsTagOfFact(returns);
  return tag !== undefined && tag !== "object" && tag !== "function";
}

/**
 * (#8524) Whether a call of `fn` may answer another type than the checker's. For a declaration that is so whatever its
 * slot: a top-level one is always widened, and a nested one that keeps its slot answers a value the reader can take.
 */
export function resultIsWidened(ctx: CodegenContext, fn: ts.FunctionLikeDeclaration, seen?: Set<ts.Node>): boolean {
  return ts.isFunctionDeclaration(fn)
    ? functionReturnsWidenedValue(ctx, fn, seen)
    : primitiveResultIsRetyped(ctx, fn, seen);
}

/** (#8524) The result slot of `fn`: `inferred`, unless the function returns a value that slot cannot hold. */
export function resultSlotOf(ctx: CodegenContext, fn: ts.FunctionLikeDeclaration, inferred: ValType): ValType {
  return primitiveResultIsRetyped(ctx, fn) ? { kind: "externref" } : inferred;
}

/** (#8524) `resultSlotOf` for a call through a closure value, of which only the signature is known. */
export function closureResultSlot(ctx: CodegenContext, signature: ts.Signature, inferred: ValType): ValType {
  const fn = signature.declaration;
  return fn && (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) ? resultSlotOf(ctx, fn, inferred) : inferred;
}

/** An inferred return must retain every value admitted by its source carrier. */
export function functionReturnsWidenedValue(
  ctx: CodegenContext,
  fn: ts.FunctionLikeDeclaration,
  seen = new Set<ts.Node>(),
): boolean {
  if (!fn.body || fn.type || seen.has(fn)) return false;
  seen.add(fn);
  if (!ts.isBlock(fn.body)) return expressionHasWidenedStaticType(ctx, fn.body, seen);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) {
      found = expressionHasWidenedStaticType(ctx, node.expression, seen);
    }
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return found;
}

// (#6651 VR1) Fourth stale carrier, same kind as the three below: an
// evolving-`any` binding (`var x;` — no annotation, no initializer) whose only
// assignments live inside a NESTED function. TypeScript's control-flow analysis
// does not cross a function boundary, so at a reference in the declaring
// function it reports the evolving type's start state, `undefined`. That is not
// a sound upper bound on the runtime value — it is a statement that CFA saw no
// assignment REACHING this point, which the nested assignment falsifies.
//
// Measured shape (test262
// `built-ins/TypedArray/prototype/slice/speciesctor-get-species-custom-ctor-invocation.js`):
// `var ctorThis;` is assigned `this` inside the @@species constructor, so the
// checker answers `undefined` (`ts.TypeFlags.Undefined`) at
// `ctorThis instanceof S` while the runtime value is a live object whose
// `[[Prototype]]` is `S.prototype`. Every consumer that reads the RUNTIME value
// answers correctly there (`===`, `typeof`, `Object.getPrototypeOf`, and a
// ternary over the same read, whose join goes through `coerceType`); only the
// consumers that fold on the STATIC type are wrong.
//
// Deliberately pinned to a narrowing of exactly `undefined` / `null`: that is
// the evolving type's start state, i.e. the one narrowing the cross-function
// assignment directly contradicts. A binding CFA narrowed to some other type
// (`var x; x = 1; … x`) had an in-flow assignment it did see, which is a
// different question and is left alone.
const crossFunctionAssignedAutoBindings = new WeakMap<ts.Declaration, boolean>();

function functionLikeContainer(node: ts.Node): ts.Node | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isFunctionLike(current) && !ts.isSourceFile(current)) current = current.parent;
  return current;
}

/**
 * True when `expr` reads an evolving-`any` binding that is assigned from inside
 * a function nested in the binding's own scope — so the checker's `undefined`
 * narrowing at this reference is stale, not a fact.
 */
export function autoBindingNarrowedAcrossFunctionBoundary(
  ctx: CodegenContext,
  expr: ts.Expression,
  narrowed: ts.Type,
): boolean {
  if ((narrowed.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0) return false;
  if (!ts.isIdentifier(expr)) return false;
  const declaration = ctx.oracle.valueDeclarationOf(expr);
  if (!declaration || !ts.isVariableDeclaration(declaration)) return false;
  if (declaration.type || declaration.initializer || !ts.isIdentifier(declaration.name)) return false;
  const cached = crossFunctionAssignedAutoBindings.get(declaration);
  if (cached !== undefined) return cached;
  const owner = functionLikeContainer(declaration);
  let found = false;
  if (owner) {
    const name = declaration.name.text;
    const visit = (node: ts.Node, depth: number): void => {
      if (found) return;
      if (
        depth > 0 &&
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        node.left.text === name &&
        ctx.oracle.valueDeclarationOf(node.left) === declaration
      ) {
        found = true;
        return;
      }
      const nextDepth = ts.isFunctionLike(node) ? depth + 1 : depth;
      ts.forEachChild(node, (child) => visit(child, nextDepth));
    };
    ts.forEachChild(owner, (child) => visit(child, 0));
  }
  crossFunctionAssignedAutoBindings.set(declaration, found);
  return found;
}

/** Equality also observes pre-existing dynamic module/for-in carriers. */
export function equalityOperandHasStaleStaticType(
  ctx: CodegenContext,
  fctx: FunctionContext,
  expr: ts.Expression,
): boolean {
  return (
    (ts.isIdentifier(expr) &&
      (fctx.forInIdentifierVars?.has(expr.text) === true || moduleGlobalIsDynamicButStaticallyPrimitive(ctx, expr))) ||
    // (#6651 C3) Third stale carrier, same kind as the two above: a JS
    // defaulted parameter's checker type is read off its own initializer, so
    // the §7.2.16 step-1 fold in `binary-ops-typed-dispatch` decided
    // `Type(number) !== Type(boolean)` and answered a constant `false` for
    // `a === false` without ever reading the boxed boolean that arrived.
    // (#7448) An omitted JSDoc-typed argument: `x === undefined` folded `false`.
    paramReadTypeIsGuess(ctx, expr) ||
    expressionHasWidenedStaticType(ctx, expr)
  );
}
