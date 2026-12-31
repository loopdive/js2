// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10064) An imported vm call is the boundary of a Script, not an eval in the importing module. */
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { resolvesBelowScript } from "../ir/analysis/ast-scope.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { countRealmSites } from "../ir/realm/realm-entry.js";
import { isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { FUNCTION_REALM_MASK } from "../shared/contracts/realm-brands.js";
import { ts } from "../ts-api.js";
import type { NodeImport } from "./module-files.js";
import { ModuleNames, takenMember } from "./module-names.js";
import { importsVm } from "./shipped-modules.js";
import { VM_FILE } from "../shared/contracts/node-library-files.js";
import { vmSource, type VmUses } from "./vm-context.js";
import { execution } from "./vm-script.js";
import { moduleUsesOf } from "./outline.js";
import { VM_METHODS } from "./vm-methods.js";
import { elementMember, namedElements, wholeNames } from "./module-statements.js";

type Unsupported = { what: string; at: ts.Node };

type Methods = Map<string, string>;
type Plan = VmUses & { scripts: ts.SourceFile[]; count: number };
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

function collect(name: string, call: ts.CallExpression, uses: Plan, sites: Set<ts.Node>): Unsupported | undefined {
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
  const script = sloppyScriptOrError(arg.text);
  if (!script || script === "error") return { what: "an invalid vm Script", at: arg };
  const body = execution(script, sandbox);
  if (!body) return { what: "an unsupported vm Script or sandbox binding", at: arg };
  uses.methods.add(name);
  uses.scripts.push(script);
  uses.bodies.add(
    `if (arguments.length === ${call.arguments.length} && code === ${JSON.stringify(arg.text)}) { ${body} }`,
  );
  sites.add(call);
}

function callsIn(source: ts.SourceFile, imports: Methods, uses: Plan, requireName: string): number | Unsupported {
  const sites = new Set<ts.Node>();
  const loaded =
    requireName || [...imports.values()].includes(LOADER_EXPORT)
      ? new ModuleNames(source, source.fileName, requireName)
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
  const plan = planVm(modules, loadedMembers, "", imports.find((i) => i.id === "vm")!.source);
  return "what" in plan ? plan : vmSource(file, plan.count, plan);
}

/** A test graph keeps its original require calls rather than importing a loader. */
export function vmForRequires(sources: readonly ts.SourceFile[]) {
  const modules = new Map<ts.SourceFile, Methods>();
  const members = new Map<string, ts.Node>();
  if (!sources.length) return;
  for (const source of sources) {
    for (const [id, names] of moduleUsesOf(source.fileName, source.text)) {
      if (!importsVm(id)) continue;
      if (names === "all" || !names.size) return;
      for (const name of names) members.set(name, source);
    }
    modules.set(source, new Map());
  }
  const plan = planVm(modules, members, "require", sources[0]!);
  if ("what" in plan) return;
  return { source: vmSource(VM_FILE, plan.count, plan), scripts: plan.scripts };
}

function planVm(
  modules: Map<ts.SourceFile, Methods>,
  loadedMembers: Map<string, ts.Node>,
  requireName: string,
  at: ts.Node,
): Plan | Unsupported {
  const uses: Plan = {
    count: 0,
    scripts: [],
    bodies: new Set(),
    methods: new Set(),
    loaded: false,
  };
  for (const [source, bindings] of modules) {
    uses.loaded ||= [...bindings.values()].includes(LOADER_EXPORT);
    const result = callsIn(source, bindings, uses, requireName);
    if (typeof result !== "number") return result;
    uses.count += result;
    if (uses.count > FUNCTION_REALM_MASK) return { what: "more vm contexts than the realm table holds", at: source };
  }
  if (
    (!uses.count && !uses.methods.has("isContext")) ||
    (uses.methods.has("runInContext") && !uses.methods.has("createContext"))
  )
    return { what: "vm without a matching context creation", at };
  // A destructured member or a call that the name collector could not follow
  // must never silently become an absent property of the generated module.
  for (const [member, at] of loadedMembers) {
    if (!uses.methods.has(member)) return { what: `an indirect CommonJS vm.${member} use`, at };
  }
  return uses;
}
