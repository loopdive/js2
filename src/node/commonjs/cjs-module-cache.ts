// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The private cache of a WASI project that can inspect or replace CommonJS modules. */
import * as path from "path";
import { packageErrorSource, type PackageErrors } from "../resolve/package-errors.js";
import { EXPERIMENTAL_WARNING, IMPORT_TRACE, REQUIRE_ADDRESS, REQUIRE_TRACE } from "../library/generated/commonjs.js";
import { missingModule } from "./cjs-request-error.js";
import { getDefaultEnvironment } from "../../env.js";
import { LOADER_EXPORT } from "../contracts/cjs-loader-abi.js";

export const CACHE_SPECIFIER = "cjs:cache";
function warningSource(requests?: ReadonlySet<string>, startup?: "quiet" | "warn") {
  if (!startup && !requests?.size) return "";
  if (startup === "quiet") return requests?.size ? "function lookup(id,result){return result;}\n" : "";
  return `
import warningProcess from "node:process";
// Preserve changes to process.emitWarning without making the whole process object escape.
const warn = ${EXPERIMENTAL_WARNING}({emitWarning(...args) { return warningProcess.emitWarning(...args); }});
${startup ? 'warn("Package maps");' : ""}
const mappedIds = new Set(${JSON.stringify([...(requests ?? [])])});
function lookup(id, result) {
  if (mappedIds.has(id)) warn("Package maps");
  return result;
}
`;
}

// The parent accessor lives on the prototype. Its value belongs to the record, including after eviction.
export function cacheSource({
  errors,
  validateAddress,
  requests,
  startup,
  trace,
  guest,
  local,
}: {
  errors?: PackageErrors;
  validateAddress?: boolean;
  requests?: ReadonlySet<string>;
  startup?: "quiet" | "warn";
  trace?: boolean;
  guest?: boolean;
  local?: string;
}): string {
  const warning = warningSource(requests, startup);
  const creator = validateAddress
    ? `
import creatorPath from "node:path";
import { URL as creatorURL, fileURLToPath as creatorFile } from "node:url";
import { inspect as creatorInspect } from "node:util";
export const requireAddress = ${REQUIRE_ADDRESS}(creatorPath,{URL:creatorURL,fileURLToPath:creatorFile},{inspect:creatorInspect});
`
    : "";
  const mapped = errors?.length ? packageErrorSource(errors) : "";
  const tracing = trace ? 'import { tracingChannel as requireChannel } from "node:diagnostics_channel";\n' : "";
  const observers = trace
    ? `\n  trace: ${REQUIRE_TRACE}(requireChannel),` +
      (guest ? `\n  traceImport: ${IMPORT_TRACE}(requireChannel),` : "")
    : "";
  return `${warning}${mapped}${creator}${tracing}class Module {
  #parent;
  constructor(id, filename, path, parent) {
    this.id = id;
    this.path = path;
    this.exports = {};
    this.filename = filename;
    this.loaded = false;
    this.children = [];
    this.#parent = parent;
  }
  get parent() { return this.#parent; }
  set parent(value) { this.#parent = value; }
}
${local ? "const " + local : "export const registry"} = {${observers}
  record(id, filename, path, parent) { return new Module(id, filename, path, parent); },
  cache: Object.create(null),
  main: undefined,${warning ? "\n  lookup," : ""}
  missing: ${missingModule()},${
    mapped
      ? `
  mappedMissing(id, owner, file, lookup) {
    checkPackage(file, id);
    if (lookup !== undefined) return this.guest(id, owner, lookup);
    return this.missing(id, owner);
  },
  uncaught(error) { return packageErrors.has(error) ? error.toString() : error; },`
      : ""
  }
  link(parent, child) {
    const children = parent?.children;
    if (children && !children.includes(child)) children.push(child);
  },
  unlink(parent, child) {
    const children = parent?.children;
    if (!Array.isArray(children)) return;
    const index = children.indexOf(child);
    if (index >= 0) children.splice(index, 1);
  }
};
`;
}

/** Only guest paths can become cache keys. The generated import stays private to this command. */
export class ModuleCache {
  readonly declaration: string;
  readonly name: string;
  readonly main: string;
  readonly owner: string;
  readonly guest: boolean;
  readonly trace?: string;

  constructor(
    private readonly binding: string,
    private readonly filename: string,
    private readonly options: {
      entry?: boolean | "eval";
      mapped?: "entry" | "module";
      guest?: boolean;
      requests?: ReadonlySet<string>;
      paths?: readonly string[];
      trace?: boolean;
      local?: boolean;
    },
  ) {
    this.guest = !!options.guest;
    if (options.trace) this.trace = binding + ".trace";
    this.name = binding + ".cache";
    this.owner = binding + "_owner";
    this.main = binding + ".main";
    this.declaration = options.local
      ? cacheSource({ local: binding, trace: options.trace })
      : `import { registry as ${binding} } from "${CACHE_SPECIFIER}";\n`;
  }

