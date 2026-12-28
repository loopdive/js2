// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10347) The cells that can change after the initial counts were computed. */
import { identifierIndex } from "../../shared/callee-name-index.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { suspends } from "../analysis/loop-counter.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import { binary } from "../analysis/property-patterns.js";
import type { ModuleVariables } from "./module-number-buffers.js";
import type { Row } from "./projected-tables.js";

const K = ts.SyntaxKind;

/** Only simple stores to an existing cell. The reference cannot escape,
 * change the length or hit a setter. Keep writes outside hot loops. */
function cellWrite(row: ts.ElementAccessExpression, through: ts.Expression, rows: readonly Row[]) {
  const cell = through.parent;
  if (!ts.isElementAccessExpression(cell) || cell.expression !== through || cell.questionDotToken) return;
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
  const position = numericLiteralValue(cell.argumentExpression);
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
  program: ModuleVariables,
  writes: Write[],
) {
  const alias = row.parent;
  if (!ts.isVariableDeclaration(alias)) {
    const write = cellWrite(row, row, rows);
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
    const write = cellWrite(row, name, rows);
    if (!write) return false;
    writes.push(write);
  }
  return true;
}
