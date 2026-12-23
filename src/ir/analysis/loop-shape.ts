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
import { collectPatternBindingNames, collectReferencedIdentifiers } from "./ast-scope.js";
import {
  hasDynamicScope,
  identifierWritesOf,
  isBindingSiteName,
  isLexicalBindingWrite,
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

export function isInside(node: ts.Node, stmt: ts.ForStatement): boolean {
  return node.pos >= stmt.pos && node.end <= stmt.end && node.getSourceFile() === stmt.getSourceFile();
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
export function loopBodyMutatesIndexOrArray(body: ts.Statement, indexName: string, arrayName: string): boolean {
  let mutates = hasDynamicScope(body);

  function visit(node: ts.Node): void {
    if (mutates) return;

    // Any store into the index / array binding: assignment, update, destructuring target, for-in/of head, `var`.
    if (identifierWritesOf(node).some(({ target }) => target.text === indexName || target.text === arrayName)) {
      mutates = true;
      return;
    }

    // arr.length = …
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const lhs = node.left;
      if (
        ts.isPropertyAccessExpression(lhs) &&
        ts.isIdentifier(lhs.expression) &&
        lhs.expression.text === arrayName &&
        lhs.name.text === "length"
      ) {
        mutates = true;
        return;
      }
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
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const lhs = node.left;
      if (ts.isIdentifier(lhs) && (lhs.text === indexName || lhs.text === recvName)) {
        mutates = true;
        return;
      }
    }
    if (
      (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(node.operand) &&
      (node.operand.text === indexName || node.operand.text === recvName)
    ) {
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

/**
 * #1453: Per-iteration fresh binding detection for `for (let X = …; …; …)`.
 *
 * Per ECMA-262 §14.7.4.4 (CreatePerIterationEnvironment), each iteration of
 * a `for` with let/const head bindings runs against a freshly-allocated
 * binding initialised from the previous iteration's value. Closures captured
 * inside the body therefore see distinct bindings.
 *
 * Detect which head-binding names are referenced from a nested closure (arrow,
 * function expression/declaration, method, class) anywhere in the loop's
 * condition, incrementor, or body. Names with no closure capture keep the
 * single-local fast path; captured names get boxed as ref-cells and the
 * codegen allocates a fresh cell at the iteration boundary.
 *
 * `collectReferencedIdentifiers` is scope-aware (tracks shadowing across
 * nested function boundaries), so a reference to `i` inside a nested
 * function that re-binds `i` is correctly ignored.
 */
export function findHeadBindingsCapturedByClosures(stmt: ts.ForStatement, headNames: ReadonlySet<string>): Set<string> {
  const captured = new Set<string>();
  if (headNames.size === 0) return captured;
  function visit(node: ts.Node | undefined): void {
    if (!node) return;
    if (
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      // Scope-aware reference collection over the entire nested subtree.
      const refs = new Set<string>();
      collectReferencedIdentifiers(node, refs);
      for (const n of headNames) {
        if (refs.has(n)) captured.add(n);
      }
      return; // collectReferencedIdentifiers already walked deeper closures.
    }
    forEachChild(node, visit);
  }
  // Walk the initializer, condition, incrementor, and body. A closure in a
  // later declarator of the head is created before the first iteration and
  // must keep the initial per-iteration environment (for example
  // `for (let i = 0, f = () => i; i < 5; ++i)`).
  visit(stmt.initializer);
  visit(stmt.condition);
  visit(stmt.incrementor);
  visit(stmt.statement);
  return captured;
}

/**
 * #1589: Find every identifier name that appears inside a nested closure
 * anywhere in a loop's per-iteration parts (for: condition/incrementor/body;
 * while/do-while: condition/body; for-in/for-of: head/subject/body). Used to
 * pre-emptively box outer-scope (`var`-declared, parameter or
 * enclosing-function) variables before compiling the loop condition.
 *
 * Without this pre-pass, the closure-construction codegen promotes the
 * variable to a ref-cell mid-loop. The loop condition (compiled first) reads
 * the original unboxed slot, while the incrementor (compiled after the body)
 * writes through the ref cell — so the condition's view never updates and the
 * loop spins forever. (#6960) The construction site also re-wraps the raw slot
 * into a FRESH cell every time it runs, dropping the previous iteration's write.
 */
export function findAllNamesCapturedByClosuresInLoop(stmt: ts.IterationStatement): Set<string> {
  const captured = new Set<string>();
  const visit = (node: ts.Node | undefined): void => collectNamesCapturedByClosures(node, captured);
  if (ts.isForStatement(stmt)) {
    visit(stmt.condition);
    visit(stmt.incrementor);
  } else if (ts.isForInStatement(stmt) || ts.isForOfStatement(stmt)) {
    visit(stmt.initializer);
    visit(stmt.expression);
  } else if (ts.isWhileStatement(stmt) || ts.isDoStatement(stmt)) {
    visit(stmt.expression);
  }
  visit(stmt.statement);
  return captured;
}

/**
 * Add to `out` every identifier name referenced from a nested closure (arrow,
 * function expression/declaration, method, accessor, class) inside `node`.
 * Scope-aware per closure (`collectReferencedIdentifiers`). Shared by the loop
 * pre-box (#1589) and the try/finally pre-box (#6993).
 */
export function collectNamesCapturedByClosures(node: ts.Node | undefined, out: Set<string>): void {
  if (!node) return;
  if (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isClassExpression(node)
  ) {
    collectReferencedIdentifiers(node, out);
    return;
  }
  forEachChild(node, (child) => collectNamesCapturedByClosures(child, out));
}

/** Push every identifier name inside an assignment target (destructuring included). */
function collectAssignmentTargetNames(target: ts.Node, out: Set<string>): void {
  if (ts.isIdentifier(target)) {
    out.add(target.text);
    return;
  }
  if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) return;
  forEachChild(target, (child) => collectAssignmentTargetNames(child, out));
}

/** (#6960) Names a for-in/for-of head binds or assigns; empty for other loops. */
export function findForInOfHeadNames(stmt: ts.IterationStatement): Set<string> {
  const names = new Set<string>();
  if (!ts.isForInStatement(stmt) && !ts.isForOfStatement(stmt)) return names;
  if (ts.isVariableDeclarationList(stmt.initializer)) {
    for (const decl of stmt.initializer.declarations) {
      for (const n of collectPatternBindingNames(decl.name)) names.add(n);
    }
  } else {
    collectAssignmentTargetNames(stmt.initializer, names);
  }
  return names;
}

/**
 * (#6960) Names a loop may WRITE on some iteration: assignment / update
 * targets, `var` re-declarations and for-in/for-of head bindings anywhere in
 * the loop — including inside nested closures (a write from a closure built in
 * the loop is still a write the loop condition must observe). Scope-unaware on
 * purpose: over-approximating only boxes a binding that did not strictly need
 * it. The pre-box admits a parameter, or any binding of a non-`for` loop, only
 * when it is in this set, so read-only captures keep their unboxed slot.
 * (#6993) Node-generic: the try/finally pre-box scans a whole `TryStatement`.
 */
export function findNamesWrittenInLoop(stmt: ts.Node): Set<string> {
  const written = new Set<string>();
  function visit(node: ts.Node): void {
    // (#6992) The shared write contract: assignment / update / destructuring
    // targets and for-in/for-of heads.
    if (ts.isIdentifier(node) && isLexicalBindingWrite(node)) {
      written.add(node.text);
    } else if (ts.isVariableDeclaration(node)) {
      for (const n of collectPatternBindingNames(node.name)) written.add(n);
    }
    forEachChild(node, visit);
  }
  visit(stmt);
  return written;
}

/**
 * Collect names that are lexically declared (`let`/`const`/`using`, class,
 * or function) at the top level of the loop body — i.e. block-scoped bindings
 * that belong to each iteration's environment rather than to an outer scope.
 *
 * The #1589 pre-box pass is only meant for `var`-declared or enclosing-function
 * variables. A body-local `let`/`const` captured by a closure already gets a
 * fresh per-iteration cell via the body declaration + closure-construction
 * path; pre-boxing it at the loop head is semantically wrong (the binding does
 * not exist yet) and conflates the hoisted value slot with the ref cell,
 * emitting `ref.is_null` over an f64 local (invalid wasm). We exclude these.
 *
 * We do NOT descend into nested closures or nested blocks/loops: only bindings
 * whose scope is the loop body's own lexical environment matter here.
 */
export function findBodyLocalLexicalNames(stmt: ts.IterationStatement): Set<string> {
  const names = new Set<string>();
  const body = stmt.statement;
  const statements = ts.isBlock(body) ? body.statements : [body];
  for (const s of statements) {
    if (ts.isVariableStatement(s)) {
      const isLexical =
        (s.declarationList.flags &
          (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using | ts.NodeFlags.AwaitUsing)) !==
        0;
      if (!isLexical) continue;
      for (const decl of s.declarationList.declarations) {
        for (const n of collectPatternBindingNames(decl.name)) names.add(n);
      }
    } else if (ts.isFunctionDeclaration(s) && s.name) {
      names.add(s.name.text);
    } else if (ts.isClassDeclaration(s) && s.name) {
      names.add(s.name.text);
    }
  }
  return names;
}

export function forOfDstrNeedsInboundsUndef(stmt: ts.ForOfStatement): boolean {
  if (!ts.isArrayLiteralExpression(stmt.expression)) return false;
  // Extract the for-of binding pattern (declaration or assignment form).
  if (ts.isVariableDeclarationList(stmt.initializer)) {
    const decl = stmt.initializer.declarations[0];
    if (decl && (ts.isArrayBindingPattern(decl.name) || ts.isObjectBindingPattern(decl.name))) {
      return bindingPatternHasDefaultOrNested(decl.name);
    }
    return false;
  }
  if (ts.isArrayLiteralExpression(stmt.initializer) || ts.isObjectLiteralExpression(stmt.initializer)) {
    return assignPatternHasDefaultOrNested(stmt.initializer);
  }
  return false;
}

// Declaration-form binding pattern: any element with a default initializer
// (`[x = 23]`) or a nested array/object sub-pattern (`[[y]]` / `[{z}]`).
function bindingPatternHasDefaultOrNested(pattern: ts.ArrayBindingPattern | ts.ObjectBindingPattern): boolean {
  return pattern.elements.some((el) => {
    if (ts.isOmittedExpression(el)) return false;
    const be = el as ts.BindingElement;
    if (be.initializer) return true; // element default
    return ts.isArrayBindingPattern(be.name) || ts.isObjectBindingPattern(be.name); // nested sub-pattern
  });
}

// Assignment-form pattern (`for ([x = 23] of …)` / `for ({a = 1} of …)`): same
// predicate over the literal AST (`x = 23` is a BinaryExpression with `=`; a
// nested array/object literal is a sub-pattern).
function assignPatternHasDefaultOrNested(pattern: ts.ArrayLiteralExpression | ts.ObjectLiteralExpression): boolean {
  if (ts.isArrayLiteralExpression(pattern)) {
    return pattern.elements.some((el) => {
      if (ts.isOmittedExpression(el)) return false;
      if (ts.isBinaryExpression(el) && el.operatorToken.kind === ts.SyntaxKind.EqualsToken) return true;
      return ts.isArrayLiteralExpression(el) || ts.isObjectLiteralExpression(el);
    });
  }
  return pattern.properties.some((p) => {
    if (ts.isShorthandPropertyAssignment(p)) return !!p.objectAssignmentInitializer; // {a = 1}
    if (ts.isPropertyAssignment(p)) {
      const init = p.initializer;
      if (ts.isBinaryExpression(init) && init.operatorToken.kind === ts.SyntaxKind.EqualsToken) return true;
      return ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init);
    }
    return false;
  });
}

export function isStaticNullishReceiver(expr: ts.Expression): boolean {
  if (expr.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(expr) && expr.text === "undefined") return true;
  if (ts.isVoidExpression(expr)) return true;
  if (ts.isParenthesizedExpression(expr)) return isStaticNullishReceiver(expr.expression);
  return false;
}

/**
 * (#2705) Which of a `for (let/const <head> in …)` head's bound names are
 * referenced from a nested closure anywhere in the receiver, the ForDeclaration
 * (binding-pattern default initializers), or the body? Such names must be boxed
 * into a ref cell so the closure captures the binding by reference — for the
 * head TDZ environment (a closure built in the receiver captures the
 * never-initialized binding → `typeof x` throws) and the per-iteration
 * environment. Mirrors `findHeadBindingsCapturedByClosures` (the C-style-loop
 * analogue) but walks the for-in's receiver/ForDeclaration/body.
 */
function collectForInClosureCaptures(node: ts.Node | undefined, headNames: ReadonlySet<string>): Set<string> {
  const captured = new Set<string>();
  if (headNames.size === 0) return captured;
  function visit(node: ts.Node | undefined): void {
    if (!node) return;
    if (
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      const refs = new Set<string>();
      collectReferencedIdentifiers(node, refs);
      for (const n of headNames) if (refs.has(n)) captured.add(n);
      return; // collectReferencedIdentifiers already walked nested closures.
    }
    forEachChild(node, visit);
  }
  visit(node);
  return captured;
}

export function collectForInHeadClosureCaptures(
  stmt: ts.ForInStatement,
  headNames: ReadonlySet<string>,
  bodyOnly = false,
): Set<string> {
  const captured = new Set<string>();
  // The receiver owns a distinct TDZ environment. Callers that need
  // per-iteration body cells must scan only the body, not receiver closures.
  const roots = bodyOnly ? [stmt.statement] : [stmt.expression, stmt.initializer, stmt.statement];
  for (const root of roots) {
    for (const name of collectForInClosureCaptures(root, headNames)) captured.add(name);
  }
  return captured;
}
