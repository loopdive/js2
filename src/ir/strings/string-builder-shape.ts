// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#3740) Structural detector for the #1210 string-builder loop shape —
 * `let s = ""` immediately followed by an iteration statement whose body
 * touches `s` only as the LHS of `s += <expr>`.
 *
 * Legacy codegen (`src/codegen/string-builder.ts`) rewrites that shape into
 * a growable (and, per #1761, often presized) WasmGC i16 buffer instead of
 * per-append `__str_concat` cons-node allocation. Generic IR builder loops
 * now use the owned-append path, while #3518's exact constant-count/literal
 * subset carries a checker-proven plan into one Prepared `string.repeat`
 * plus one concat. Callers that cannot supply that proof retain the historic
 * conservative deferral; the rollback switch restores the direct artifact.
 *
 * Deliberately independent of `src/codegen/string-builder.ts`:
 *   - avoids adding a codegen->ir runtime import edge (string-builder.ts
 *     pulls in `compileExpression`/`closures.ts`, which reach back into ir
 *     integration — importing it here risks a real circular module graph).
 *   - does not need `ts.TypeChecker`-based symbol resolution. Being
 *     name-text-based (rather than symbol-identity-based) makes this
 *     detector MORE eager to answer "yes, defer" than the legacy detector's
 *     precise version, which is safe here: a false positive only costs the
 *     IR-specific wins for that one function (legacy still compiles it
 *     correctly, same as any other IR-declined function); a false negative
 *     just leaves an existing regression unfixed for that shape.
 */
import { forEachChild, ts } from "../../ts-api.js";
import {
  countedStringAppendCandidateLoops,
  type IrCountedStringAppendPlan,
} from "../analysis/counted-string-append.js";
import { planStringBuilderPresize, type StringBuilderPresizeInfo } from "../analysis/string-builder-presize.js";
import { readEnv } from "../../env.js";
import { widensLocalToDynamic, type CarrierLocalResolver } from "../dynamic/dynamic-local-widening.js";
import type { IrCountedStringAppendLoweringPlan } from "../ast-lowering-plans.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";

function isLoopStatement(node: ts.Node): node is ts.IterationStatement {
  return ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node);
}

/** `let s = "";` (single declarator, string-literal empty initializer) → `s`'s name, else `null`. */
function emptyStringLetHeadName(stmt: ts.Statement): string | null {
  if (!ts.isVariableStatement(stmt)) return null;
  if (!(stmt.declarationList.flags & ts.NodeFlags.Let)) return null;
  if (stmt.declarationList.declarations.length !== 1) return null;
  const decl = stmt.declarationList.declarations[0]!;
  if (!ts.isIdentifier(decl.name)) return null;
  if (!decl.initializer || !ts.isStringLiteral(decl.initializer) || decl.initializer.text !== "") return null;
  return decl.name.text;
}

/**
 * True iff every reference to identifier `name` inside `loopBody` is the LHS
 * of `name += <expr>`. A nested function scope that mentions `name` at all
 * conservatively counts as a non-append use (matches legacy's closure-capture
 * rejection in spirit, without needing symbol/capture analysis).
 */
function loopBodyOnlyAppends(loopBody: ts.Node, name: string): boolean {
  let ok = true;
  const mentionsName = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node.text === name) return true;
    let found = false;
    forEachChild(node, (child) => {
      if (!found && mentionsName(child)) found = true;
    });
    return found;
  };
  const visit = (node: ts.Node): void => {
    if (!ok) return;
    if (isFunctionScopeBoundary(node)) {
      if (mentionsName(node)) ok = false;
      return;
    }
    if (ts.isIdentifier(node) && node.text === name) {
      const parent = node.parent;
      if (
        !parent ||
        !ts.isBinaryExpression(parent) ||
        parent.left !== node ||
        parent.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken
      ) {
        ok = false;
      }
      return;
    }
    forEachChild(node, visit);
  };
  visit(loopBody);
  return ok;
}

/**
 * (#3740 / #3744) Legacy-routing gate called by `whyNotIrClaimable`.
 *
 * General builder loops are claimed by IR by default through its
 * `__str_concat_owned` fast path. `JS2WASM_IR_STRING_BUILDER=0` remains the
 * kill switch for that ownership. A bare caller still defers constant-count,
 * literal-fragment loops; production may admit only the exact loops for which
 * it supplies the shared checker proof and retains the resulting plan.
 */
