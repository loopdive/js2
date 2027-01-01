// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { packageTypeError } from "./package-errors.js";
import type { ModuleResolver } from "../../resolve.js";
import { join, posix } from "node:path";
import { getDefaultEnvironment } from "../../env.js";
import { requestedType, type RequestedType } from "../../shared/requested-module.js";
import type { ts } from "../../ts-api.js";
import type { projectGuestPaths } from "../../resolve/keyed-project-graph.js";

type Paths = ReturnType<typeof projectGuestPaths>;
type Owner = NonNullable<ReturnType<Paths>>;
export type LocalTarget = { file: string } | { code: string; message: string; url: string | null };

function hint(owner: Owner, id: string) {
  const { url } = getDefaultEnvironment();
  if (/^file:/i.test(id)) return "";
  const found = owner.resolve(id);
  if (!found?.startsWith("/") || !url) return "";
  if (id.startsWith("/")) return found === id ? "" : "\nDid you mean to import " + JSON.stringify(found) + "?";
  const pathname = (file: string) => url.pathToFileURL(file, { windows: false }).pathname;
  const relative = posix.relative(posix.dirname(pathname(owner.filename)), pathname(found));
  const suggested = relative.startsWith("../") ? relative : "./" + relative;
  return suggested === id ? "" : "\nDid you mean to import " + JSON.stringify(suggested) + "?";
}

// The format and the attributes must agree before the file runs. Leave
// non-literal options to the normal import operation and its getter checks.
export function fileTarget(
  file: string,
  href: string,
  type: RequestedType,
  json = file.endsWith(".json"),
): LocalTarget {
  if (json && type === "javascript")
    return {
      code: "ERR_IMPORT_ATTRIBUTE_MISSING",
      message: 'Module "' + href + '" needs an import attribute of "type: json"',
      url: null,
    };
  if (!json && type === "json")
    return {
      code: "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE",
      message: 'Module "' + href + '" is not of type "json"',
      url: null,
    };
  return { file };
}

// Node resolves local imports as exact URLs. Probe within the project,
// declining links or unusual file types where a failed probe is ambiguous.
function localTarget(
  root: string,
  owner: Owner,
  parent: string,
  arg: ts.Expression,
  id: string,
  packageTarget = false,
): LocalTarget | undefined {
  const { fs, url } = getDefaultEnvironment();
  if (!fs || !url || !/^(?:\.{1,2}(?:\/|$)|\/|file:)/i.test(id) || id.includes("\\")) return;
  try {
    const resolved = new url.URL(id, url.pathToFileURL(parent, { windows: false }));
    if (resolved.host)
      return {
        code: "ERR_INVALID_FILE_URL_HOST",
        message: 'File URL host must be "localhost" or empty on wasi',
        url: null,
      };
    if (/%(?:2f|5c)/i.test(resolved.pathname)) return;
    const path = url.fileURLToPath(resolved, { windows: false });
    if (/[\\:\0]/.test(path)) return;
    const failure = (code: string, reason: string) => ({
      code,
      message: reason + " imported from " + parent + (packageTarget ? "" : hint(owner, id)),
      url: resolved.href,
    });
    const missing = () => failure("ERR_MODULE_NOT_FOUND", "Cannot find module '" + path + "'");
    const directory = () =>
      failure("ERR_UNSUPPORTED_DIR_IMPORT", "Directory import '" + path + "' is not supported resolving ES modules");
    if (path.endsWith("/")) return directory();
    let file = root;
    let dir: boolean = true;
    for (const part of path.split("/").filter(Boolean)) {
      file = join(file, part);
      if (!dir) return missing();
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return missing();
      if (stat.isSymbolicLink()) return;
      dir = stat.isDirectory();
      if (!dir && !stat.isFile()) return;
    }
    if (dir) return directory();
    // Distinct query identities and other file formats need a loader.
    if (!resolved.search && !resolved.hash && /\.(?:[cm]?js|json)$/.test(file))
      return fileTarget(file, resolved.href, requestedType(arg));
  } catch {
    // Inaccessible files and malformed URLs are not proven misses.
  }
}

/** A package target uses the same attribute check as a relative import.
 * A missing file still reports its guest URL. Package errors have none. */
export function importTarget(
  root: string,
  owner: Owner,
  parent: string,
  arg: ts.Expression,
  id: string,
  packageFile: ModuleResolver["dynamicPackage"],
  paths: Paths,
): LocalTarget | undefined {
  if (!id || /^[./]|[:\\\0]/.test(id)) return localTarget(root, owner, parent, arg, id);
  const { module, url } = getDefaultEnvironment();
  if (module?.isBuiltin(id)) return;
  const target = packageFile(id, arg.getSourceFile().fileName);
  if (!target) return;
  if (typeof target === "string") {
    const filename = paths(target)?.filename;
    if (filename && url && /\.(?:[cm]?js|json)$/.test(target))
      return fileTarget(target, url.pathToFileURL(filename, { windows: false }).href, requestedType(arg));
    return;
  }
  if ("code" in target) return { ...target, url: packageTypeError(target.code) ? null : "" };
  const missing = paths(target.missing)?.filename;
  if (!missing) return;
  // Canonical paths prove membership. Error URLs keep repeated separators.
  const path = target.missing.startsWith(root + "/") ? target.missing.slice(root.length) : missing;
  return localTarget(root, owner, parent, arg, "file://" + path.split("/").map(encodeURIComponent).join("/"), true);
}
