// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10316) A read of a column of a private table, such as rows[i][2] or words[i].length.
 * The index is evaluated even when all rows give the same answer. */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { identifierIndex } from "../../shared/callee-name-index.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import type { ModuleVariables } from "./module-number-buffers.js";
import { MAX_TABLE_LENGTH } from "./number-memory-allocations.js";

interface ColumnRead {
  readonly row: ts.ElementAccessExpression;
  readonly column: number | IrNumberBuffer;
}

export type ColumnOf = (member: ts.Expression) => ColumnRead | undefined;

export type Row = readonly ts.Expression[] | string;

function cells(row: ts.Expression): Row | undefined {
  if (ts.isStringLiteral(row)) return row.text;
  if (!ts.isArrayLiteralExpression(row) || row.elements.some(ts.isSpreadElement)) return undefined;
  return row.elements;
}

/** Only own, present cells. In particular a missing string index may have an inherited getter. */
function columnValue(row: Row, index: number | undefined, length: boolean): number | undefined {
  if (index === undefined) return row.length;
  if (index >= row.length) return undefined;
  if (typeof row === "string") return length ? 1 : undefined;
  const cell = row[index]!;
  if (length) return ts.isStringLiteral(cell) ? cell.text.length : undefined;
  return numericLiteralValue(cell);
}

function projection(row: ts.ElementAccessExpression) {
  let member: ts.Expression = row;
  let index: number | undefined;
  const next = row.parent;
  if (ts.isElementAccessExpression(next) && next.expression === row && !next.questionDotToken) {
    index = numericLiteralValue(next.argumentExpression);
    if (index === undefined || !Number.isSafeInteger(index) || index < 0) return undefined;
    member = next;
  }
  const access = member.parent;
  const length =
    ts.isPropertyAccessExpression(access) &&
    access.expression === member &&
    access.name.text === "length" &&
    !access.questionDotToken;
  if (length) member = access;
  if (member === row || isStoreTarget(member)) return undefined;
  let outer = member;
  while (ts.isExpression(outer.parent) && skipOuterExpressions(outer.parent) === member) outer = outer.parent;
  if (ts.isDeleteExpression(outer.parent)) return undefined;
  return { member, index, length };
}

export interface TableVariables extends Omit<ModuleVariables, "ranges"> {
  readonly oracle: TypeOracle;
}

/** No alias may see the table or a row. Check even shorthand properties and export specifiers.
 * A second binding of the same spelling conservatively keeps ordinary access. */
export function privateTable(declaration: ts.VariableDeclaration, program: TableVariables) {
  const { name, initializer, parent } = declaration;
  if (
    !ts.isIdentifier(name) ||
    !initializer ||
    !ts.isArrayLiteralExpression(initializer) ||
    !ts.isVariableDeclarationList(parent) ||
    !isConstantDeclarationList(parent) ||
    !program.isInitializedInModule(declaration)
  )
    return undefined;
  if (!initializer.elements.length || initializer.elements.length > MAX_TABLE_LENGTH) return undefined;
  const rows = initializer.elements.map(cells);
  if (!rows.every((r) => r !== undefined)) return undefined;
  const file = declaration.getSourceFile();
  const accesses: ts.ElementAccessExpression[] = [];
  const identifiers = identifierIndex(file);
  if (identifiers.has("eval")) return undefined;
  for (const ref of identifiers.get(name.text) ?? []) {
    if (ref === name) continue;
    const row = ref.parent;
    if (
      !ts.isElementAccessExpression(row) ||
      row.expression !== ref ||
      row.questionDotToken ||
      program.oracle.variableDeclarationOf(ref) !== declaration
    )
      return undefined;
    accesses.push(row);
  }
  return { rows, accesses };
}

export function numericColumn(declaration: ts.VariableDeclaration, key: string, values: number[], writable = false) {
  return !writable && values.every((v) => Object.is(v, values[0]))
    ? values[0]!
    : {
        id: `${declaration.getSourceFile().fileName}:${declaration.pos}:column:${key}`,
        name: (declaration.name as ts.Identifier).text,
        element: "float64" as const,
        contents: values,
        length: values.length,
      };
}

function columnsOf(declaration: ts.VariableDeclaration, program: TableVariables) {
  const table = privateTable(declaration, program);
  if (!table) return;
  const { rows, accesses } = table;
  const columns = new Map<string, ColumnRead["column"]>();
  const reads = new Map<ts.Expression, ColumnRead>();
  for (const row of accesses) {
    const field = projection(row);
    if (!field) return undefined;
    const range = staticIntegerRange(program, row.argumentExpression);
    if (!range || range.min < 0 || range.max >= rows.length) return undefined;
    const { member, index, length } = field;
    const key = `${index}:${length}`;
    let column = columns.get(key);
    if (column === undefined) {
      if ((columns.size + 1) * rows.length > MAX_TABLE_LENGTH) return undefined;
      const values = rows.map((r) => columnValue(r, index, length));
      if (!values.every((v) => v !== undefined)) return undefined;
      column = numericColumn(declaration, key, values);
      columns.set(key, column);
    }
    reads.set(member, { row, column });
  }
  return reads;
}

export function projectedTables(program: TableVariables): ColumnOf {
  const known = new Map<ts.VariableDeclaration, ReturnType<typeof columnsOf>>();
  return (member) => {
    const read = ts.isPropertyAccessExpression(member) && member.name.text === "length" ? member.expression : member;
    if (!ts.isElementAccessExpression(read)) return undefined;
    const row = ts.isElementAccessExpression(read.expression) ? read.expression : read;
    if (!ts.isIdentifier(row.expression) || member === row) return undefined;
    const declaration = program.oracle.variableDeclarationOf(row.expression);
    if (!declaration) return undefined;
    if (!known.has(declaration)) known.set(declaration, columnsOf(declaration, program));
    return known.get(declaration)?.get(member);
  };
}
