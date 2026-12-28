// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10064) An imported vm call is the boundary of a Script, not an eval in the importing module. */
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { resolvesBelowScript } from "../ir/analysis/ast-scope.js";
import { realmConstructorId, realmGlobalMayHold } from "../ir/program/builtin-prototype-keys.js";
import { REALM_CODE, REALM_CODE_STOP } from "../ir/program/dynamic-realm-code.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { countRealmSites } from "../ir/realm/realm-entry.js";
import { isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { FUNCTION_REALM_MASK } from "../shared/contracts/realm-brands.js";
import { ts } from "../ts-api.js";
import type { NodeImport } from "./module-files.js";
import { ModuleNames, takenMember } from "./module-names.js";
import { importsVm } from "./shipped-modules.js";
import { vmSource, type VmUses } from "./vm-context.js";
import { VM_METHODS } from "./vm-methods.js";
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

const diagnosticOptions = new Set(["filename", "lineOffset", "displayErrors"]);

function directGlobal(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "DONT_CONTEXTIFY" &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "constants"
  );
}

function isCreationToken(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    directGlobal(node) &&
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    ts.isPropertyAccessExpression(parent.expression) &&
    parent.expression.name.text === "createContext"
  );
}

function contextCheck(arg: ts.Expression): boolean {
  return sandboxArgument(arg) || ts.isElementAccessExpression(arg) || ts.isPropertyAccessExpression(arg);
}

function supportedOptions(arg: ts.Expression): boolean {
  return (
    ts.isObjectLiteralExpression(arg) &&
    arg.properties.every(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        diagnosticOptions.has(takenMember(p) ?? ""),
    )
  );
}

function collect(name: string, call: ts.CallExpression, uses: VmUses, sites: Set<ts.Node>): Unsupported | undefined {
  const [arg, sandbox, options] = call.arguments;
  if (name === "isContext" && arg && contextCheck(arg) && call.arguments.length === 1) {
    uses.methods.add(name);
    return;
  }
  if (name === "createContext" && arg && directGlobal(arg) && call.arguments.length === 1) {
    sites.add(call);
    uses.methods.add(name).add("constants");
    return;
  }
  if (
    name === "runInContext" &&
    arg &&
    (ts.isIdentifier(arg) || ts.isStringLiteralLike(arg)) &&
    sandbox &&
    contextCheck(sandbox) &&
    call.arguments.length <= 3 &&
    (!options || supportedOptions(options))
  ) {
    uses.methods.add(name);
    return;
  }
  if (
    name !== "runInNewContext" ||
    !arg ||
    !ts.isStringLiteralLike(arg) ||
    call.arguments.length > 2 ||
    (sandbox && !sandboxArgument(sandbox))
  )
    return { what: "an unsupported vm call", at: call };
  const body = execution(arg.text, !!sandbox);
  if (!body) return { what: "a vm Script outside closed expressions or a single sandbox binding", at: arg };
  uses.methods.add(name);
  uses.bodies.add(
    `if (arguments.length === ${call.arguments.length} && code === ${JSON.stringify(arg.text)}) { ${body} }`,
  );
  sites.add(call);
}

function callsIn(source: ts.SourceFile, imports: Methods, uses: VmUses): number | Unsupported {
  const sites = new Set<ts.Node>();
  const loaded = [...imports.values()].includes(LOADER_EXPORT)
    ? new ModuleNames(source, source.fileName, "")
    : undefined;
  const visit = (node: ts.Node): Unsupported | undefined => {
    if (ts.isImportDeclaration(node)) return;
    if (loaded && ts.isPropertyAccessExpression(node) && importsVm(loaded.moduleOf(node.expression) ?? "")) {
      if (node.name.text === "constants" && isCreationToken(node.parent)) return;
      if (!ts.isCallExpression(node.parent) || node.parent.expression !== node)
        return { what: "an indirect vm method", at: node };
      return collect(node.name.text, node.parent, uses, sites);
    }
    if (!ts.isIdentifier(node)) return ts.forEachChild(node, visit);
    const name = imports.get(node.text);
    if (!name || name === LOADER_EXPORT || isNonReferenceName(node) || resolvesBelowScript(node)) return;
    if (name === "*" && ts.isPropertyAccessExpression(node.parent) && isCreationToken(node.parent.parent)) return;
    const use = method(node, name);
    if (!use) return { what: "a vm binding outside a direct method call", at: node };
    return collect(use.name, use.call, uses, sites);
  };
  return visit(source) ?? countRealmSites(source, sites);
}

/** Only direct uses of imports that the Node join owns can request a realm.
 * A local module called vm and a shadowing parameter keep their own meaning. */
export function vmModule(imports: readonly NodeImport[], file: string): string | Unsupported {
  const modules = new Map<ts.SourceFile, Methods>();
  const loadedMembers = new Map<string, ts.Node>();
  for (const { source, place, id, typeOnly, members } of imports) {
    if (id !== "vm" || typeOnly || typeof place === "string") continue;
    const declaration = place.parent;
    if (!ts.isImportDeclaration(declaration)) return { what: "a re-export of vm", at: place };
    const bindings = modules.get(source) ?? new Map<string, string>();
    for (const name of wholeNames(declaration)) bindings.set(name, "*");
    for (const specifier of namedElements(declaration)) {
      const member = elementMember(specifier);
      if (specifier.isTypeOnly || member === "default") continue;
      if (member === LOADER_EXPORT) {
        if (members === "all") return { what: "a CommonJS vm module used as a value", at: specifier };
        for (const name of members) loadedMembers.set(name, specifier);
      } else if (!VM_METHODS.has(member)) return { what: `vm.${member}`, at: specifier };
      bindings.set(specifier.name.text, member);
    }
    modules.set(source, bindings);
  }
  const uses: VmUses = {
    bodies: new Set(),
    methods: new Set(),
    loaded: false,
  };
  let count = 0;
  for (const [source, bindings] of modules) {
    uses.loaded ||= [...bindings.values()].includes(LOADER_EXPORT);
    const result = callsIn(source, bindings, uses);
    if (typeof result !== "number") return result;
    count += result;
    if (count > FUNCTION_REALM_MASK) return { what: "more vm contexts than the realm table holds", at: source };
  }
  if (
    (!count && !uses.methods.has("isContext")) ||
    (uses.methods.has("runInContext") && !uses.methods.has("createContext"))
  )
    return { what: "vm without a matching context creation", at: imports.find((i) => i.id === "vm")!.source };
  // A destructured member or a call that the name collector could not follow
  // must never silently become an absent property of the generated module.
  for (const [member, at] of loadedMembers) {
    if (!uses.methods.has(member)) return { what: `an indirect CommonJS vm.${member} use`, at };
  }
  return vmSource(file, count, uses);
}
