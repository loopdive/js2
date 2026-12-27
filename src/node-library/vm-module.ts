// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10064) An imported vm call is the boundary of a Script, not an eval in the importing module. */
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { resolvesBelowScript } from "../ir/analysis/ast-scope.js";
import { realmConstructorId, realmGlobalMayHold } from "../ir/program/builtin-prototype-keys.js";
import { REALM_CODE, REALM_CODE_STOP } from "../ir/program/dynamic-realm-code.js";
import { CREATE_REALM_ENTRY } from "../ir/program/host-realm-entry.js";
import { withRealmCode } from "../ir/realm/realm-code-text.js";
import { countRealmSites } from "../ir/realm/realm-entry.js";
import { isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { FUNCTION_REALM_MASK } from "../shared/contracts/realm-brands.js";
import { ts } from "../ts-api.js";
import type { NodeImport } from "./module-files.js";
import { elementMember, namedElements, wholeNames } from "./module-statements.js";

type Unsupported = { what: string; at: ts.Node };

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

/** A terminal global assignment has the RHS as its completion value, even
 * when an ordinary read-only property ignores this non-strict write. */
function execution(code: string, explicit: boolean): string | undefined {
  const file = sloppyScriptOrError(code);
  if (!file || file === "error" || file.statements.length !== 1) return undefined;
  const [statement] = file.statements;
  if (!statement || !ts.isExpressionStatement(statement)) return undefined;
  const expr = skipOuterExpressions(statement.expression);
  // No name is looked up in the caller's lexical scope. In an explicit
  // sandbox even a constructor name can denote the sandbox's own property.
  if (explicit && ts.isIdentifier(expr) && !realmGlobalMayHold(expr.text)) {
    const key = JSON.stringify(expr.text);
    return `if (!(${key} in sandbox)) return ${REALM_CODE_STOP}; return sandbox[${key}];`;
  }
  let right: ts.Expression = expr,
    write = "";
  if (explicit && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (!ts.isIdentifier(expr.left) || realmGlobalMayHold(expr.left.text)) return undefined;
    right = expr.right;
    write = `setGlobal(sandbox, ${JSON.stringify(expr.left.text)}, value);`;
  }
  if (!closedValue(right, !explicit)) return undefined;
  const text = JSON.stringify(`(${right.getText(file)})`);
  // The dispatcher is otherwise reachable only from the IR runtime, after module shaking.
  return `if (typeof ${REALM_CODE} !== "function") return ${REALM_CODE_STOP};
    const value = realm.eval(${text}); ${write} return value;`;
}

type Methods = Map<string, string>;
function method(id: ts.Identifier, name: string) {
  let target: ts.Expression = id;
  if (name === "*") {
    if (!ts.isPropertyAccessExpression(id.parent) || id.parent.expression !== id || id.parent.questionDotToken) return;
    name = id.parent.name.text;
    target = id.parent;
  }
  const call = target.parent;
  if (ts.isCallExpression(call) && call.expression === target && !call.questionDotToken) return { name, call };
}

function sandboxArgument(node: ts.Expression): boolean {
  const expr = skipOuterExpressions(node);
  return ts.isObjectLiteralExpression(expr) || (ts.isIdentifier(expr) && expr.text !== "undefined");
}

function callsIn(source: ts.SourceFile, imports: Methods, bodies: Set<string>): number | Unsupported {
  const sites = new Set<ts.Node>();
  const visit = (node: ts.Node): Unsupported | undefined => {
    if (ts.isImportDeclaration(node)) return;
    if (!ts.isIdentifier(node)) return ts.forEachChild(node, visit);
    const name = imports.get(node.text);
    if (!name || isNonReferenceName(node) || resolvesBelowScript(node)) return;
    const use = method(node, name);
    if (!use) return { what: "a vm binding outside a direct method call", at: node };
    const { call } = use;
    const [arg, sandbox] = call.arguments;
    if (use.name === "isContext" && arg && sandboxArgument(arg) && call.arguments.length === 1) return;
    if (
      use.name !== "runInNewContext" ||
      !arg ||
      !ts.isStringLiteralLike(arg) ||
      call.arguments.length > 2 ||
      (sandbox && !sandboxArgument(sandbox))
    ) {
      return { what: "vm outside literal runInNewContext with an optional sandbox or isContext", at: call };
    }
    const body = execution(arg.text, !!sandbox);
    if (!body) return { what: "a vm Script outside closed expressions or a single sandbox binding", at: arg };
    bodies.add(
      `if (arguments.length === ${call.arguments.length} && code === ${JSON.stringify(arg.text)}) { ${body} }`,
    );
    sites.add(call);
  };
  return visit(source) ?? countRealmSites(source, sites);
}

/** Only direct uses of imports that the Node join owns can request a realm.
 * A local module called vm and a shadowing parameter keep their own meaning. */
export function vmModule(imports: readonly NodeImport[], file: string): string | Unsupported {
  const modules = new Map<ts.SourceFile, Methods>();
  for (const { source, place, id, typeOnly } of imports) {
    if (id !== "vm" || typeOnly || typeof place === "string") continue;
    const declaration = place.parent;
    if (!ts.isImportDeclaration(declaration)) return { what: "a re-export of vm", at: place };
    const bindings = modules.get(source) ?? new Map<string, string>();
    for (const name of wholeNames(declaration)) bindings.set(name, "*");
    for (const specifier of namedElements(declaration)) {
      const member = elementMember(specifier);
      if (specifier.isTypeOnly || member === "default") continue;
      if (member !== "runInNewContext" && member !== "isContext") return { what: `vm.${member}`, at: specifier };
      bindings.set(specifier.name.text, member);
    }
    modules.set(source, bindings);
  }
  const bodies = new Set<string>();
  let count = 0;
  for (const [source, bindings] of modules) {
    const result = callsIn(source, bindings, bodies);
    if (typeof result !== "number") return result;
    count += result;
    if (count > FUNCTION_REALM_MASK) return { what: "more vm contexts than the realm table holds", at: source };
  }
  if (!count)
    return { what: "vm without a literal runInNewContext call", at: imports.find((i) => i.id === "vm")!.source };
  const source = `// @ts-nocheck
const contexts = new WeakMap();
const lookup = contexts.get.bind(contexts);
const remember = contexts.set.bind(contexts);
const setGlobal = Reflect.set;
export function isContext(sandbox) {
  if (sandbox === null || typeof sandbox !== "object") return ${REALM_CODE_STOP};
  return lookup(sandbox) !== undefined;
}
export function runInNewContext(code, sandbox) {
  if (arguments.length === 1) sandbox = {};
  if (sandbox === null || typeof sandbox !== "object") return ${REALM_CODE_STOP};
  let realm = lookup(sandbox);
  if (!realm) {
    realm = ${CREATE_REALM_ENTRY}(${count});
    remember(sandbox, realm);
  }
  ${[...bodies].join("\n")}
  return ${REALM_CODE_STOP};
}
const vm = {runInNewContext, isContext};
export default vm;
`;
  return withRealmCode(file, source, sloppyScriptOrError);
}