export function stringBuilderForcedLegacy(
  body: ts.Node,
  planCountedAppend?: (loop: ts.ForStatement) => IrCountedStringAppendPlan | null,
): boolean {
  const compatibilityCandidates = countedStringAppendCandidateLoops(body);
  if (!planCountedAppend) {
    return (
      (readEnv("JS2WASM_IR_STRING_BUILDER") === "0" && containsStringBuilderLoopShape(body)) ||
      compatibilityCandidates.length > 0
    );
  }

  const exactPlans = new Map<ts.ForStatement, IrCountedStringAppendPlan>();
  const visit = (node: ts.Node): void => {
    if (node !== body && isFunctionScopeBoundary(node)) return;
    if (ts.isForStatement(node)) {
      const plan = planCountedAppend(node);
      if (plan) exactPlans.set(node, plan);
    }
    forEachChild(node, visit);
  };
  visit(body);

  if (readEnv("JS2WASM_IR_STRING_BUILDER") === "0") {
    return containsStringBuilderLoopShape(body) || compatibilityCandidates.length > 0 || exactPlans.size > 0;
  }

  // An old compatibility shape is admitted only when the production checker
  // proves that exact loop. Unknown or stale proof remains on the direct path.
  return compatibilityCandidates.some((loop) => !exactPlans.has(loop));
}

export function containsStringBuilderLoopShape(root: ts.Node): boolean {
  let found = false;
  const scanStatements = (stmts: readonly ts.Statement[]): void => {
    if (found) return;
    for (let i = 0; i + 1 < stmts.length; i++) {
      const name = emptyStringLetHeadName(stmts[i]!);
      if (!name) continue;
      const next = stmts[i + 1]!;
      if (isLoopStatement(next) && loopBodyOnlyAppends(next.statement, name)) {
        found = true;
        return;
      }
    }
  };
  const walk = (node: ts.Node): void => {
    if (found) return;
    if (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node)) {
      scanStatements(node.statements);
      if (found) return;
    }
    forEachChild(node, (child) => {
      if (found || isFunctionScopeBoundary(child)) return;
      walk(child);
    });
  };
  walk(root);
  return found;
}

/** What `stringBuilderSlotPlan` reads of the lowering context. */
export interface StringBuilderSlotEvidence {
  readonly funcKind: "regular" | "generator" | "async";
  readonly checker?: ts.TypeChecker;
  readonly ownedStringAppendSymbols: ReadonlySet<ts.Symbol>;
  readonly countedStringAppends?: ReadonlyMap<ts.ForStatement, IrCountedStringAppendLoweringPlan>;
}

/** A builder slot, and its #1761 presize when the build loop proves one. */
export interface StringBuilderSlotPlan {
  readonly presize: StringBuilderPresizeInfo | null;
}

/**
 * (#7291) The plan of an owned-append builder (`collectOwnedStringAppendSymbols`)
 * outside a resumable body, whose state machine assumes one Wasm local per
 * slot. A counted append (#3518) already lowers to one `string.repeat`.
 */
export function stringBuilderSlotPlan(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  evidence: StringBuilderSlotEvidence,
): StringBuilderSlotPlan | undefined {
  if (evidence.funcKind !== "regular" || !ts.isVariableDeclaration(declaration) || !evidence.checker) return undefined;
  const symbol = evidence.checker.getSymbolAtLocation(declaration.name);
  if (!symbol || !evidence.ownedStringAppendSymbols.has(symbol)) return undefined;
  for (const plan of evidence.countedStringAppends?.values() ?? []) {
    if (plan.syntaxPlan.accumulatorSymbol === symbol) return undefined;
  }
  // The owned-append license guarantees the build loop is the next statement.
  const statement = declaration.parent.parent;
  const block = statement.parent;
  const loop = ts.isBlock(block)
    ? block.statements[block.statements.indexOf(statement as ts.Statement) + 1]
    : undefined;
  return {
    presize: loop && isLoopStatement(loop) ? planStringBuilderPresize(evidence.checker, declaration, loop) : null,
  };
}

