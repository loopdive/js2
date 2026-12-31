// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Bind editable command inputs to the producer's instructions before optimization.

import { ts } from "../../ts-api.js";
import type { IrFunction, IrInstr } from "../core/nodes.js";
import { outputTexts, withText } from "./output-text.js";

// An entry can call numerical imports and print their results. Only a literal
// passed directly to an unshadowed output operation may vary in this file.
export function entryOutputs(source: ts.SourceFile) {
  const printed: ts.StringLiteral[] = [];
  const imports = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) return;
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements) imports.add(element.name.text);
    if (statement.importClause?.name) imports.add(statement.importClause.name.text);
  }
  function argument(node: ts.Expression, depth: number): boolean {
    if (ts.isNumericLiteral(node)) return true;
    if (depth > 64 || !ts.isCallExpression(node) || node.questionDotToken) return false;
    const callee = node.expression;
    const output =
      !depth &&
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "console" &&
      callee.name.text === "log" &&
      !imports.has("console");
    const first = node.arguments[0];
    if (output && node.arguments.length === 1 && first && ts.isStringLiteral(first)) {
      printed.push(first);
      return true;
    }
    return (
      (output || (ts.isIdentifier(callee) && imports.has(callee.text))) &&
      node.arguments.every((arg) => argument(arg, depth + 1))
    );
  }
  const accepted = source.statements.every(
    (statement) =>
      ts.isImportDeclaration(statement) || (ts.isExpressionStatement(statement) && argument(statement.expression, 0)),
  );
  return accepted ? printed : undefined;
}

export interface Site {
  readonly kind: "number" | "operator" | "print";
  readonly start: number;
  readonly end: number;
  readonly index: number;
  readonly instruction: number;
}

// No escape, line break, delimiter or change of encoding. Offsets are UTF-16.
function plain(value: string) {
  if (!value.length || value.length > 1024) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 32 || c > 126 || c === 34 || c === 39 || c === 92) return false;
  }
  return true;
}

export function bindOutputTexts(
  tokens: readonly ts.StringLiteral[],
  body: IrFunction,
  index: number,
  source: ts.SourceFile,
  sites: Site[],
) {
  if (!tokens.length) return true;
  const outputs = outputTexts(body);
  const seen = new Set<string>();
  for (const token of tokens) {
    const start = token.getStart(source) + 1,
      end = token.end - 1;
    const value = source.text.slice(start, end);
    if (!plain(value) || seen.has(value) || value !== token.text) return false;
    const matches = outputs.filter((op) => op.literal.value === value);
    if (matches.length !== 1) return false;
    seen.add(value);
    sites.push({ start, end, index, instruction: matches[0]!.position, kind: "print" });
  }
  return true;
}

export function updateText(site: Site, previous: string, current: string, functions?: IrFunction[]) {
  const { start, end, index, instruction } = site;
  const value = current.slice(start, end);
  if (!plain(value)) return false;
  if (!functions) return true;
  const fn = functions[index]!;
  const literal = fn.blocks[0]!.instrs[instruction];
  if (literal?.kind !== "string.const" || literal.value !== previous.slice(start, end)) return false;
  if (literal.value !== value) functions[index] = withText(fn, { literal, position: instruction }, value);
  return true;
}

function operation(token: string | undefined) {
  switch (token) {
    case "+":
      return "f64.add";
    case "-":
      return "f64.sub";
    case "*":
      return "f64.mul";
    case "/":
      return "f64.div";
  }
}

// The producer emits a binary instruction after both operands, including call arguments.
export function bindArithmetic(body: IrFunction, index: number, root: ts.Node, source: ts.SourceFile, sites: Site[]) {
  const tokens: (ts.NumericLiteral | ts.BinaryOperatorToken)[] = [];
  function visit(node: ts.Node) {
    if (ts.isNumericLiteral(node)) tokens.push(node);
    else {
      ts.forEachChild(node, visit);
      if (ts.isBinaryExpression(node)) tokens.push(node.operatorToken);
    }
  }
  if (ts.isSourceFile(root)) {
    for (const statement of root.statements) if (ts.isVariableStatement(statement)) visit(statement);
  } else visit(root);
  let next = 0;
  for (const [instruction, op] of body.blocks[0]!.instrs.entries()) {
    if (op.kind !== "binary" && (op.kind !== "const" || op.value.kind !== "f64")) continue;
    const token = tokens[next++];
    if (!token) return false;
    const start = token.getStart(source);
    const spelling = source.text.slice(start, token.end);
    if (op.kind === "binary") {
      if (ts.isNumericLiteral(token) || operation(spelling) !== op.op) return false;
      sites.push({ start, end: token.end, index, instruction, kind: "operator" });
    } else {
      if (!ts.isNumericLiteral(token) || op.value.kind !== "f64" || !Object.is(Number(token.text), op.value.value))
        return false;
      if (op.value.value <= 2147483647 && /^[1-9][0-9]*$/.test(spelling))
        sites.push({ start, end: token.end, index, instruction, kind: "number" });
    }
  }
  return next === tokens.length;
}

