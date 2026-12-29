// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import { EXCHANGE_CALL, PAGE_LIBRARY } from "../shared/contracts/page-abi.js";
import { combinedCreate, type DomAction, type DirectDom, type DynamicWrite } from "../shared/contracts/direct-dom.js";
import type { JavaScriptProgram } from "./javascript-program.js";
import type { PageUse } from "./page-program.js";
import { editText, type TextEdit } from "./edited-text.js";

const local = (s: ts.Statement | undefined) => {
  if (
    !s ||
    !ts.isVariableStatement(s) ||
    !(s.declarationList.flags & ts.NodeFlags.Const) ||
    s.declarationList.declarations.length !== 1
  )
    return;
  const d = s.declarationList.declarations[0]!;
  if (ts.isIdentifier(d.name) && d.initializer) return { name: d.name.text, init: d.initializer };
};
const member = (e: ts.Expression, receiver: string, key: string) =>
  ts.isPropertyAccessExpression(e) &&
  !ts.isOptionalChain(e) &&
  ts.isIdentifier(e.expression) &&
  e.expression.text === receiver &&
  e.name.text === key;
const args = (e: ts.Expression, receiver: string, key: string, n: number) => {
  if (
    !ts.isCallExpression(e) ||
    ts.isOptionalChain(e) ||
    !member(e.expression, receiver, key) ||
    e.arguments.length !== n
  )
    return;
  const values: string[] = [];
  for (const a of e.arguments) {
    if (!ts.isStringLiteralLike(a) || /[\uD800-\uDFFF]/u.test(a.text)) return;
    values.push(a.text);
  }
  return values;
};

const identifier = (e: ts.Node, name: string) => ts.isIdentifier(e) && e.text === name;

/** An induction variable used only by the loop itself. No initializer, test or update may have side effects. */
function repetitions(loop: ts.ForStatement) {
  const { initializer: init, condition: test, incrementor: step } = loop;
  if (
    !init ||
    !ts.isVariableDeclarationList(init) ||
    !(init.flags & ts.NodeFlags.Let) ||
    init.declarations.length !== 1 ||
    !test ||
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !ts.isNumericLiteral(test.right) ||
    !step
  )
    return;
  const d = init.declarations[0]!;
  if (
    !ts.isIdentifier(d.name) ||
    !d.initializer ||
    !ts.isNumericLiteral(d.initializer) ||
    !identifier(test.left, d.name.text)
  )
    return;
  const name = d.name.text;
  if (name === "document") return;
  if (ts.isPrefixUnaryExpression(step) || ts.isPostfixUnaryExpression(step)) {
    if (step.operator !== ts.SyntaxKind.PlusPlusToken || !identifier(step.operand, name)) return;
  } else if (
    !ts.isBinaryExpression(step) ||
    step.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !identifier(step.left, name) ||
    !ts.isBinaryExpression(step.right) ||
    step.right.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
    !identifier(step.right.left, name) ||
    !ts.isNumericLiteral(step.right.right) ||
    Number(step.right.right.text) !== 1
  )
    return;
  const lo = Number(d.initializer.text),
    hi = Number(test.right.text);
  if (Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && hi > lo && hi - lo <= 0x7fffffff) return hi - lo;
}

/** Keep a fresh parent in an externref local across a closed series of appends.
 * Reject any other use of the parent or child, including capture and a used append result. */
function appendSeries(
  stmts: readonly ts.Statement[],
  start: number,
  parent: string,
  ids: Map<string, ts.Identifier[]>,
) {
  const first = stmts[start];
  if (!first) return;
  const loop = ts.isForStatement(first) ? first : undefined;
  const count = loop ? repetitions(loop) : 1;
  if (!count) return;
  if (loop && (!ts.isBlock(loop.statement) || loop.statement.statements.length !== 2)) return;
  const [make, append] = loop && ts.isBlock(loop.statement) ? loop.statement.statements : stmts.slice(start, start + 2);
  const child = local(make);
  if (
    !child ||
    child.name === "document" ||
    !append ||
    !ts.isExpressionStatement(append) ||
    ids.get(child.name)?.length !== 2
  )
    return;
  const tag = args(child.init, "document", "createElement", 1)?.[0];
  const e = append.expression;
  if (
    tag === undefined ||
    !ts.isCallExpression(e) ||
    ts.isOptionalChain(e) ||
    !member(e.expression, parent, "appendChild") ||
    e.arguments.length !== 1 ||
    !identifier(e.arguments[0]!, child.name)
  )
    return;
  return { action: { tag, count }, consumed: loop ? 1 : 2 };
}

