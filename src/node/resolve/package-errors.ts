// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "node:path";
import { getDefaultEnvironment } from "../../env.js";
import { projectGuestFilename } from "../../resolve/keyed-project-graph.js";

const packageCodes = [
  "ERR_PACKAGE_PATH_NOT_EXPORTED",
  "ERR_PACKAGE_IMPORT_NOT_DEFINED",
  "ERR_INVALID_PACKAGE_TARGET",
  "ERR_INVALID_PACKAGE_CONFIG",
  "ERR_INVALID_MODULE_SPECIFIER",
] as const;

/** Keep only proven loader failures inside this command's project.
 * A missing export file has a package path and no require stack. */
export function requirePackageFailure(error: unknown, root: string, id: string): PackageFailure | undefined {
  const {
    code,
    message,
    path: location,
  } = (error ?? {}) as { code?: PackageFailure["code"]; message?: string; path?: string };
  if (!code || !message) return;
  const prefix = root + path.sep;
  if (code === "MODULE_NOT_FOUND") {
    if (id.startsWith("#") && message === "Cannot find module '" + id + "'") return { code, message };
    const file = /^Cannot find module '(.+)'$/.exec(message)?.[1];
    if (!file || !location) return;
    const target = projectGuestFilename(root, file);
    const directory = projectGuestFilename(root, location);
    if (target && directory && file.startsWith(prefix) && location.startsWith(prefix))
      return {
        code,
        message: "Cannot find module '" + file.slice(root.length).split(path.sep).join("/") + "'",
        path: directory,
      };
    return;
  }
  if (!packageCodes.some((candidate) => candidate === code)) return;
  const url = getDefaultEnvironment().url?.pathToFileURL(prefix).href;
  if (code === "ERR_INVALID_MODULE_SPECIFIER" && message.startsWith('Invalid module "file:')) {
    if (!url || !message.startsWith('Invalid module "' + url)) return;
  } else if (!message.includes(prefix) || (!message.includes("package.json") && !id.startsWith("#"))) return;
  const text = url ? message.replaceAll(url, "file:///") : message;
  return { code, message: text.replaceAll(prefix, "/") };
}

export function packageTypeError(code: string): boolean {
  return code === "ERR_INVALID_MODULE_SPECIFIER" || code === "ERR_PACKAGE_IMPORT_NOT_DEFINED";
}

/** A native loader rejection with paths already translated to the command namespace. */
export interface PackageFailure {
  code:
    | "ERR_PACKAGE_MAP_KEY_NOT_FOUND"
    | "ERR_PACKAGE_MAP_EXTERNAL_FILE"
    | (typeof packageCodes)[number]
    | "MODULE_NOT_FOUND";
  path?: string;
  message: string;
  /** A bad map fails once, then behaves like an empty map. */
  invalid?: { message: string; syntax?: string };
}

export type PackageErrors = { parent: string; id: string; failure: PackageFailure }[];

export type StaticFiles = ReadonlyMap<
  string,
  {
    startsAsCommonJs: boolean;
    imports: ReadonlyMap<string, string>;
    requires: ReadonlySet<string>;
  }
>;

/** Link the static closure of one root. Dynamic edges are attached later and
 * CommonJS requires are evaluated by the module body, never by the ES linker. */
export function staticDependencies(entry: string, files: StaticFiles) {
  const reachable = new Set([entry]);
  for (const name of reachable) {
    const file = files.get(name);
    if (file && !file.startsAsCommonJs)
      for (const [id, target] of file.imports) if (!file.requires.has(id)) reachable.add(target);
  }
  return reachable;
}

/** Only static ES dependencies participate in linking before evaluation. A lazy require may never run. */
export class StaticPackageImports {
  private readonly imports = new Map<string, string | undefined>();
  constructor(readonly quiet: boolean) {}

  record(file: string, error?: string) {
    if (!this.imports.get(file)) this.imports.set(file, error);
  }

  startup(entry: string, files: StaticFiles) {
    if (!this.imports.size) return;
    const reachable = staticDependencies(entry, files);
    let used = false;
    for (const [file, error] of this.imports) {
      if (!reachable.has(file)) continue;
      if (error) return { error };
      used = true;
    }
    return used ? { quiet: this.quiet } : undefined;
  }
}

/** A Node loader error keeps the original code in its diagnostic string. */
export const errorCodeSource = `error.code = code;
  Object.defineProperty(error, "toString", { configurable: true, writable: true, value() {
    return this.name + " [" + code + "]: " + this.message;
  }});`;

/** Keep the pending error and error identity private to one instantiated command. */
export function packageErrorSource(errors: PackageErrors): string {
  const cases = errors.map(
    ({ parent, id, failure }) =>
      `if (file === ${JSON.stringify(parent)} && id === ${JSON.stringify(id)}) rejectPackage(${JSON.stringify(failure.code)}, ${JSON.stringify(failure.message)}, ${packageTypeError(failure.code)}, ${JSON.stringify(failure.path)});`,
  );
  const invalid = errors.find(({ failure }) => failure.invalid)?.failure.invalid;
  return `let invalidMap = ${JSON.stringify(invalid?.message)};
const packageErrors = new WeakSet();
function rejectPackage(code, message, type, path) {
  let error;
  if (invalidMap !== undefined) {
    error = new SyntaxError(invalidMap);${invalid?.syntax ? `\n    error.cause = new SyntaxError(${JSON.stringify(invalid.syntax)});` : ""}
    invalidMap = undefined;
    code = "ERR_PACKAGE_MAP_INVALID";
  } else {
    error = type ? new TypeError(message) : new Error(message);
    if (path !== undefined) error.path = path;
  }
  ${errorCodeSource}
  packageErrors.add(error);
  throw error;
}
function checkPackage(file, id) {
  ${cases.join("\n  ")}
}
`;
}