// With unchanged operands and delimiters, infix and postorder together identify the
// tree. Check every token, even unchanged ones. A slash can start a comment, and a
// new precedence can move an unchanged addition across a multiplication.
function sameGrouping(source: ts.SourceFile, sites: readonly Site[]) {
  const operators = new Map<number, Site>();
  for (const site of sites) if (site.kind === "operator") operators.set(site.start, site);
  let last: Site | undefined;
  function mismatch(node: ts.Node): boolean {
    if (node.flags & ts.NodeFlags.ThisNodeHasError || ts.forEachChild(node, mismatch)) return true;
    if (!ts.isBinaryExpression(node)) return false;
    const token = node.operatorToken;
    const site = operators.get(token.end - 1);
    if (
      !site ||
      token.getStart(source) !== site.start ||
      (last?.index === site.index && last.instruction >= site.instruction)
    )
      return true;
    operators.delete(site.start);
    last = site;
    return false;
  }
  return !mismatch(source) && !operators.size;
}

interface FileSites {
  readonly name: string;
  readonly text: string;
  readonly sites: readonly Site[];
}

// Compare every gap between editable tokens. Only digits may change width.
// The supplied function list is private to this tentative revision.
export function updateNumericSites<T extends FileSites>(
  file: T,
  input: string | ts.SourceFile,
  functions?: IrFunction[],
) {
  const text = typeof input === "string" ? input : input.text;
  const sites: Site[] = [];
  let old = 0,
    offset = 0,
    changedOperator = false;
  let edited: { index: number; instrs: IrInstr[] } | undefined;
  for (const site of file.sites) {
    const { start, end, index, instruction } = site;
    if (!text.startsWith(file.text.slice(old, start), offset)) return;
    offset += start - old;
    old = end;
    if (site.kind === "print") {
      if (offset !== start || !updateText(site, file.text, text, functions)) return;
      sites.push(site);
      offset = end;
      continue;
    }
    const begin = offset;
    let value: number | ReturnType<typeof operation>;
    if (site.kind === "operator") {
      value = operation(text[offset++]);
      if (!value) return;
      changedOperator ||= text[begin] !== file.text[start];
    } else {
      while (text.charCodeAt(offset) >= 48 && text.charCodeAt(offset) <= 57) offset++;
      if (offset === begin || text[begin] === "0" || offset - begin > 10) return;
      value = Number(text.slice(begin, offset));
      if (value > 2147483647) return;
    }
    sites.push(start === begin && end === offset ? site : { ...site, start: begin, end: offset });
    if (!functions || text.slice(begin, offset) === file.text.slice(start, end)) continue;
    if (edited?.index !== index) {
      const fn = functions[index]!;
      const block = fn.blocks[0]!;
      edited = { index, instrs: block.instrs.slice() };
      functions[index] = { ...fn, blocks: [{ ...block, instrs: edited.instrs }] };
    }
    const op = edited.instrs[instruction]!;
    if (typeof value === "number") {
      if (op.kind !== "const" || op.value.kind !== "f64") return;
      edited.instrs[instruction] = { ...op, value: { kind: "f64", value } };
    } else {
      if (op.kind !== "binary" || op.op !== operation(file.text[start])) return;
      edited.instrs[instruction] = { ...op, op: value };
    }
  }
  if (text.slice(offset) !== file.text.slice(old)) return;
  if (changedOperator) {
    // Only the pre-erasure command check runs before the current parse exists.
    const source =
      typeof input === "string"
        ? ts.createSourceFile(file.name, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
        : input;
    if (!sameGrouping(source, sites)) return;
  }
  return { ...file, text, sites };
}
