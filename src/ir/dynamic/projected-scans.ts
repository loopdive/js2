// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10347) Project a closed unary count over private literal rows. No source
 * code is executed at compile time. Only strict comparisons to text are admitted. */
import { stripParens } from "../../shared/binding-writes.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { addCellWrites, cellUpdates, type Write } from "./projected-cell-writes.js";
import { binary } from "../analysis/property-patterns.js";
import { detectCountedLoopSafeIndex } from "../control-flow/fixed-literal-loop-proof.js";
import { type NamedFunction, calledFunction } from "../functions/calls-in-sight.js";
import { MAX_TABLE_LENGTH } from "./number-memory-allocations.js";
import { type Row, numericColumn, privateTable } from "./projected-tables.js";
import type { NumberVectorProgram } from "./source-number-vectors.js";

const K = ts.SyntaxKind;

function zero(list: ts.VariableDeclarationList | undefined) {
  if (!list || list.declarations.length !== 1 || isConstantDeclarationList(list)) return;
  const d = list.declarations[0]!;
  if (
    ts.isIdentifier(d.name) &&
    d.initializer &&
    ts.isNumericLiteral(d.initializer) &&
    Number(d.initializer.text) === 0
  )
    return d.name.text;
}
function increments(node: ts.Expression | undefined, name: string) {
  return (
    node &&
    (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
    node.operator === K.PlusPlusToken &&
    ts.isIdentifier(node.operand) &&
    node.operand.text === name
  );
}
const single = (s: ts.Statement) => (ts.isBlock(s) ? (s.statements.length === 1 ? s.statements[0] : undefined) : s);

/** Every binding of the body is accounted for and the three names are distinct. */
function countedTexts(fn: NamedFunction) {
  const [param] = fn.parameters;
  if (
    fn.parameters.length !== 1 ||
    !param ||
    !ts.isIdentifier(param.name) ||
    param.initializer ||
    param.dotDotDotToken ||
    fn.body.statements.length !== 3
  )
    return;
  const [init, loop, end] = fn.body.statements;
  if (
    !init ||
    !ts.isVariableStatement(init) ||
    !loop ||
    !ts.isForStatement(loop) ||
    !loop.initializer ||
    !ts.isVariableDeclarationList(loop.initializer) ||
    !end ||
    !ts.isReturnStatement(end) ||
    !end.expression ||
    !ts.isIdentifier(end.expression)
  )
    return;
  const input = param.name.text,
    index = zero(loop.initializer),
    count = zero(init.declarationList);
  if (
    !index ||
    !count ||
    new Set([input, index, count]).size !== 3 ||
    count !== end.expression.text ||
    !increments(loop.incrementor, index) ||
    detectCountedLoopSafeIndex(loop) !== input + ":" + index
  )
    return;
  const test = single(loop.statement);
  if (!test || !ts.isIfStatement(test) || test.elseStatement) return;
  const add = single(test.thenStatement);
  if (!add || !ts.isExpressionStatement(add) || !increments(add.expression, count)) return;
  return comparedTexts(test.expression, input, index);
}

function comparedTexts(condition: ts.Expression, input: string, index: string) {
  const texts = new Set<string>();
  const terms = [condition];
  for (let i = 0; i < terms.length; i++) {
    if (terms.length > 64) return;
    const term = terms[i]!;
    const or = binary(term, K.BarBarToken);
    if (or) {
      terms.push(or.left, or.right);
      continue;
    }
    const eq = binary(term, K.EqualsEqualsEqualsToken);
    if (!eq) return;
    const [read, text] = ts.isStringLiteral(eq.left) ? [eq.right, eq.left] : [eq.left, eq.right];
    const access = stripParens(read);
    if (
      !ts.isStringLiteral(text) ||
      !ts.isElementAccessExpression(access) ||
      access.questionDotToken ||
      !ts.isIdentifier(access.expression) ||
      access.expression.text !== input ||
      !ts.isIdentifier(access.argumentExpression) ||
      access.argumentExpression.text !== index
    )
      return;
    texts.add(text.text);
  }
  return texts;
}

function count(row: Row, texts: ReadonlySet<string>) {
  let hits = 0;
  // String indexing selects UTF-16 units. An array cell is the entire string.
  for (let i = 0; i < row.length; i++) {
    const cell = row[i]!;
    if (typeof cell !== "string" && !ts.isStringLiteral(cell)) return;
    if (texts.has(typeof cell === "string" ? cell : cell.text)) hits++;
  }
  return hits;
}

export function projectedScans(
  program: NumberVectorProgram,
  numeric: (key: ts.Expression) => boolean,
  pristine: () => boolean,
) {
  const { oracle } = program;
  function projection(declaration: ts.VariableDeclaration) {
    const table = privateTable(declaration, program);
    if (!table || !table.accesses.length || table.rows.reduce((n, r) => n + r.length, 0) > MAX_TABLE_LENGTH) return;
    let counter: NamedFunction | undefined;
    const writes: Write[] = [];
    let repeated = false;
    for (const row of table.accesses) {
      const site = row.parent;
      if (ts.isElementAccessExpression(site) || ts.isVariableDeclaration(site)) {
        if (!addCellWrites(row, table.rows, program, writes)) return;
        continue;
      }
      if (
        !ts.isCallExpression(site) ||
        site.arguments.length !== 1 ||
        site.arguments[0] !== row ||
        site.questionDotToken
      )
        return;
      const fn = calledFunction(site, program.calls(), (n) => oracle.aliasedValueDeclarationOf(n));
      if (
        !fn ||
        !ts.isFunctionDeclaration(fn) ||
        fn.getSourceFile() !== declaration.getSourceFile() ||
        (counter && fn !== counter)
      )
        return;
      counter = fn;
      repeated ||= !!ts.findAncestor(site, (n) => (ts.isFunctionLike(n) ? "quit" : ts.isIterationStatement(n, false)));
    }
    const texts = counter && countedTexts(counter);
    // A missing numeric key must never invoke an inherited getter with the
    // table as its receiver: such a call could leak or mutate the table.
    if (!texts || !table.accesses.every((row) => numeric(row.argumentExpression)) || !pristine()) return;
    if (writes.length && (!repeated || writes.length * texts.size > 64)) return;
    const values = table.rows.map((row) => count(row, texts));
    if (!values.every((v) => v !== undefined)) return;
    const column = numericColumn(declaration, "scan", values, writes.length > 0);
    const length = values.length;
    if (!writes.length || typeof column === "number") return { column, length };
    return { column, length, updates: cellUpdates(writes, column, texts) };
  }
  const known = new Map<ts.VariableDeclaration, ReturnType<typeof projection>>();
  function forRow(row: ts.ElementAccessExpression) {
    if (!ts.isIdentifier(row.expression)) return;
    const declaration = oracle.variableDeclarationOf(row.expression);
    if (!declaration) return;
    if (!known.has(declaration)) known.set(declaration, projection(declaration));
    return known.get(declaration);
  }
  return {
    scanOf(call: ts.CallExpression) {
      const row = call.arguments[0];
      if (call.arguments.length !== 1 || !row || !ts.isElementAccessExpression(row)) return;
      const result = forRow(row);
      if (result) return { row, column: result.column, length: result.length };
    },
    scanWrite(cell: ts.ElementAccessExpression) {
      const base = cell.expression;
      const row = ts.isIdentifier(base) ? oracle.variableDeclarationOf(base)?.initializer : base;
      if (!row || !ts.isElementAccessExpression(row)) return;
      const updates = forRow(row)?.updates;
      const change = updates?.changes.get(cell);
      if (change && updates) return { ...change, column: updates.column, flags: updates.flags, texts: updates.texts };
    },
  };
}
