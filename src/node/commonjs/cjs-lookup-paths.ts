// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import { getDefaultEnvironment } from "../../env.js";
import { isWrapperName, memberName, wrapperNames } from "./cjs-wrapper-names.js";
import { CreatedRequire } from "./cjs-created-require.js";
import { ts } from "../../ts-api.js";
import { REQUEST_LIMIT } from "./cjs-request-data.js";
import type { RequestContext } from "./cjs-request-values.js";

/** Directories in the guest, without the build machine's NODE_PATH, home or global installation. */
export function lookupPaths(filename: string, id: string) {
  if (getDefaultEnvironment().module?.isBuiltin(id)) return null;
  const folder = path.posix.dirname(filename);
  if (id === "." || id.startsWith("./") || id.startsWith("..")) return [folder];
  return modulePaths(folder);
}

export function modulePaths(folder: string) {
  const result = [];
  for (;;) {
    if (path.posix.basename(folder) !== "node_modules") result.push(path.posix.join(folder, "node_modules"));
    const parent = path.posix.dirname(folder);
    if (parent === folder) return result;
    folder = parent;
  }
}

function access(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

export function isLocalResolve(resolve: ts.Expression) {
  if (!access(resolve) || memberName(resolve) !== "resolve") return false;
  const source = resolve.getSourceFile();
  if (ts.isExternalModule(source))
    return CreatedRequire.of(source)?.unsupported.some(
      (use) => use.what === "require.resolve" && use.node === (use.isCallee ? resolve : resolve.expression),
    );
  return isWrapperName(resolve.expression, "require", source) && !wrapperNames(source).replaced.has("require");
}

/** Candidate directories from the original call. A list can be reordered
 * before it is read, so keep its entries and let the guest select the index. */
export function lookupDirectories(
  init: ts.CallExpression,
  context: RequestContext,
  names: (arg: ts.Expression) => readonly string[] | undefined,
) {
  const parents = context.created?.parents(init, "paths");
  const callee = init.expression;
  if (init.arguments.length !== 1) return;
  if (!parents && (!access(callee) || memberName(callee) !== "paths" || !isLocalResolve(callee.expression))) return;
  const ids = names(init.arguments[0]!);
  if (!ids) return;
  const paths = new Set<string>();
  for (const parent of parents ?? [init.getSourceFile().fileName]) {
    const file = context.filename(parent);
    if (!file) return;
    for (const id of ids)
      for (const dir of lookupPaths(file, id) ?? []) {
        paths.add(dir);
        if (paths.size > REQUEST_LIMIT) return;
      }
  }
  return paths;
}