/**
 * Prove the narrow, backend-neutral string-builder shape used by the linear
 * append optimization:
 *
 *   let value = "";
 *   for (...) {
 *     value += part;
 *   }
 *
 * The declaration and loop must be adjacent. Within the loop every reference
 * to the exact checker symbol must be the direct LHS of a discarded `+=`;
 * nested-function references are rejected. Later reads are allowed, but later
 * writes are not. This keeps the semantic IR operation `string.concat` while
 * proving that a linear backend may mutate/reallocate the current carrier.
 * (#8051) A local in the dynamic carrier (`widensLocalToDynamic`) appends through the
 * dynamic `+`, never a builder write: it is never an owned append.
 */
export function collectOwnedStringAppendSymbols(
  body: ts.Block,
  { checker, resolver }: { readonly checker?: ts.TypeChecker; readonly resolver?: CarrierLocalResolver },
  widenedStringLocals?: ReadonlySet<string>,
): Set<ts.Symbol> {
  const proven = new Set<ts.Symbol>();
  if (!checker) return proven;

  const statements = body.statements;
  for (let statementIndex = 0; statementIndex + 1 < statements.length; statementIndex++) {
    const declarationStatement = statements[statementIndex]!;
    const loopStatement = statements[statementIndex + 1]!;
    if (!ts.isVariableStatement(declarationStatement)) continue;
    if (!(declarationStatement.declarationList.flags & ts.NodeFlags.Let)) continue;
    if (declarationStatement.declarationList.declarations.length !== 1) continue;
    if (!isIterationStatement(loopStatement)) continue;

    const declaration = declarationStatement.declarationList.declarations[0]!;
    if (
      !ts.isIdentifier(declaration.name) ||
      !declaration.initializer ||
      widensLocalToDynamic(declaration, resolver, widenedStringLocals)
    )
      continue;
    if (!isEmptyStringLiteral(declaration.initializer)) continue;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    if (!symbol) continue;

    let appendCount = 0;
    let loopUsesAreOwnedAppends = true;
    const visitLoop = (node: ts.Node, nestedFunction = false): void => {
      const entersNestedFunction =
        nestedFunction ||
        (node !== loopStatement &&
          (ts.isFunctionDeclaration(node) ||
            ts.isFunctionExpression(node) ||
            ts.isArrowFunction(node) ||
            ts.isMethodDeclaration(node)));
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
        const parent = node.parent;
        const isDiscardedAppend =
          !entersNestedFunction &&
          ts.isBinaryExpression(parent) &&
          parent.left === node &&
          parent.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
          ts.isExpressionStatement(parent.parent);
        if (!isDiscardedAppend) loopUsesAreOwnedAppends = false;
        else appendCount++;
      }
      forEachChild(node, (child) => visitLoop(child, entersNestedFunction));
    };
    visitLoop(loopStatement);
    if (!loopUsesAreOwnedAppends || appendCount === 0) continue;

    let laterWrite = false;
    const visitLater = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left)) {
        const op = node.operatorToken.kind;
        if (
          checker.getSymbolAtLocation(node.left) === symbol &&
          (op === ts.SyntaxKind.EqualsToken ||
            (op >= ts.SyntaxKind.PlusEqualsToken && op <= ts.SyntaxKind.CaretEqualsToken))
        ) {
          laterWrite = true;
        }
      }
      if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
        ts.isIdentifier(node.operand) &&
        checker.getSymbolAtLocation(node.operand) === symbol
      ) {
        laterWrite = true;
      }
      forEachChild(node, visitLater);
    };
    for (let laterIndex = statementIndex + 2; laterIndex < statements.length; laterIndex++) {
      visitLater(statements[laterIndex]!);
    }
    if (!laterWrite) proven.add(symbol);
  }
  return proven;
}

function isIterationStatement(statement: ts.Statement): boolean {
  return (
    ts.isForStatement(statement) ||
    ts.isForInStatement(statement) ||
    ts.isForOfStatement(statement) ||
    ts.isWhileStatement(statement) ||
    ts.isDoStatement(statement)
  );
}

function isEmptyStringLiteral(expression: ts.Expression): boolean {
  const unwrapped = ts.isParenthesizedExpression(expression) ? expression.expression : expression;
  return (
    (ts.isStringLiteral(unwrapped) || unwrapped.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) &&
    (unwrapped as ts.StringLiteral | ts.NoSubstitutionTemplateLiteral).text.length === 0
  );
}
