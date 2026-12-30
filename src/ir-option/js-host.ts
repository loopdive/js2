// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { STARTUP_STATEMENT } from "../value-bridge-handles.js";
import { ts } from "../ts-api.js";
import { OPERAND, type HostProgram, type HostStep, type JsOperation } from "../shared/contracts/js-host.js";
import type { JavaScriptProgram } from "./javascript-program.js";

const reserved = new Set([
  "console",
  "document",
  "Error",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "eval",
  "arguments",
]);
const operators = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
]);

/** Only arithmetic on numbers. The normal IR compiler evaluates every argument. */
function numeric(e: ts.Expression, functions: ReadonlyMap<string, number>, params: ReadonlySet<string>): boolean {
  if (ts.isNumericLiteral(e)) return true;
  if (ts.isIdentifier(e)) return params.has(e.text);
  if (ts.isParenthesizedExpression(e)) return numeric(e.expression, functions, params);
  if (ts.isPrefixUnaryExpression(e))
    return (
      (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken) &&
      numeric(e.operand, functions, params)
    );
  if (ts.isBinaryExpression(e))
    return (
      operators.has(e.operatorToken.kind) && numeric(e.left, functions, params) && numeric(e.right, functions, params)
    );
  return (
    ts.isCallExpression(e) &&
    !ts.isOptionalChain(e) &&
    ts.isIdentifier(e.expression) &&
    !params.has(e.expression.text) &&
    functions.get(e.expression.text) === e.arguments.length &&
    e.arguments.every((a) => numeric(a, functions, params))
  );
}

function helper(fn: ts.FunctionDeclaration, functions: Map<string, number>) {
  if (
    !fn.name ||
    fn.modifiers?.length ||
    fn.asteriskToken ||
    reserved.has(fn.name.text) ||
    functions.has(fn.name.text) ||
    fn.body?.statements.length !== 1
  )
    return false;
  const params = new Set<string>();
  for (const p of fn.parameters) {
    if (
      !ts.isIdentifier(p.name) ||
      p.initializer ||
      p.dotDotDotToken ||
      params.has(p.name.text) ||
      reserved.has(p.name.text)
    )
      return false;
    params.add(p.name.text);
  }
  const s = fn.body.statements[0]!;
  if (!ts.isReturnStatement(s) || !s.expression || !numeric(s.expression, functions, params)) return false;
  functions.set(fn.name.text, params.size);
  return true;
}

const string = (e?: ts.Expression) =>
  e && ts.isStringLiteralLike(e) && !/[\uD800-\uDFFF]/u.test(e.text) ? { literal: e.text } : undefined;
function property(e: ts.Expression, name: string) {
  return ts.isPropertyAccessExpression(e) && !ts.isOptionalChain(e) && e.name.text === name ? e.expression : undefined;
}
const named = (e: ts.Expression | undefined, name: string) => !!e && ts.isIdentifier(e) && e.text === name;

function receiver(e: ts.Expression, nodes: ReadonlyMap<string, number>): HostStep | undefined {
  if (ts.isIdentifier(e) && nodes.has(e.text)) return [{ read: nodes.get(e.text)! }];
  if (named(property(e, "body"), "document")) return ["Page_body"];
  if (!ts.isCallExpression(e) || ts.isOptionalChain(e) || e.arguments.length !== 1) return;
  const arg = string(e.arguments[0]);
  if (!arg) return;
  if (named(property(e.expression, "createElement"), "document")) return [arg, "Page_createElement"];
  if (named(property(e.expression, "getElementById"), "document")) return [arg, "Page_getElementById"];
  if (named(property(e.expression, "querySelector"), "document")) return [arg, "Page_querySelector"];
}

const errors = new Map<string, JsOperation>([
  ["Error", "Throw_Error"],
  ["TypeError", "Throw_TypeError"],
  ["RangeError", "Throw_RangeError"],
  ["SyntaxError", "Throw_SyntaxError"],
]);