/** Only move selection of primitive operands ahead of creation. Never move a
 * call, a property access or coercion that could observe one of the writes. */
function dynamicWrites(
  statement: ts.VariableStatement,
  stmts: readonly ts.Statement[],
  start: number,
  name: string,
  ids: Map<string, ts.Identifier[]>,
  page: NonNullable<PageUse["joined"]>,
  buffered: boolean,
) {
  const scope = statement.parent.parent;
  const loop =
    ts.isForStatement(scope) && scope.statement === statement.parent && repetitions(scope) ? scope : undefined;
  const init = loop?.initializer;
  const decl = init && ts.isVariableDeclarationList(init) ? init.declarations[0] : undefined;
  const counter = decl && ts.isIdentifier(decl.name) ? decl.name.text : undefined;
  const fn = ts.findAncestor(statement, ts.isFunctionLike);
  const params = fn?.parameters.filter((p) => ts.isIdentifier(p.name)).map((p) => p.name.getText()) ?? [];
  const writes: DynamicWrite[] = [];
  const conditions: string[] = [];
  let indexed = false,
    refs = 0;
  const literal = (e: ts.Expression) =>
    ts.isStringLiteralLike(e) && !/[\uD800-\uDFFF]/u.test(e.text) ? e.text : undefined;
  function pure(e: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(e)) return pure(e.expression);
    if (ts.isIdentifier(e)) return e.text === counter;
    if (ts.isNumericLiteral(e)) return true;
    return (
      ts.isBinaryExpression(e) &&
      [
        ts.SyntaxKind.AmpersandToken,
        ts.SyntaxKind.BarToken,
        ts.SyntaxKind.PercentToken,
        ts.SyntaxKind.CaretToken,
        ts.SyntaxKind.GreaterThanToken,
        ts.SyntaxKind.LessThanToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(e.operatorToken.kind) &&
      pure(e.left) &&
      pure(e.right)
    );
  }
  const paramRefs = new Map<string, number>();
  const condition = (e: ts.Expression) => {
    if (ts.isIdentifier(e) && params.includes(e.text)) {
      paramRefs.set(e.text, (paramRefs.get(e.text) ?? 0) + 1);
    } else if (!pure(e)) return 0;
    conditions.push(e.getText());
    return conditions.length;
  };
  function write(key: string | undefined, v: ts.Expression, guard: number): boolean {
    if (ts.isConditionalExpression(v) && !guard) {
      const n = condition(v.condition);
      return !!n && write(key, v.whenTrue, n) && write(key, v.whenFalse, -n);
    }
    let value = literal(v);
    const index = value === undefined;
    if (index) {
      if (!counter) return false;
      if (
        ts.isTemplateExpression(v) &&
        v.templateSpans.length === 1 &&
        identifier(v.templateSpans[0]!.expression, counter) &&
        v.templateSpans[0]!.literal.text === ""
      )
        value = v.head.text;
      else if (
        ts.isBinaryExpression(v) &&
        v.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        identifier(v.right, counter)
      )
        value = literal(v.left);
      else if (
        ts.isCallExpression(v) &&
        !ts.isOptionalChain(v) &&
        identifier(v.expression, "String") &&
        v.arguments.length === 1 &&
        identifier(v.arguments[0]!, counter) &&
        ids.get("String")?.length === 1
      )
        value = "";
      if (value === undefined || /[\uD800-\uDFFF]/u.test(value)) return false;
      indexed = true;
    }
    if (value === undefined) return false;
    writes.push({ guard, key, value, index });
    return true;
  }
  function action(s: ts.Statement, guard = 0): boolean {
    if (ts.isBlock(s)) return guard !== 0 && s.statements.every((x) => action(x, guard));
    if (!guard && ts.isIfStatement(s)) {
      const n = condition(s.expression);
      return !!n && action(s.thenStatement, n) && (!s.elseStatement || action(s.elseStatement, -n));
    }
    if (!ts.isExpressionStatement(s)) return false;
    const e = s.expression;
    refs++;
    if (
      ts.isCallExpression(e) &&
      !ts.isOptionalChain(e) &&
      member(e.expression, name, "setAttribute") &&
      e.arguments.length === 2 &&
      page.members.get("setAttribute") === "method"
    ) {
      const key = literal(e.arguments[0]!);
      return key !== undefined && write(key, e.arguments[1]!, guard);
    }
    return (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      member(e.left, name, "textContent") &&
      page.members.get("textContent") === "property" &&
      write(undefined, e.right, guard)
    );
  }
  let end = start;
  while (end < stmts.length) {
    const s = stmts[end]!;
    if (!ts.isIfStatement(s) && !ts.isExpressionStatement(s)) break;
    if (ts.isIfStatement(s) && ts.isReturnStatement(s.thenStatement)) break;
    if (!action(s)) return;
    end++;
  }
  if (!writes.length || writes.length > 60 || conditions.length > 20 || (!indexed && !conditions.length)) return;
  // No mutable/captured binding may have changed between the tests. The
  // integer counter fits exactly alongside up to twenty choice bits in f64.
  for (const [id, n] of paramRefs) if (ids.get(id)?.length !== n + 1) return;
  let span: { first: number; last: number } | undefined;
  if (counter && loop) {
    if (stmts[0] !== statement || start !== 1 || !decl?.initializer || !ts.isNumericLiteral(decl.initializer)) return;
    const first = Number(decl.initializer.text);
    const last = first + repetitions(loop)! - 1;
    if (last > 0xffffffff) return;
    for (const id of ids.get(counter) ?? []) {
      const tail = stmts[end];
      if (
        tail &&
        ts.isIfStatement(tail) &&
        ts.isReturnStatement(tail.thenStatement) &&
        id.getStart() >= tail.expression.getStart() &&
        id.end <= tail.expression.end &&
        pure(tail.expression)
      )
        continue;
      if (id.getStart() < loop.getStart() || id.getStart() >= stmts[end - 1]!.end) return;
    }
    if (buffered && end === stmts.length && !paramRefs.size && first < last) span = { first, last };
  }
  const bits = conditions.length;
  const units = conditions.map((test, i) => "((" + test + ")?" + 2 ** i + ":0)");
  if (indexed || span) units.push("(" + counter + "*" + 2 ** bits + ")");
  return { dynamic: { buffered, writes, bits, loop: span }, argument: units.join("+"), refs, end };
}

