// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10064) An imported vm call is the boundary of a Script, not an eval in the importing module. */
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { resolvesBelowScript } from "../ir/analysis/ast-scope.js";
import { isImportExpression } from "../shared/import-calls.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { countRealmSites } from "../ir/realm/realm-entry.js";
import { isNonReferenceName, skipOuterExpressions } from "../shared/binding-writes.js";
import { FUNCTION_REALM_MASK } from "../shared/contracts/realm-brands.js";
import { ts } from "../ts-api.js";
import type { NodeImport } from "./module-files.js";
import { ModuleNames, takenMember } from "./module-names.js";
import { importsVm } from "./shipped-modules.js";
import { SCRIPTS_VM, VM_FILE } from "../shared/contracts/node-library-files.js";
import { vmSource, type VmUses } from "./vm-context.js";
import { contextExecution, execution } from "./vm-script.js";
import { moduleUsesOf } from "./outline.js";
import { elementMember, namedElements, wholeNames } from "./module-statements.js";

const VM_METHODS: ReadonlySet<string> = new Set(["runInNewContext", "isContext", "createContext", "runInContext"]);

const NO_CONTEXT = "vm without a matching context creation";
type Unsupported = { what: string; at: ts.Node };

type Methods = Map<string, string>;
/** The names by which a file knows `vm` and its methods, and each member that it takes of a required one. */
type VmFile = { names: Methods; members: Map<string, ts.Node> };
/** `readers` are the calls that need a context made elsewhere. */
type Plan = VmUses & { scripts: ts.SourceFile[]; count: number; readers: ts.Node[] };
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
  if (name === "isContext" || name === "createContext") {
    if (call.arguments.length > 1 || (arg && ts.isSpreadElement(arg)))
      return { what: "unsupported vm arguments", at: call };
    uses.methods.add(name);
    if (name === "createContext") {
      sites.add(call);
      if (arg && directGlobal(arg)) uses.methods.add("constants");
    }
    return;
  }
  if (
    name === "runInContext" &&
    arg &&
    (ts.isIdentifier(arg) || ts.isStringLiteralLike(arg)) &&
    sandbox &&
    !ts.isSpreadElement(sandbox) &&
    call.arguments.length <= 3 &&
    (!options || supportedOptions(options))
  ) {
    uses.methods.add(name);
    uses.readers.push(call);
    if (ts.isIdentifier(arg) || arg.text === "this") return;
    return addScript(uses, arg, sandbox, true);
  }
  if (
    name !== "runInNewContext" ||
    !arg ||
    !ts.isStringLiteralLike(arg) ||
    call.arguments.length > 2 ||
    (sandbox && !sandboxArgument(sandbox))
  )
    return { what: "an unsupported vm call", at: call };
  uses.methods.add(name);
  sites.add(call);
  return addScript(uses, arg, sandbox, false);
}

