// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure static-analysis predicates over `ts.*` loop AST nodes.
 *
 * Extracted verbatim from `loops.ts` (#3269). None of these take a
 * CodegenContext / FunctionContext or emit any Wasm — they are side-effect-free
 * queries returning booleans / Sets / string[] / small records, used by the
 * loop drivers to pick a lowering strategy. Keeping them here decouples the
 * "should we take the fast path?" reasoning from the emit-heavy drivers.
 *
 * (#4601 route 1) Moved from `src/codegen/statements/loop-analysis.ts` to here,
 * BELOW the IR. Five `src/ir/` modules (`from-ast`, `char-read-loop`,
 * `i32-pure-bitwise`, `fixed-literal-loop-proof`, `analysis/i32-slots`) reuse
 * these proofs, and while the file sat under `src/codegen/` each of those was an
 * inverted `ir -> codegen` import edge in the `check:ir-layering` ratchet — an
 * edge that would block deleting the legacy front-end (#3518 R10). The move was
 * only possible once the file's own two dependencies
 * (`collectReferencedIdentifiers`, `collectPatternBindingNames`) were lifted out
 * of their `CodegenContext`-typed homes into `ir/analysis/ast-scope.ts`; the
 * closure is now a genuine leaf (`ts-api` + `ast-scope`). `statements/loops.ts`
 * and `statements/exceptions.ts` import it back down-stack, which is the
 * intended `emit <- ir <- codegen` direction.
 */
import { forEachChild, ts } from "../../ts-api.js";
import {
  directlyWrittenIdentifier,
  hasDynamicScope,
  identifierWritesOf,
  isBindingSiteName,
  isStoreTarget,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";

/**
 * Shared compound-assignment operator classifier: is `kind` one of the
 * assignment / compound-assignment tokens (`=`, `+=`, … `||=`)? Extracted from
 * the two inline copies inside {@link loopBodyMutatesIndexOrArray} and
 * {@link loopBodyMutatesStringReadInvariants} (#3269 DRY).
 */
function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.PlusEqualsToken ||
    kind === ts.SyntaxKind.MinusEqualsToken ||
    kind === ts.SyntaxKind.AsteriskEqualsToken ||
    kind === ts.SyntaxKind.SlashEqualsToken ||
    kind === ts.SyntaxKind.PercentEqualsToken ||
    kind === ts.SyntaxKind.AsteriskAsteriskEqualsToken ||
    kind === ts.SyntaxKind.LessThanLessThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanGreaterThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken ||
    kind === ts.SyntaxKind.AmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarEqualsToken ||
    kind === ts.SyntaxKind.CaretEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken
  );
}

export function isInside(node: ts.Node, outer: ts.Node): boolean {
  return node.pos >= outer.pos && node.end <= outer.end && node.getSourceFile() === outer.getSourceFile();
}

/** Whether `node` is what an assignment or an update stores into. */
export function isStoredTo(node: ts.Expression): boolean {
  let { parent } = node;
  let target: ts.Node = node;
  while (ts.isExpression(parent) && skipOuterExpressions(parent) === skipOuterExpressions(node)) {
    [target, parent] = [parent, parent.parent];
  }
  if (ts.isBinaryExpression(parent)) return parent.left === target && isAssignmentOperator(parent.operatorToken.kind);
  if (ts.isPostfixUnaryExpression(parent)) return true;
  return (
    ts.isPrefixUnaryExpression(parent) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
  );
}

/** Whether `node` or a node in it declares `first` or `second`, so that a name in it may mean that declaration. */
function declaresEither(node: ts.Node, first: string, second: string): boolean {
  if (ts.isIdentifier(node)) return (node.text === first || node.text === second) && isBindingSiteName(node);
  return forEachChild(node, (child) => declaresEither(child, first, second)) ?? false;
}

/**
 * Whether `arrayName[indexName]`, which the callers match by name, reads the loop's own array at its own index anywhere
 * in `body` (#8639), and neither changes ({@link loopBodyMutatesIndexOrArray}).
 */
export function loopBodyKeepsElementRead(body: ts.Statement, indexName: string, arrayName: string): boolean {
  return !declaresEither(body, indexName, arrayName) && !loopBodyMutatesIndexOrArray(body, indexName, arrayName);
}

/**
 * #1196: Detect mutations of the loop index or array binding inside a for-loop
 * body. Used by the bounds-check elimination pass — we can only elide bounds
 * checks for `arr[i]` if both `i` and `arr` are stable across every iteration.
 *
 * Returns `true` if the body contains anything that could mutate either
 * binding:
 *   - Any store into `i` or `arr` ({@link identifierWritesOf}), and a direct
 *     `eval` or `with`, which may hide one (#3760)
 *   - Method calls on `arr` (`arr.push()`, `arr.length = …`, etc.)
 *   - `arr.length = …` assignment
 *   - Any nested function / arrow / class — closures could capture and mutate
 *     either binding outside our static view (conservative).
 *
 * Notes:
 *   - `arr[k] = v` writes through the array but does not change the binding
 *     itself or `arr.length` (when `k < arr.length`), so element writes are
 *     allowed — they're the whole point of the optimisation.
 */
// #2766 — exported so the IR `lowerForStatement` (src/ir/from-ast.ts) can reuse
// the exact same counted-loop non-mutation proof when porting the
// `safeIndexedArrays` in-bounds proof into the IR.
export function loopBodyMutatesIndexOrArray(body: ts.Node, indexName: string, arrayName: string): boolean {
  let mutates = hasDynamicScope(body);

  function visit(node: ts.Node): void {
    if (mutates) return;

    // Any store into the index / array binding: assignment, update, pattern, for-in/of head, `var`.
    if (identifierWritesOf(node).some(({ target }) => target.text === indexName || target.text === arrayName)) {
      mutates = true;
      return;
    }

    // arr.length = …
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === arrayName &&
      node.name.text === "length" &&
      isStoreTarget(node)
    ) {
      mutates = true;
      return;
    }

    // Any method call on `arr` — conservatively assume it could mutate length
    // (push/pop/shift/unshift/splice/sort/reverse/copyWithin/fill, etc.). Pure
    // reads via element access (`arr[i]`) and `.length` reads are property
    // accesses, not call expressions — so they don't trigger here.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === arrayName
    ) {
      mutates = true;
      return;
    }

    // Any nested function / arrow / class — could capture and mutate either
    // binding via a runtime call we can't statically reason about. Conservative.
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      mutates = true;
      return;
    }

    forEachChild(node, visit);
  }

  visit(body);
  return mutates;
}

