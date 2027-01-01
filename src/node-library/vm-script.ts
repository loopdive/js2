// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { realmConstructorId, realmGlobalMayHold } from "../ir/program/builtin-prototype-keys.js";
import { REALM_CODE, REALM_CODE_STOP } from "../ir/program/dynamic-realm-code.js";
import { ts } from "../ts-api.js";
import { resolvesToSourceBinding } from "../ir/analysis/ast-scope.js";
import { freeNames } from "../ir/realm/realm-script-names.js";
import { isDeleteOperand, isStoreTarget, skipOuterExpressions } from "../shared/binding-writes.js";
import { hasUseStrictPrologue } from "../shared/is-strict-function.js";
import { takenMember } from "./module-names.js";

/** A value expression whose only references are to the new realm's intrinsics.
 * No function literals, this, calls, computed property names or caller bindings. */
function closedValue(node: ts.Expression, constructors: boolean): boolean {
  const expr = skipOuterExpressions(node);
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) || ts.isBigIntLiteral(expr)) return true;
  if (ts.isObjectLiteralExpression(expr))
    return expr.properties.every(
      (part) =>
        ts.isPropertyAssignment(part) &&
        !ts.isComputedPropertyName(part.name) &&
        closedValue(part.initializer, constructors),
    );
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.every((element) => closedValue(element, constructors));
  if (ts.isPropertyAccessExpression(expr)) return !expr.questionDotToken && closedValue(expr.expression, constructors);
  if (constructors && ts.isNewExpression(expr)) {
    const callee = expr.expression;
    return (
      ts.isIdentifier(callee) &&
      realmConstructorId(callee.text) !== undefined &&
      callee.text !== "Function" &&
      (expr.arguments ?? []).every((arg) => closedValue(arg, true))
    );
  }
  return (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  );
}

/** Globals that a static script can read in the new realm. */
const intrinsic = (key: string) =>
  realmConstructorId(key) !== undefined || ["Infinity", "NaN", "undefined", "Math", "JSON", "Reflect"].includes(key);

/** A statically named property of the Script's global, never the caller's this. */
function globalProperty(expr: ts.Expression): string | undefined {
  if (!ts.isPropertyAccessExpression(expr) && !ts.isElementAccessExpression(expr)) return;
  if (skipOuterExpressions(expr.expression).kind !== ts.SyntaxKind.ThisKeyword || expr.questionDotToken) return;
  if (ts.isPropertyAccessExpression(expr)) return ts.isIdentifier(expr.name) ? expr.name.text : undefined;
  if (ts.isStringLiteralLike(expr.argumentExpression)) return expr.argumentExpression.text;
}

function destination(left: ts.Expression): string | undefined {
  const target = skipOuterExpressions(left);
  if (ts.isIdentifier(target)) return realmGlobalMayHold(target.text) ? undefined : target.text;
  const key = globalProperty(target);
  if (key !== undefined && (!realmGlobalMayHold(key) || realmConstructorId(key) !== undefined)) return key;
}

/** A terminal global assignment has the RHS as its completion value, even
 * when an ordinary read-only property ignores this non-strict write. */
function singleValue(file: ts.SourceFile, explicit: boolean): string | undefined {
  const [statement] = file.statements;
  if (file.statements.length !== 1 || !statement || !ts.isExpressionStatement(statement)) return;
  const expr = skipOuterExpressions(statement.expression);
  const assignment = explicit && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  const key = assignment ? destination(expr.left) : undefined;
  if (assignment && key === undefined) return;
  const right = assignment ? skipOuterExpressions(expr.right) : expr;
  const name = explicit ? (ts.isIdentifier(right) ? right.text : globalProperty(right)) : undefined;
  let value: string;
  if (name !== undefined) {
    const property = JSON.stringify(name);
    if (!intrinsic(name)) {
      if (assignment || realmGlobalMayHold(name)) return;
      return `if (!(${property} in sandbox)) return ${REALM_CODE_STOP}; return sandbox[${property}];`;
    }
    // A sandbox may shadow a constructor even with undefined. A literal
    // realm.eval lets the compiler include the intrinsic in that realm.
    value = `${property} in sandbox ? sandbox[${property}] : realm.eval(${JSON.stringify(`(${name})`)})`;
  } else {
    if (!closedValue(right, !explicit)) return;
    value = `realm.eval(${JSON.stringify(`(${right.getText(file)})`)})`;
  }
  const write = key === undefined ? "" : `setGlobal(sandbox, ${JSON.stringify(key)}, value);`;
  // The dispatcher is otherwise reachable only from the IR runtime, after module shaking.
  return `if (typeof ${REALM_CODE} !== "function") return ${REALM_CODE_STOP};
    const value = ${value}; ${write} return value;`;
}

/** A fresh object with data properties has no alias in the caller. Its input bindings
 * may be captured by nested functions, but a write would need a global environment. */
function inputsOf(sandbox: ts.Expression): Set<string> | undefined {
  const object = skipOuterExpressions(sandbox);
  if (!ts.isObjectLiteralExpression(object)) return;
  const names = new Set<string>();
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return;
    const name = takenMember(property);
    if (!name || name === "__proto__") return;
    names.add(name);
  }
  return names;
}

