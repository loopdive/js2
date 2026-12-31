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
import { directlyWrittenIdentifier } from "../../shared/binding-writes.js";
import { planStringBuilderPresize, type StringBuilderPresizeInfo } from "../analysis/string-builder-presize.js";
import { widensLocalToDynamic, type CarrierLocalResolver } from "../dynamic/dynamic-local-widening.js";
import type { IrCountedStringAppendLoweringPlan } from "../ast-lowering-plans.js";

function isLoopStatement(node: ts.Node): node is ts.IterationStatement {
  return ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node);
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
      const written = directlyWrittenIdentifier(node);
      if (written && checker.getSymbolAtLocation(written) === symbol) laterWrite = true;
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