/**
 * #2682: the increment must strictly INCREASE `i` so that, combined with a
 * non-negative init and the strict `i < recv.length` condition, `0 <= i < len`
 * holds at every body point. `i++`/`++i` and `i += <positive int literal>`
 * qualify; `i--`/`i -= k`/`i += <non-positive>` do NOT (would break the proof).
 * Narrower than `detectI32LoopVar`'s incrementor check, which also accepts the
 * decreasing forms.
 */
// #2766 — exported so the IR `lowerForStatement` reuses the same strictly-
// increasing-step check when discharging the counted-loop in-bounds proof.
export function isIncreasingStep(incr: ts.Expression | undefined, name: string): boolean {
  if (!incr) return false;
  if (ts.isPostfixUnaryExpression(incr) || ts.isPrefixUnaryExpression(incr)) {
    return ts.isIdentifier(incr.operand) && incr.operand.text === name && incr.operator === ts.SyntaxKind.PlusPlusToken;
  }
  if (ts.isBinaryExpression(incr)) {
    if (!ts.isIdentifier(incr.left) || incr.left.text !== name) return false;
    if (incr.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken) return false;
    if (!ts.isNumericLiteral(incr.right)) return false;
    const step = Number(incr.right.text.replace(/_/g, ""));
    return Number.isInteger(step) && step > 0;
  }
  return false;
}

/**
 * #2682: string-specific variant of {@link loopBodyMutatesIndexOrArray} for the
 * canonical read-loop hoist. Returns true if the body could invalidate the
 * loop-invariance of `recvName` or the in-bounds invariant of `indexName`.
 *
 * Strings are IMMUTABLE, so — unlike the #1196 array helper — method calls on
 * the receiver (notably `recv.charCodeAt(i)`, the whole point) are SAFE and must
 * NOT disqualify. Only these break the invariants:
 *   - assignment / compound-assignment / `++`/`--` to `recvName` or `indexName`;
 *   - a body-local declaration that SHADOWS `recvName` or `indexName` — the
 *     downstream `recv.charCodeAt(i)` match keys on identifier TEXT, so a shadow
 *     (`for (…) { let recv = other; … recv.charCodeAt(i) … }`) would wrongly read
 *     the hoisted OUTER descriptor. Reject any such shadow (sound, conservative);
 *   - any nested function / arrow / class (could capture and reassign either
 *     binding via a call we can't statically see — conservative, matches #1196).
 */
export function loopBodyMutatesStringReadInvariants(body: ts.Statement, indexName: string, recvName: string): boolean {
  // Body-local declaration shadowing recv/i — see the doc comment.
  let mutates = declaresEither(body, indexName, recvName);
  function visit(node: ts.Node): void {
    if (mutates) return;
    const written = directlyWrittenIdentifier(node)?.text;
    if (written !== undefined && (written === indexName || written === recvName)) {
      mutates = true;
      return;
    }
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      mutates = true;
      return;
    }
    forEachChild(node, visit);
  }
  visit(body);
  return mutates;
}

/**
 * #2682: true iff the body contains at least one `recvName.charCodeAt(indexName)`
 * read (exact receiver + induction identifier). Gating the hoist on this keeps
 * codegen byte-identical for string loops that never read a char by the
 * induction var, and avoids emitting a dead `__str_flatten` + descriptor hoist.
 */
export function bodyHasMatchingCharRead(body: ts.Statement, recvName: string, indexName: string): boolean {
  let found = false;
  function visit(node: ts.Node): void {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "charCodeAt" &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === recvName &&
      node.arguments.length === 1 &&
      ts.isIdentifier(node.arguments[0]!) &&
      (node.arguments[0] as ts.Identifier).text === indexName
    ) {
      found = true;
      return;
    }
    forEachChild(node, visit);
  }
  visit(body);
  return found;
}