/** Specialize a closed sequence of calls on a fresh element. Only collapse
 * literal counted loops containing nothing but the sequence. Unknown uses keep the page library. */
export function joinDirectDom(
  js: JavaScriptProgram,
  page: NonNullable<PageUse["joined"]>,
  batching: boolean,
  useBuffer: boolean,
): DirectDom | undefined {
  if (
    page.globals.size !== 1 ||
    !page.globals.has("document") ||
    page.files.size !== 1 ||
    page.replaced.size ||
    page.mirrored.size ||
    page.members.get("createElement") !== "method"
  )
    return;
  const file = js.nameOf([...page.files.keys()][0]!);
  const text = js.files[file];
  if (
    !text ||
    Object.entries(js.files).some(
      ([path, body]) => path !== file && /\b(?:eval|globalThis|document|Function|__js2b_directDomStep)\b/.test(body),
    )
  )
    return;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ids = new Map<string, ts.Identifier[]>();
  const call = "__js2b_directDomStep";
  let unsafe = false;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const list = ids.get(node.text) ?? [];
      list.push(node);
      ids.set(node.text, list);
      if (node.text === "Function" || node.text === "eval" || node.text === call || node.text === "globalThis")
        unsafe = true;
    }
    if (ts.isTryStatement(node) || ts.isWithStatement(node)) unsafe = true;
    ts.forEachChild(node, visit);
  };
  visit(source);
  const documents = ids.get("document");
  if (unsafe || !documents || documents.length > 2) return;
  const statement = ts.findAncestor(documents[0]!, ts.isVariableStatement);
  if (!statement || !ts.isBlock(statement.parent)) return;
  const element = local(statement);
  if (!element || element.name === "document") return;
  const create = args(element.init, "document", "createElement", 1);
  if (!create) return;
  const stmts = statement.parent.statements;
  let index = stmts.indexOf(statement) + 1;
  const selected =
    documents.length === 1
      ? dynamicWrites(statement, stmts, index, element.name, ids, page, batching && useBuffer)
      : undefined;
  if (selected) index = selected.end;
  const writes: DomAction[] = [];
  for (; !selected && index < stmts.length; index++) {
    const stmt = stmts[index]!;
    if (!ts.isExpressionStatement(stmt)) break;
    const e = stmt.expression;
    const set = args(e, element.name, "setAttribute", 2);
    if (set && page.members.get("setAttribute") === "method")
      writes.push({ member: "setAttribute", args: [set[0]!, set[1]!] });
    else if (
      ts.isBinaryExpression(e) &&
      (e.operatorToken.kind === ts.SyntaxKind.EqualsToken || e.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) &&
      member(e.left, element.name, "textContent") &&
      ts.isStringLiteralLike(e.right) &&
      !/[\uD800-\uDFFF]/u.test(e.right.text) &&
      page.members.get("textContent") === "property"
    )
      writes.push({
        member: "textContent",
        append: e.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken,
        args: [e.right.text],
      });
    else break;
  }
  const children = documents.length === 2 ? appendSeries(stmts, index, element.name, ids) : undefined;
  if (documents.length === 2 && (!children || page.members.get("appendChild") !== "method")) return;
  index += children?.consumed ?? 0;
  const result = local(stmts[index]);
  const read = result && args(result.init, element.name, "getAttribute", 1)?.[0];
  if (
    ids.get(element.name)?.length !==
    1 + (selected?.refs ?? writes.length) + Number(!!children) + Number(read !== undefined)
  )
    return;
  const invoke = call + "(" + (selected?.argument ?? "") + ");";
  let replacement = invoke;
  const edits: TextEdit[] = [];
  if (read !== undefined && result) {
    if (page.members.get("getAttribute") !== "method") return;
    // Only a null check guarding a length read can observe the returned string.
    const test = stmts[index + 1];
    if (!test || !ts.isIfStatement(test) || ids.get(result.name)?.length !== 3) return;
    const condition = test.expression;
    if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
      return;
    const { left, right } = condition;
    if (
      !ts.isBinaryExpression(left) ||
      left.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      !ts.isIdentifier(left.left) ||
      left.left.text !== result.name ||
      left.right.kind !== ts.SyntaxKind.NullKeyword ||
      !ts.isBinaryExpression(right) ||
      (right.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        right.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      !member(right.left, result.name, "length")
    )
      return;
    replacement = "const " + result.name + " = " + invoke;
    edits.push(
      [left.getStart(), left.end, result.name + " >= 0"],
      [right.left.getStart(), right.left.end, result.name],
    );
    index++;
  }
  const plan: DirectDom = {
    batching,
    dynamic: selected?.dynamic,
    tag: create[0]!,
    writes,
    read,
    children: children?.action,
  };
  const loop = statement.parent.parent;
  const repeat =
    read === undefined &&
    stmts[0] === statement &&
    index === stmts.length &&
    ts.isForStatement(loop) &&
    loop.statement === statement.parent &&
    combinedCreate(plan)
      ? repetitions(loop)
      : undefined;
  if (repeat) edits.unshift([loop.getStart(), loop.end, "{" + replacement + "}"]);
  else edits.unshift([statement.getStart(), stmts[index - 1]!.end, replacement]);
  js.files[file] = editText(text, edits).text + "\nimport { " + call + ' } from "' + PAGE_LIBRARY + '";\n';
  js.files[PAGE_LIBRARY] =
    "function " +
    EXCHANGE_CALL +
    "(x) { return x; }\nexport function " +
    call +
    (selected ? "(value){return " + EXCHANGE_CALL + "(+value);}" : "(){return " + EXCHANGE_CALL + "(0);}");
  return repeat ? { ...plan, repeat } : plan;
}