function addScript(
  uses: Plan,
  arg: ts.StringLiteralLike,
  sandbox: ts.Expression | undefined,
  reuse: boolean,
): Unsupported | undefined {
  const script = sloppyScriptOrError(arg.text);
  if (!script || script === "error") return { what: "an invalid vm Script", at: arg };
  const body = reuse ? contextExecution(script) : execution(script, sandbox);
  // A direct global can also answer intrinsic names at runtime.
  if (!body && reuse && /^[A-Za-z_$][\w$]*$/.test(arg.text)) return;
  if (!body) return { what: "an unsupported vm Script or sandbox binding", at: arg };
  uses.scripts.push(script);
  const arity = reuse ? "" : `arguments.length === ${sandbox ? 2 : 1} && `;
  (reuse ? uses.reused : uses.bodies).add(`if (${arity}code === ${JSON.stringify(arg.text)}) { ${body} }`);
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
function scriptsText(imports: readonly NodeImport[], besideNodes: boolean): string | Unsupported {
  const files = new Map<ts.SourceFile, VmFile>();
  for (const { source, place, members } of imports) {
    // Only a global has a text there, and `vm` is none.
    const { parent: declaration } = place as ts.StringLiteral;
    if (!ts.isImportDeclaration(declaration)) return { what: "a re-export of vm", at: declaration };
    const file = files.get(source) ?? { names: new Map(), members: new Map() };
    for (const name of wholeNames(declaration)) file.names.set(name, "*");
    for (const specifier of namedElements(declaration)) {
      const member = elementMember(specifier);
      if (specifier.isTypeOnly || member === "default") continue;
      if (member === LOADER_EXPORT) {
        if (members === "all" || members.size === 0)
          return { what: "a CommonJS vm module used as a value", at: specifier };
        for (const name of members) file.members.set(name, specifier);
      } else if (!VM_METHODS.has(member)) return { what: `vm.${member}`, at: specifier };
      file.names.set(specifier.name.text, member);
    }
    files.set(source, file);
  }
  const plan = planVm(files, "");
  return "what" in plan ? plan : vmSource(VM_FILE, plan.count, plan, besideNodes);
}

/** Whether a CommonJS file requires `vm`. */
const isRequired = ({ names }: NodeImport): boolean => names.includes(LOADER_EXPORT);

/**
 * `imports`, of which those of `vm` whose scripts are known here take the module `text` with a realm for each context.
 * A file with another script gets Node's own `vm` (#10762), which says so when the script shall run. `lacks` has it, unless
 * it is a CommonJS file, whose `require` may be for a call that it never makes.
 */
export function withScriptsVm<Import extends NodeImport>(
  imports: readonly Import[],
): { readonly imports: readonly Import[]; readonly text?: string; readonly lacks: readonly Unsupported[] } {
  const all = imports.filter(({ id, typeOnly }) => id === "vm" && !typeOnly);
  const lacks: Unsupported[] = [];
  // (#11121) The uses of a namespace that an `import()` answers are not known here.
  let known = all.filter(({ place }) => typeof place === "string" || !isImportExpression(place.parent));
  while (known.length > 0) {
    const text = scriptsText(known, known.length < all.length);
    if (typeof text === "string") {
      const withScripts = new Set(known);
      return {
        imports: imports.map((taking) => (withScripts.has(taking) ? { ...taking, id: SCRIPTS_VM } : taking)),
        text,
        lacks,
      };
    }
    const file = text.at.getSourceFile();
    // A file taken out before may be the one that creates the context.
    const isMissing = text.what !== NO_CONTEXT || known.length === all.length;
    if (isMissing && known.some((taking) => taking.source === file && !isRequired(taking))) lacks.push(text);
    known = known.filter(({ source }) => source !== file);
  }
  return { imports, lacks };
}

/** A test graph keeps its original require calls rather than importing a loader. */
export function vmForRequires(sources: readonly ts.SourceFile[]) {
  const files = new Map<ts.SourceFile, VmFile>();
  for (const source of sources) {
    const members = new Map<string, ts.Node>();
    for (const [id, names] of moduleUsesOf(source.fileName, source.text)) {
      if (!importsVm(id)) continue;
      if (names === "all" || !names.size) return;
      for (const name of names) members.set(name, source);
    }
    files.set(source, { names: new Map(), members });
  }
  const plan = planVm(files, "require");
  if ("what" in plan) return;
  return { source: vmSource(VM_FILE, plan.count, plan), scripts: plan.scripts };
}

function planVm(files: ReadonlyMap<ts.SourceFile, VmFile>, requireName: string): Plan | Unsupported {
  const uses: Plan = {
    count: 0,
    scripts: [],
    bodies: new Set(),
    reused: new Set(),
    methods: new Set(),
    readers: [],
    loaded: false,
  };
  for (const [source, { names, members }] of files) {
    uses.loaded ||= [...names.values()].includes(LOADER_EXPORT);
    const methods = new Set<string>();
    const result = callsIn(source, names, { ...uses, methods }, requireName);
    if (typeof result !== "number") return result;
    // A destructured member or a call that the name collector could not follow
    // must never silently become an absent property of the generated module.
    for (const [member, at] of members)
      if (!methods.has(member)) return { what: `an indirect CommonJS vm.${member} use`, at };
    for (const name of methods) uses.methods.add(name);
    uses.count += result;
    if (uses.count > FUNCTION_REALM_MASK) return { what: "more vm contexts than the realm table holds", at: source };
  }
  const [reader] = uses.readers;
  if (reader ? !uses.methods.has("createContext") : !uses.count && !uses.methods.has("isContext"))
    return { what: NO_CONTEXT, at: reader ?? [...files.keys()][0]! };
  return uses;
}
