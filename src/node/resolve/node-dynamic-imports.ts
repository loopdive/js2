// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ModuleResolver } from "../../resolve.js";
import { posix } from "node:path";
import { requestGuard } from "../commonjs/cjs-computed-require.js";
import { requestValues, type RequestContext } from "../commonjs/cjs-request-values.js";
import { importTarget, type LocalTarget } from "./node-import-target.js";
import { applyEdits, freshName, replacement, type TextEdit } from "../commonjs/cjs-module-loader.js";
import { getDefaultEnvironment } from "../../env.js";
import { importPhase, isImportExpression } from "../../shared/import-calls.js";
import { ts } from "../../ts-api.js";
import { parseModule } from "../../resolve/module-specifiers.js";
import type { projectGuestPaths } from "../../resolve/keyed-project-graph.js";
import { errorCodeSource, staticDependencies, type StaticFiles } from "./package-errors.js";

type Rejection = Exclude<LocalTarget, { file: string }>;
export type LinkFailures = ReadonlyMap<string, Rejection>;
type Paths = ReturnType<typeof projectGuestPaths>;
// Keep constructors outside the importing scope. Each call creates its
// own rejection, after evaluating the options and reading its attributes.
export function importFailureSource(data = false) {
  const construct = data
    ? `if (code === "SyntaxError") throw new SyntaxError(message);
  const error = code === "ERR_UNKNOWN_MODULE_FORMAT" ? new RangeError(message) :
    code === "ERR_INVALID_URL" || url === null ? new TypeError(message) : new Error(message);
  if (code === "ERR_INVALID_URL") error.input = url;
  else if (url) error.url = url;`
    : `const error = url === null ? new TypeError(message) : new Error(message);`;
  return `function object(value) {
  return typeof value === "function" || (value !== null && typeof value === "object");
}
export async function rejectImport(message, code, url, options) {
  if (options !== undefined) {
    if (!object(options)) throw new TypeError("The second argument to import() must be an object");
    const attrs = options.with;
    if (attrs !== undefined) {
      if (!object(attrs)) throw new TypeError("The 'with' option must be an object");
      for (const key of Object.keys(attrs))
        if (typeof attrs[key] !== "string") throw new TypeError("Import attribute value must be a string");
    }
  }
  await undefined;
  ${construct}
  ${errorCodeSource}
  ${data ? "" : "if (url) error.url = url;"}
  throw error;
}`;
}

export function rejectionArguments(target: Exclude<LocalTarget, { file: string }>): string {
  return [target.message, target.code, target.url].map((s) => JSON.stringify(s)).join(",");
}

/** Keep dynamic edges separate from eager imports and from require() of
 * the same name. The ordinary IR import plan owns evaluation and caching. */
export class NodeDynamicImports {
  private readonly targets = new Map<string, Map<string, string>>();
  private readonly helpers = new Map<string, { id: string; names: Map<string, string> }>();
  private context?: RequestContext;
  private readonly unresolved = new Map<string, Rejection>();
  constructor(
    private readonly root: () => string,
    private readonly paths: Paths,
    private readonly requests: () => RequestContext,
    private readonly packageFile: ModuleResolver["dynamicPackage"],
    private readonly evalFile?: string,
    private readonly failures?: LinkFailures,
  ) {}

  private requestContext() {
    if (this.context) return this.context;
    const context = this.requests();
    const entry = this.evalFile;
    const cwd = entry ? posix.dirname(context.filename(entry)!) : "/";
    return (this.context = {
      ...context,
      cwd,
      url: () => getDefaultEnvironment().url,
      filename: (file) => (file === entry && file.endsWith(".cjs") ? "[eval]" : context.filename(file)),
    });
  }