  /** A createRequire address acts as a synthetic parent outside the cache. */
  createdOwner(): string {
    const id = JSON.stringify(this.filename);
    return `const ${this.owner} = ${this.binding}.record(${id}, ${id}, ${this.directory()});\n`;
  }

  private directory(): string {
    return JSON.stringify(this.filename.slice(0, this.filename.lastIndexOf("/")) || "/");
  }

  importer(): string {
    return `${this.binding}.importFrom(${this.owner})`;
  }
  request(id: string, lookup = false): string {
    if (!this.guest) return this.missing(id);
    if (this.options.mapped)
      return `${this.binding}.mappedMissing(${id}, ${this.owner}, ${JSON.stringify(path.posix.normalize(this.filename))}, ${lookup})`;
    return `${this.binding}.guest(${id}, ${this.owner}, ${lookup})`;
  }

  /** Resolve the argument before reporting first use. A miss throws only after the warning. */
  lookup(id: string, value: string): string {
    return this.options.requests?.size ? `${this.binding}.lookup(${id},${value})` : value;
  }

  missing(id: string): string {
    id = this.lookup(id, id);
    if (this.options.mapped)
      return `${this.binding}.mappedMissing(${id}, ${this.owner}, ${JSON.stringify(path.posix.normalize(this.filename))})`;
    return `${this.binding}.missing(${id}, ${this.owner})`;
  }

  /** A bare builtin can be shadowed in require.cache. A node: request always names the original. */
  loaderImport(specifier: string, loader: string, from: string): string | undefined {
    if (this.options.requests?.has(specifier))
      return `import { ${LOADER_EXPORT} as ${loader}_target } from ${JSON.stringify(from)};
function ${loader}(owner) {
  return ${loader}_target(${this.lookup(JSON.stringify(specifier), "owner")});
}
`;
    if (specifier.startsWith("node:") || !getDefaultEnvironment().module?.isBuiltin(specifier)) return;
    return `import { ${LOADER_EXPORT} as ${loader}_builtin } from ${JSON.stringify(from)};
function ${loader}() {
  const cached = ${this.name}[${JSON.stringify(specifier)}];
  return cached === undefined ? ${loader}_builtin() : cached.exports;
}
`;
  }

  /** Publish the record before evaluation so a cycle sees partial exports. Keep the current
   * record local even when the body deletes or replaces its own cache entry. */
  loader(evaluate: string, requireText = "", exposeRequire = false): string {
    // Node creates the eval parent outside require.cache, with a guest filename but a relative module path.
    const script = this.options.entry === "eval";
    const file = JSON.stringify(script ? this.filename.slice(0, -4) : this.filename);
    const slot = `${this.name}[${file}]`;
    const id = script ? '"[eval]"' : this.options.entry ? `parent ? ${file} : "."` : file;
    const directory = script ? '"."' : this.directory();
    const lookup = script
      ? ""
      : `const cached = ${slot};
  if (cached !== undefined) {
    ${this.binding}.link(parent, cached);
    return cached.exports;
  }`;
    return `export function ${LOADER_EXPORT}(parent) {
  ${lookup}
  ${requireText}const __cjs_module = ${this.binding}.record(${id}, ${file}, ${directory}, ${this.options.entry === true ? "parent ?? null" : "parent"});
  ${requireText || this.guest ? `const ${this.owner} = __cjs_module;` : ""}
  ${this.options.paths ? `__cjs_module.paths = ${JSON.stringify(this.options.paths)};\n  ` : ""}${exposeRequire ? "__cjs_module.require = require;" : ""}
  ${this.binding}.link(parent, __cjs_module);
  ${script ? "" : `${slot} = __cjs_module;`}
  ${this.options.entry === true ? `${this.main} ??= __cjs_module;` : ""}
  try {
    ${this.guest ? `${this.binding}.executing?.set(__cjs_module, null);` : ""}
    ${evaluate}
    __cjs_module.loaded = true;
    return __cjs_module.exports;
  } catch (error) {
    ${script ? "" : `delete ${slot};`}
    ${this.binding}.unlink(parent, __cjs_module);
    throw ${this.options.mapped === "entry" ? `parent ? error : ${this.binding}.uncaught(error)` : "error"};
  }${this.guest ? ` finally { ${this.binding}.executing?.delete(__cjs_module); }` : ""}
}
`;
  }
}