function operation(
  s: ts.Statement,
  functions: ReadonlyMap<string, number>,
  nodes: Map<string, number>,
): { step: HostStep; value?: string } | undefined {
  if (
    ts.isVariableStatement(s) &&
    !s.modifiers?.length &&
    s.declarationList.flags & ts.NodeFlags.Const &&
    !(s.declarationList.flags & ts.NodeFlags.Using) &&
    s.declarationList.declarations.length === 1
  ) {
    const d = s.declarationList.declarations[0]!;
    if (
      !ts.isIdentifier(d.name) ||
      !d.initializer ||
      reserved.has(d.name.text) ||
      nodes.has(d.name.text) ||
      functions.has(d.name.text)
    )
      return;
    const init = receiver(d.initializer, nodes);
    if (!init) return;
    const save = nodes.size;
    nodes.set(d.name.text, save);
    return { step: [...init, { save }] };
  }
  if (ts.isThrowStatement(s)) {
    const e = s.expression;
    if (!ts.isNewExpression(e) || !ts.isIdentifier(e.expression) || e.arguments?.length !== 1) return;
    const raise = errors.get(e.expression.text);
    const message = string(e.arguments[0]);
    if (raise && message) return { step: [message, raise] };
    return;
  }
  if (!ts.isExpressionStatement(s)) return;
  const e = s.expression;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const base = property(e.left, "textContent");
    const node = base && receiver(base, nodes);
    const text = string(e.right);
    if (node && text) return { step: [...node, text, "Page_setText"] };
    return;
  }
  if (!ts.isCallExpression(e) || ts.isOptionalChain(e) || e.arguments.length !== 1) return;
  const arg = e.arguments[0]!;
  const parent = property(e.expression, "appendChild");
  if (parent) {
    const target = receiver(parent, nodes);
    const child = receiver(arg, nodes);
    if (target && child) return { step: [...target, ...child, "Page_appendChild"] };
    return;
  }
  if (!named(property(e.expression, "log"), "console")) return;
  const text = string(arg);
  if (text) return { step: [text, "Console_logText"] };
  const base = property(arg, "textContent");
  const node = base && receiver(base, nodes);
  if (node) return { step: [...node, "Page_getText", "Console_logText"] };
  if (numeric(arg, functions, new Set())) return { step: ["Console_logNumber"], value: arg.getText() };
}

/** Prove the entire script before editing it. No writable bindings, dynamic
 * lookup, callbacks, handlers, or other code can replace a host operation. */
export function joinJsHost(js: JavaScriptProgram): HostProgram | undefined {
  const input = js.files[js.entry];
  if (!input || Object.keys(js.files).length !== 1 || !/console|document|throw/.test(input)) return;
  // Type erasure appends this private statement to declaration-only modules.
  const text = input.endsWith(STARTUP_STATEMENT) ? input.slice(0, -STARTUP_STATEMENT.length) : input;
  const source = ts.createSourceFile(js.entry, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const only = source.statements.length === 1 ? source.statements[0] : undefined;
  const procedure =
    only &&
    ts.isFunctionDeclaration(only) &&
    only.body &&
    only.name &&
    !only.asteriskToken &&
    !only.parameters.length &&
    only.modifiers?.length === 1 &&
    only.modifiers[0]!.kind === ts.SyntaxKind.ExportKeyword &&
    !reserved.has(only.name.text) &&
    !only.name.text.startsWith("__")
      ? only
      : undefined;
  const functions = new Map<string, number>();
  const nodes = new Map<string, number>();
  const operands: string[] = [];
  const steps: HostStep[] = [];
  for (const s of procedure?.body?.statements ?? source.statements) {
    if (ts.isFunctionDeclaration(s)) {
      if (!s.name || nodes.has(s.name.text) || s.name.text === procedure?.name?.text || !helper(s, functions)) return;
      operands.push(s.getText());
      continue;
    }
    const op = operation(s, functions, nodes);
    if (!op) return;
    const operand = OPERAND + steps.length;
    steps.push(op.value === undefined ? op.step : [{ operand }, ...op.step]);
    if (op.value !== undefined) operands.push("export function " + operand + "(){return +(" + op.value + ");}");
  }
  if (!steps.length) return;
  // Only the pure computations enter the ordinary IR as private numeric functions.
  // The linker consumes their temporary exports when it inserts the calls.
  js.files[js.entry] = operands.join("\n") + "\nexport {};\n";
  return { steps, procedure: procedure?.name?.text };
}