  needsScan(text: string) {
    return /\bimport\s*[(\/]/.test(text);
  }

  prepare(source: ts.SourceFile) {
    const file = source.fileName;
    if (!/\.[cm]?js$/.test(file) || !this.needsScan(source.text)) return source;
    const owner = this.paths(file);
    if (!owner) return source;
    const parent = file === this.evalFile ? owner.filename.slice(0, -4) : owner.filename;
    const edits: TextEdit[] = [];
    const targets = new Map<string, string>();
    const name = freshName(source, "__node_import");
    const stop = freshName(source, "__node_unlinked");
    const helpers = new Map<string, string>();
    const plan = (id: string, resolved: LocalTarget) => {
      const target = ("file" in resolved && this.failures?.get(resolved.file)) || resolved;
      if ("file" in target) {
        const key = name + ":" + id;
        targets.set(key, target.file);
        return { callee: "import", args: JSON.stringify(key) };
      }
      helpers.set("rejectImport", name);
      return { callee: name, args: rejectionArguments(target) };
    };

    const rewrite = (call: ts.CallExpression) => {
      const arg = call.arguments[0];
      if (!arg || call.arguments.length > 2 || call.arguments.some(ts.isSpreadElement)) return;
      const probe = (id: string) => importTarget(this.root(), owner, parent, arg, id, this.packageFile, this.paths);
      if (ts.isStringLiteralLike(arg)) {
        const target = probe(arg.text);
        if (!target) return;
        const { callee, args } = plan(arg.text, target);
        if (callee !== "import") edits.push(replacement(call.expression, callee));
        edits.push(replacement(arg, args));
        return;
      }

      const ids = requestValues(arg, this.requestContext());
      if (!ids) return;
      const choices = new Map<string, LocalTarget>();
      for (const id of ids) {
        const target = probe(id);
        if (!target) return;
        choices.set(id, target);
      }

      // Keep argument evaluation in the caller. Only the chosen branch
      // reads the options and schedules the usual import operation.
      const options = call.arguments.length === 2 ? ",options" : "";
      const branches = [];
      for (const [id, target] of choices) {
        const { callee, args } = plan(id, target);
        branches.push(`if (id === ${JSON.stringify(id)}) return ${callee}(${args}${options});`);
      }
      helpers.set("unlinked", stop);
      edits.push(
        replacement(
          call.expression,
          `((value${options}) => {
        let id;
        try { id = \`\${value}\`; } catch (error) { return (async () => { throw error; })(); }
        ${branches.join(" ")}
        return ${stop}();
      })`,
        ),
      );
    };
    const visit = (node: ts.Node): void => {
      if (isImportExpression(node) && importPhase(node) === "evaluation") rewrite(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (helpers.size) this.helpers.set(file, { id: name + ":error", names: helpers });
    if (targets.size) this.targets.set(file, targets);
    return edits.length ? parseModule(file, applyEdits(source.text, edits)) : source;
  }

  /** A static miss in a lazily linked module rejects the enclosing import().
   * Reuse the same guest paths, error codes and package rules as a direct miss. */
  missing(source: ts.SourceFile, id: string) {
    const file = source.fileName;
    if (this.unresolved.has(file) || !/\.[cm]?js$/.test(file)) return;
    const owner = this.paths(file);
    if (!owner) return;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const arg = statement.moduleSpecifier;
      if (!arg || !ts.isStringLiteral(arg) || arg.text !== id) continue;
      const target = importTarget(this.root(), owner, owner.filename, arg, id, this.packageFile, this.paths);
      if (target && "code" in target) this.unresolved.set(file, target);
      return;
    }
  }

  /** Only revisit the graph for proven failures. The new pass removes
   * unreachable bodies while retaining dependencies used by other roots. */
  linkFailures(files: StaticFiles): LinkFailures | undefined {
    if (!this.unresolved.size) return;
    let next: Map<string, Rejection> | undefined;
    const roots = new Set<string>();
    for (const targets of this.targets.values()) for (const file of targets.values()) roots.add(file);
    for (const root of roots) {
      if (this.failures?.has(root)) continue;
      for (const file of staticDependencies(root, files)) {
        const error = this.unresolved.get(file);
        if (!error) continue;
        (next ??= new Map(this.failures)).set(root, error);
        break;
      }
    }
    return next;
  }

  link(file: string, load: (path: string) => string | undefined) {
    const targets = this.targets.get(file);
    if (targets)
      for (const [key, target] of targets) {
        const linked = load(target);
        if (linked) targets.set(key, linked);
        else targets.delete(key);
      }
  }

  finish(entry: string, files: Map<string, string>, visited: ReadonlyMap<string, { imports: Map<string, string> }>) {
    // Attach lazy edges after checking the static package-map graph.
    for (const [file, targets] of this.targets) {
      const owner = visited.get(file);
      if (owner) for (const [id, target] of targets) owner.imports.set(id, target);
    }
    if (!this.helpers.size) return;
    let helper = entry + ".__reject.js";
    while (files.has(helper)) helper += ".js";
    const needed = new Set<string>();
    for (const [file, { id, names }] of this.helpers) {
      const owner = visited.get(file);
      if (!owner) continue;
      const bindings = [];
      for (const [name, alias] of names) {
        needed.add(name);
        bindings.push(name + " as " + alias);
      }
      owner.imports.set(id, helper);
      files.set(file, files.get(file)! + "\nimport {" + bindings.join(",") + "} from " + JSON.stringify(id) + ";\n");
    }
    if (needed.size)
      files.set(
        helper,
        (needed.has("rejectImport") ? importFailureSource() : "") +
          (needed.has("unlinked") ? requestGuard("import") : ""),
      );
  }
}
