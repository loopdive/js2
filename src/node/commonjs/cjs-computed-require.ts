// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Link a finite set of computed requests to the ordinary lazy CommonJS loaders. */
import * as path from "path";
import { applyEdits, freshName, replacement, type TextEdit } from "./cjs-module-loader.js";
import { memberName, requireCall, searchAccess, type WrapperNames } from "./cjs-wrapper-names.js";
import type { ts } from "../../ts-api.js";
import { searchCall, searchFunction } from "./cjs-search.js";
import { CACHE_SPECIFIER, type ModuleCache } from "./cjs-module-cache.js";
import { lookupCall, requestValues, type RequestContext } from "./cjs-request-values.js";
import type { projectGuestPaths } from "../../resolve/keyed-project-graph.js";
import { parseModule } from "../../resolve/module-specifiers.js";

type ProjectPaths = ReturnType<typeof projectGuestPaths>;

/** A builder can change between linking and loading. A guessed miss must never
 * turn into a catchable Node error. Exit in the private module, outside user scope. */
export function requestGuard(kind: "require" | "import") {
  const validate =
    kind === "require"
      ? `
  if (argument !== undefined && typeof value !== "string") {
    const received = value === null || value === undefined ? String(value)
      : typeof value === "function" ? "function " + value.name
      : typeof value === "object" ? "an instance of " + (Array.isArray(value) ? "Array" : "Object")
      : "type " + typeof value + " (" + String(value) + ")";
    const error = new TypeError('The "' + argument + '" argument must be of type string. Received ' + received);
    error.code = "ERR_INVALID_ARG_TYPE";
    throw error;
  }`
      : "";
  return `
import { exit as exitCommand } from "node:process";
export function unlinked(${validate ? "argument, value" : ""}) {${validate}
  console.error("js2 does not support this computed ${kind}");
  return exitCommand(1);
}
`;
}

/** Collect only lookups that need runtime selection. Static lookups already
 * have a side-effect-free replacement in the wrapper. */
export function computedCalls({
  computed,
  unsupported,
}: Pick<WrapperNames, "computed" | "unsupported">): readonly ts.CallExpression[] {
  let calls: ts.CallExpression[] | undefined;
  for (const use of unsupported) {
    const { what, node, isCallee } = use;
    if (searchAccess(use)) continue;
    if (what !== "require.resolve") continue;
    if (!isCallee) return computed;
    const call = lookupCall(node);
    if (call && !requireCall(node)) (calls ??= [...computed]).push(call);
  }
  return calls ?? computed;
}

export class ComputedRequests {
  private readonly guards = new Map<string, string>();
  readonly context: RequestContext;
  private readonly searches: { file: string; name: string; local: string; code: string }[] = [];

  constructor(
    private readonly paths: ProjectPaths,
    helpers: Pick<RequestContext, "source" | "readJson" | "forwarded">,
    private readonly supplies: (name: string) => boolean,
    moduleEval?: string,
  ) {
    this.context = {
      moduleEval,
      paths: path.posix,
      filename: (file) => paths(file)?.filename,
      resolve: (file, id, dirs) => (dirs ? paths(file)?.search(id, dirs) : paths(file)?.resolve(id)) ?? undefined,
      ...helpers,
    };
  }

  guard(source: ts.SourceFile) {
    const file = source.fileName;
    const stop = this.guards.get(file) ?? freshName(source, "__cjs_unlinked");
    this.guards.set(file, stop);
    return stop;
  }

  searchEdit(access: ts.Node, cache: ModuleCache): TextEdit | undefined {
    const source = access.getSourceFile();
    const file = source.fileName;
    const owner = this.paths(file);
    const query = searchCall(access, this.context);
    if (!owner || !query) return;
    const code = searchFunction([query], owner.filename, ["/"], owner.search);
    if (!code) return;
    const name = "search" + this.searches.length;
    const local = freshName(source, "__cjs_" + name);
    this.searches.push({ file, name, local, code });
    const stop = this.guard(source);
    const miss = query.lists ? "if (result === null) return " + cache.missing("id") + ";" : "";
    return replacement(
      query.call.expression,
      `((id, options) => {
        const result = ${local}(id, options, "/");
        ${miss}
        return result === undefined ? ${stop}() : ${query.lists ? cache.lookup("id", "result") : "result"};
    })`,
    );
  }

  private linked(file: string, name: string, lookup: boolean) {
    const owner = this.paths(file);
    const id = owner?.request(name);
    if (!owner || id === undefined) return;
    const target = owner.resolve(id);
    // Never open the target of a lookup. Keep the original name even on
    // a miss so the generated Node error can name the exact request.
    if (lookup) return target === undefined ? undefined : name;
    if (target == null) return target === null ? name : undefined;
    if (this.supplies(id) || target.endsWith(".json") || this.context.source(file, id)) return id;
  }

  /** Change only the callee. The original arguments run once in their original
   * scope, including side effects of any ignored extra arguments. */
  rewrite(source: ts.SourceFile, calls: readonly ts.CallExpression[]): ts.SourceFile {
    const file = source.fileName;
    const stop = freshName(source, "__cjs_unlinked");
    const id = freshName(source, "__cjs_id");
    const edits = [];
    // The guest cache remains mutable. Reuse only the graph's name checks
    // for the same caller and operation, never a module's runtime value.
    const loads = new Map<string, string>();
    const lookups = new Map<string, string>();
    for (const call of calls) {
      const names = requestValues(call.arguments[0]!, this.context);
      if (!names) continue;
      const lookup = memberName(call.expression) === "resolve";
      const linked = lookup ? lookups : loads;
      const branches = [];
      for (const name of names) {
        const target = linked.get(name) ?? this.linked(file, name, lookup);
        if (target === undefined) break;
        linked.set(name, target);
        branches.push(
          `if (${id} === ${JSON.stringify(name)}) return ${call.expression.getText()}(${JSON.stringify(target)});`,
        );
      }
      if (branches.length === names.length)
        edits.push(
          replacement(
            call.expression,
            `((${id}) => { ${branches.join(" ")} return ${stop}("${lookup ? "request" : "id"}", ${id}); })`,
          ),
        );
    }
    if (!edits.length) return source;
    this.guards.set(file, stop);
    return parseModule(file, applyEdits(source.text, edits));
  }

  finish(files: Map<string, string>, cache: string): void {
    if (!this.guards.size) return;
    files.set(cache, files.get(cache)! + requestGuard("require"));
    for (const { file, name, local, code } of this.searches) {
      files.set(cache, files.get(cache)! + `\nexport const ${name} = ${code};\n`);
      files.set(file, files.get(file)! + `\nimport { ${name} as ${local} } from "${CACHE_SPECIFIER}";\n`);
    }
    for (const [file, stop] of this.guards) {
      if (files.has(file))
        files.set(file, files.get(file)! + `\nimport { unlinked as ${stop} } from "${CACHE_SPECIFIER}";\n`);
    }
  }
}
