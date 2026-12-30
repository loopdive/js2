// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Search-path queries return filenames or directory lists. Neither is permission to load a file. */
import { lookupDirectories, lookupPaths } from "./cjs-lookup-paths.js";
import { unwrittenBindingOf } from "../ir/analysis/ast-scope.js";
import * as path from "path";
import { getDefaultEnvironment } from "../env.js";
import { isComputedCall, memberName, type UnsupportedUse } from "../cjs-wrapper-names.js";
import { ts } from "../ts-api.js";
import { pathsArgument, requestValues, requestDirectories, type RequestContext } from "./cjs-request-values.js";

export interface SearchCall {
  call: ts.CallExpression;
  names: readonly string[];
  /** Absent for resolve.paths. An empty list means only argument validation is known. */
  lists?: readonly string[][];
  /** A mutable lookup list, checked one directory at a time in runtime order. */
  individual?: boolean;
}

/** A direct paths call reads resolve without escaping or replacing it. */
export function searchAccess({ what, node, isCallee }: UnsupportedUse) {
  if (what !== "require.resolve") return;
  if (isCallee) return ts.isCallExpression(node.parent) && node.parent.arguments.length === 2 ? node : undefined;
  const access = node.parent;
  const member = access.parent;
  if (
    isAccess(member) &&
    member.expression === access &&
    memberName(member) === "paths" &&
    isComputedCall(member) &&
    !ts.isOptionalChain(member)
  )
    return access;
}

function isAccess(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

// A caller may change a list returned by resolve.paths. Gather possible bases,
// then let the actual order and values at the call site decide which links run.
function bases(list: ts.Identifier, context: RequestContext) {
  const declaration = unwrittenBindingOf(list);
  if (!declaration || !ts.isVariableDeclaration(declaration)) return;
  const init = declaration.initializer;
  if (!init || !ts.isCallExpression(init)) return;
  const paths = lookupDirectories(init, context, (arg) => requestValues(arg, context));
  if (!paths) return;
  const visit = (node: ts.Node): void => {
    if (paths.size > 64 || node.pos >= list.pos) return;
    if (
      ts.isCallExpression(node) &&
      isAccess(node.expression) &&
      ["push", "unshift"].includes(memberName(node.expression) ?? "") &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === list.text &&
      unwrittenBindingOf(node.expression.expression) === declaration
    ) {
      for (const arg of node.arguments) for (const name of requestValues(arg, context) ?? []) paths.add(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(declaration.parent.parent.parent);
  if (paths.size && paths.size <= 64) return [...paths].map((p) => [p]);
}

export function searchCall(access: ts.Node, context: RequestContext): SearchCall | undefined {
  if (!isAccess(access) || memberName(access) !== "resolve" || ts.isOptionalChain(access)) return;
  const next = access.parent;
  const paths =
    isAccess(next) && next.expression === access && memberName(next) === "paths" && !ts.isOptionalChain(next);
  const callee = paths ? next : access;
  if (!isComputedCall(callee)) return;
  return searchArguments(callee.parent, paths, context);
}

/** Extracted methods have the same arguments as calls through require.resolve. */
export function searchArguments(
  call: ts.CallExpression,
  paths: boolean,
  context: RequestContext,
): SearchCall | undefined {
  if (call.arguments.length !== (paths ? 1 : 2)) return;
  const names = requestValues(call.arguments[0]!, context);
  if (!names) return;
  if (paths) return { call, names };
  const lists = requestDirectories(call.arguments[1]!, context);
  if (lists && lists.length * names.length <= 64) return { call, names, lists };
  const value = pathsArgument(call.arguments[1]!);
  if (!value || !ts.isIdentifier(value)) return;
  const candidates = bases(value, context);
  if (candidates && candidates.length * names.length <= 64) return { call, names, lists: candidates, individual: true };
}

type Resolve = (id: string, directories: string[]) => string | null | undefined;
const quote = JSON.stringify;
const relative = (id: string) => id === "." || id === ".." || id.startsWith("./") || id.startsWith("../");

// Multiple calls can reuse and then mutate the same array. Union their linked
// bases, but walk only the actual array and never search past an unknown base.
function directorySearch(id: string, dirs: Set<string>, resolve: Resolve) {
  const choices: string[] = [];
  for (const dir of dirs) {
    const answer = resolve(id, [dir]);
    if (answer !== undefined)
      choices.push(`if (base === ${quote(dir)}) ${answer === null ? "continue;" : "return " + quote(answer) + ";"}`);
  }
  if (!choices.length) return;
  return `if (request === ${quote(id)}) {
    const paths = options.paths;
    if (!Array.isArray(paths)) return;
    for(let i=0;i<paths.length;i++) if (typeof paths[i] !== "string") return;
    for(let i=0;i<paths.length;i++) {
      const base = paths[i];
      ${choices.join("\n")}
      return;
    }
    return null;
  }`;
}

/** The generated function is shared by the test library and WASI. Null represents a known
 * miss and undefined an unlinked request. Both loaders preserve their own failure handling. */
export function searchFunction(
  calls: readonly SearchCall[],
  filename: string,
  directories: readonly string[],
  resolve: Resolve,
): string | undefined {
  const branches = new Set<string>();
  const mutable = new Map<string, Set<string>>();
  for (const { names, lists, individual } of calls)
    for (const id of names) {
      const when = "request === " + quote(id);
      if (!lists) {
        branches.add(`if (${when}) return ${quote(lookupPaths(filename, id))};`);
        continue;
      }
      if (getDefaultEnvironment().module?.isBuiltin(id)) {
        branches.add(`if (${when}) return request;`);
        continue;
      }
      if (individual) {
        const dirs = mutable.get(id) ?? new Set<string>();
        for (const [dir] of lists) if (dir && path.posix.isAbsolute(dir)) dirs.add(dir);
        if (dirs.size > 64) return;
        mutable.set(id, dirs);
        continue;
      }
      const checks: string[] = [];
      for (const list of lists) {
        const match = list.map((name, i) => `paths[${i}] === ${quote(name)}`);
        const local = list.some((name) => !path.posix.isAbsolute(name));
        for (const cwd of local ? directories : ["/"]) {
          const answer = resolve(
            id,
            list.map((name) => path.posix.resolve(cwd, name)),
          );
          if (answer === undefined) continue;
          const tests = [`paths.length === ${list.length}`, ...match];
          if (local)
            tests.push(
              cwd === directories[0] ? "(cwd === undefined || cwd === " + quote(cwd) + ")" : "cwd === " + quote(cwd),
            );
          checks.push(`if (${tests.join(" && ")}) return ${quote(answer)};`);
          if (checks.length > 256) return;
        }
      }
      if (lists.length && !checks.length) return;
      // Node validates a relative base only when the search reaches it. An
      // unknown earlier string may already resolve, so never guess a later error.
      if (relative(id))
        checks.push(`
        if(paths.length && typeof paths[0] !== "string") {
          const error = new TypeError('The "paths" argument must be array of strings. Received an instance of Array');
          error.code = "ERR_INVALID_ARG_TYPE";
          throw error;
        }`);
      if (!checks.length) return;
      branches.add(`if (${when}) { const paths = options.paths; if (Array.isArray(paths)) { ${checks.join("\n")} } }`);
    }
  for (const [id, dirs] of mutable) {
    const code = directorySearch(id, dirs, resolve);
    if (!code) return;
    branches.add(code);
  }
  if (branches.size) return `function(request, options, cwd) { ${[...branches].join("\n")} }`;
}
