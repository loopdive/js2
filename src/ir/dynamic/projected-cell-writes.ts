// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10347) The cells that can change after the initial counts were computed. */
import { identifierIndex } from "../../shared/callee-name-index.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { suspends } from "../analysis/loop-counter.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import { binary } from "../analysis/property-patterns.js";
import { calledFunction } from "../functions/calls-in-sight.js";
import type { NumberVectorProgram } from "./source-number-vectors.js";
import type { Row } from "./projected-tables.js";

const K = ts.SyntaxKind;

/** Resolve the only call to a single-write setter with a discarded result.
 * Its parameter list and RHS must not give the receiver another route out. */
function forwardedStore(through: ts.Expression, program: NumberVectorProgram) {
  const call = through.parent;
  if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isExpressionStatement(call.parent)) return;
  const fn = calledFunction(call, program.calls(), (n) => program.oracle.aliasedValueDeclarationOf(n));
  if (
    !fn ||
    fn.getSourceFile() !== call.getSourceFile() ||
    fn.body.statements.length > 2 ||
    fn.parameters.length !== call.arguments.length ||
    call.arguments.some(ts.isSpreadElement)
  )
    return;
  const calls = program.calls().get(fn);
  if (calls?.length !== 1 || calls[0] !== call) return;
  const params = new Map<string, ts.Expression>();
  for (const [i, p] of fn.parameters.entries()) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || params.has(p.name.text)) return;
    params.set(p.name.text, call.arguments[i]!);
  }
  const [write, tail] = fn.body.statements;
  if (!write || !ts.isExpressionStatement(write)) return;
  // The only call is an expression statement, so a plain parameter return
  // cannot expose the row. Preserve the call and reject any computed result.
  if (
    tail &&
    (!ts.isReturnStatement(tail) ||
      !tail.expression ||
      !ts.isIdentifier(tail.expression) ||
      !params.has(tail.expression.text))
  )
    return;
  const store = binary(write.expression, K.EqualsToken);
  if (
    !store ||
    !ts.isElementAccessExpression(store.left) ||
    !ts.isIdentifier(store.left.expression) ||
    params.get(store.left.expression.text) !== through ||
    !ts.isIdentifier(store.right) ||
    !params.has(store.right.text) ||
    params.get(store.right.text) === through
  )
    return;
  const key = store.left.argumentExpression;
  const position = ts.isIdentifier(key) ? params.get(key.text) : key;
  if (position && position !== through) return { cell: store.left, position };
}

/** At a write through a parameter, find the actual receiver. The table
 * proof has to have accepted this exact write before it gets any update. */
export function writtenRow(cell: ts.ElementAccessExpression, program: NumberVectorProgram) {
  let base: ts.Expression = cell.expression;
  if (ts.isIdentifier(base)) {
    const p = program.oracle.valueDeclarationOf(base);
    if (p && ts.isParameter(p) && ts.isFunctionDeclaration(p.parent)) {
      const sites = program.calls().get(p.parent);
      if (sites?.length !== 1) return;
      const actual = sites[0]!.arguments[p.parent.parameters.indexOf(p)];
      if (!actual) return;
      base = actual;
    }
  }
  const row = ts.isIdentifier(base) ? program.oracle.variableDeclarationOf(base)?.initializer : base;
  if (row && ts.isElementAccessExpression(row)) return row;
}

/** Only simple stores to an existing cell. The reference cannot escape,
 * change the length or hit a setter. Keep writes outside hot loops. */
function cellWrite(
  row: ts.ElementAccessExpression,
  through: ts.Expression,
  rows: readonly Row[],
  program: NumberVectorProgram,
) {
  const parent = through.parent;
  const target =
    ts.isElementAccessExpression(parent) && parent.expression === through
      ? { cell: parent, position: parent.argumentExpression }
      : forwardedStore(through, program);
  if (!target || target.cell.questionDotToken) return;
  const { cell } = target;
  // The emitter must be able to recover the same declaration from this store.
  if (writtenRow(cell, program) !== row) return;
  const store = cell.parent;
  if (
    !ts.isBinaryExpression(store) ||
    store.left !== cell ||
    store.operatorToken.kind !== K.EqualsToken ||
    binary(store.right, K.EqualsToken) ||
    !ts.isExpressionStatement(store.parent) ||
    !ts.isBlock(store.parent.parent) ||
    !ts.isFunctionDeclaration(store.parent.parent.parent) ||
    suspends(store.parent.parent.parent)
  )
    return;
  const index = numericLiteralValue(row.argumentExpression);
  const position = numericLiteralValue(target.position);
  if (index === undefined || position === undefined || !Number.isInteger(index) || !Number.isInteger(position)) return;
  if (index < 0 || index >= rows.length || position < 0) return;
  const cells = rows[index];
  if (typeof cells === "string" || !cells || position >= cells.length) return;
  const original = cells[position];
  if (!original || !ts.isStringLiteral(original)) return;
  return { cell, index, position, initial: original.text };
}

export type Write = NonNullable<ReturnType<typeof cellWrite>>;

export function cellUpdates(writes: readonly Write[], column: IrNumberBuffer, texts: ReadonlySet<string>) {
  const changes = new Map<ts.ElementAccessExpression, { index: number; bit: number }>();

  // Keep one previous contribution for each distinct writable cell.
  // Repeated stores and stores from other activations see the latest bit.
  const bits = new Map<string, number>(),
    contents: number[] = [];
  for (const { cell, index, position, initial } of writes) {
    const key = index + ":" + position;
    if (!bits.has(key)) {
      bits.set(key, bits.size);
      contents.push(Number(texts.has(initial)));
    }
    changes.set(cell, { index, bit: bits.get(key)! });
  }
  const flags = { ...column, id: column.id + ":bits", element: "uint8" as const, contents, length: contents.length };
  return { changes, flags, texts, column };
}

/** A second name of one row must be a private constant. Every use, including
 * a shorthand export or an indirect escape, has to pass the same store proof. */
export function addCellWrites(
  row: ts.ElementAccessExpression,
  rows: readonly Row[],
  program: NumberVectorProgram,
  writes: Write[],
) {
  const alias = row.parent;
  if (!ts.isVariableDeclaration(alias)) {
    const write = cellWrite(row, row, rows, program);
    if (!write) return false;
    writes.push(write);
    return true;
  }
  if (
    alias.initializer !== row ||
    !ts.isIdentifier(alias.name) ||
    !ts.isVariableDeclarationList(alias.parent) ||
    !isConstantDeclarationList(alias.parent) ||
    !program.isInitializedInModule(alias)
  )
    return false;
  const uses = identifierIndex(alias.getSourceFile()).get(alias.name.text);
  if (!uses || uses.length < 2) return false;
  for (const name of uses) {
    if (name === alias.name) continue;
    if (program.oracle.variableDeclarationOf(name) !== alias) return false;
    const write = cellWrite(row, name, rows, program);
    if (!write) return false;
    writes.push(write);
  }
  return true;
}