function changesScope(node: ts.Node): boolean {
  return (
    node.kind === ts.SyntaxKind.ThisKeyword ||
    node.kind === ts.SyntaxKind.ImportKeyword ||
    ts.isMetaProperty(node) ||
    ts.isWithStatement(node) ||
    ts.isTaggedTemplateExpression(node) ||
    (ts.isIdentifier(node) && ["eval", "arguments", "globalThis", "Function"].includes(node.text)) ||
    ts.forEachChild(node, changesScope) === true
  );
}

function scriptInputs(file: ts.SourceFile, available: Set<string>): string[] | undefined {
  const inputs = new Set<string>();
  for (const name of freeNames(file)) {
    if (resolvesToSourceBinding(name)) continue;
    if (isStoreTarget(name) || isDeleteOperand(name)) return;
    const key = name.text;
    if (intrinsic(key)) {
      if (available.has(key)) return;
    } else if (available.has(key)) inputs.add(key);
    else return;
  }
  return [...inputs];
}

const isLexical = (statement: ts.Statement): boolean =>
  ts.isVariableStatement(statement) &&
  (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0 &&
  statement.declarationList.declarations.every(({ name }) => ts.isIdentifier(name));

/** Keep the last value (or throw) of a sequence of expressions and lexical declarations. */
function scriptBody(file: ts.SourceFile): string | undefined {
  const last = file.statements.at(-1);
  if (!last) return "";
  if (
    !file.statements.every(
      (statement) =>
        ts.isExpressionStatement(statement) ||
        isLexical(statement) ||
        (statement === last && ts.isThrowStatement(statement)),
    )
  )
    return;
  if (ts.isThrowStatement(last) || file.statements.every(isLexical)) return file.text;
  // A trailing declaration can propagate a preceding expression's value.
  if (!ts.isExpressionStatement(last)) return;
  return `${file.text.slice(0, last.getStart(file))}\nreturn (${last.expression.getText(file)}\n);`;
}

/** In an existing context a read must see the preceding writes, even through
 * accessors. Keep the order and allocation of array literals in the realm.
 * Only literal operands and statically named sandbox bindings cross the boundary. */
function operand(node: ts.Expression, file: ts.SourceFile): string | undefined {
  const expr = skipOuterExpressions(node);
  if (closedValue(expr, false)) return expr.getText(file);
  if (ts.isIdentifier(expr) && !realmGlobalMayHold(expr.text)) return `read(${JSON.stringify(expr.text)})`;
  if (ts.isArrayLiteralExpression(expr)) {
    const elements = expr.elements.map((element) => operand(element, file));
    if (elements.every((text) => text !== undefined)) return `[${elements.join(",")}]`;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const target = skipOuterExpressions(expr.left);
    const value = operand(expr.right, file);
    if (value && ts.isIdentifier(target) && !realmGlobalMayHold(target.text))
      return `write(${JSON.stringify(target.text)}, ${value})`;
  }
}

/** No lexical bindings copied from a reusable sandbox or from the caller. */
export function contextExecution(file: ts.SourceFile): string | undefined {
  const [first] = file.statements;
  if (file.statements.length === 1 && first && ts.isExpressionStatement(first) && closedValue(first.expression, false))
    return singleValue(file, true);
  const lines: string[] = [];
  const strict = hasUseStrictPrologue(file.statements);
  for (const statement of file.statements) {
    if (ts.isEmptyStatement(statement)) continue;
    if (!ts.isExpressionStatement(statement)) return;
    const value = operand(statement.expression, file);
    if (!value) return;
    lines.push(value);
  }
  const result = lines.pop() ?? "undefined";
  // A read of an absent name and a failed strict write throw in the Script's
  // realm. An accessor's own exception passes through unchanged.
  const body = `((get, set, has) => {
    const requireName = key => { if (!has(key)) throw new ReferenceError(key + " is not defined"); };
    const read = key => { requireName(key); return get(key); };
    const write = (key, value) => {
      ${strict ? `requireName(key); if (!set(key, value)) throw new TypeError("Cannot redefine property: " + key);` : "set(key, value);"}
      return value;
    };
    ${lines.map((line) => "(" + line + ");").join(" ")}
    return (${result});
  })`;
  return `if (typeof ${REALM_CODE} !== "function") return ${REALM_CODE_STOP};
    const run = realm.eval(${JSON.stringify(body)});
    const own = globalsOf(sandbox);
    return run(key => key in sandbox ? sandbox[key] : own[key],
               (key, value) => setGlobal(sandbox, key, value), key => key in sandbox || key in own);`;
}

/** Keep all source expressions, including functions handed to the caller, in the new realm.
 * A fresh literal sandbox cannot be reused by a subsequent Script to observe its lexicals. */
export function execution(file: ts.SourceFile, sandbox?: ts.Expression): string | undefined {
  const simple = singleValue(file, !!sandbox);
  if (simple) return simple;
  const available = sandbox ? inputsOf(sandbox) : new Set<string>();
  if (!available || changesScope(file)) return;
  const statements = scriptBody(file);
  if (statements === undefined) return;
  const inputs = scriptInputs(file, available);
  if (!inputs) return;
  const body = `((${inputs.join(", ")}) => {\n${statements}\n})`;
  const args = inputs.map((key) => `sandbox[${JSON.stringify(key)}]`);
  return `if (typeof ${REALM_CODE} !== "function") return ${REALM_CODE_STOP};
    const run = realm.eval(${JSON.stringify(body)}); return run(${args.join(", ")});`;
}
