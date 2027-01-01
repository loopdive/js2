// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { getDefaultEnvironment } from "../../env.js";

/** Node commands use the default ESM conditions with require(esm) enabled.
 * Bundlers additionally recognize "module" for exports (#6855). */
export interface ExportConditions {
  readonly exports: ReadonlySet<string>;
  readonly imports: ReadonlySet<string>;
}
function bundler(platform: "node" | "browser"): ExportConditions {
  const imports = new Set([platform, "import", "default"]);
  return { imports, exports: new Set(["module", ...imports]) };
}
const command = new Set(["node", "import", "module-sync", "node-addons", "default"]);
export const COMMAND_CONDITIONS: ExportConditions = { imports: command, exports: command };
export const NODE_CONDITIONS = bundler("node");
export const PAGE_CONDITIONS = bundler("browser");

interface Problem {
  code: "ERR_INVALID_PACKAGE_TARGET" | "ERR_INVALID_PACKAGE_CONFIG" | "ERR_INVALID_MODULE_SPECIFIER";
  message(manifest: string, parent: string, importer?: string): string;
}
type Target = string | null | Problem;
interface Match {
  key: string;
  substitution?: string;
  conditions: ReadonlySet<string>;
}

/** URL conversion happens after array selection. An encoded slash is a
 * finalization error and must not make a later alternative eligible. */
function finalize(target: Target, conditions: ReadonlySet<string>): Target {
  if (conditions !== command || typeof target !== "string" || !target.startsWith("./") || !target.includes("%"))
    return target;
  if (/%2f|%5c/i.test(target))
    return {
      code: "ERR_INVALID_MODULE_SPECIFIER",
      message: (manifest, parent, importer = parent) => {
        const url = getDefaultEnvironment().url!;
        const file = new url.URL(target, url.pathToFileURL(manifest, { windows: false }));
        return `Invalid module "${file.pathname}" must not include encoded "/" or "\\" characters imported from ${importer}`;
      },
    };
  try {
    return decodeURIComponent(target);
  } catch {
    return null;
  }
}

export function invalidManifest(specifier: string): Problem {
  return {
    code: "ERR_INVALID_PACKAGE_CONFIG",
    message: (file, parent) =>
      `Invalid package config ${file} while importing ${JSON.stringify(specifier)} from ${parent}.`,
  };
}

function configError(reason: string): Problem {
  return {
    code: "ERR_INVALID_PACKAGE_CONFIG",
    message: (manifest, parent) => {
      const base = getDefaultEnvironment().url?.pathToFileURL(parent, { windows: false }).href;
      return "Invalid package config " + manifest + " while importing " + base + ". " + reason;
    },
  };
}

function invalidSegment(path: string) {
  // Decode only the characters that may spell a forbidden segment.
  // Encoded separators are checked separately, after fallback selection.
  const text = path.includes("%")
    ? path.replace(/%([a-f\d]{2})/gi, (pair, hex) => {
        const char = String.fromCharCode(parseInt(hex, 16));
        return /[.a-z_]/i.test(char) ? char : pair;
      })
    : path;
  return /(?:^|[\\/])(?:\.{1,2}|node_modules)(?:[\\/]|$)/i.test(text);
}

function validate(value: unknown, { key, substitution }: Match): Problem | undefined {
  const internal = key.startsWith("#");
  const field = internal ? "imports" : "exports";
  if (typeof value === "string" && value.startsWith("./")) {
    if (!invalidSegment(value.slice(2))) {
      if (!substitution || !invalidSegment(substitution)) return;
      const request = key.replace("*", () => substitution);
      return {
        code: "ERR_INVALID_MODULE_SPECIFIER",
        message: (manifest, parent) =>
          `Invalid module "${request}" request is not a valid match in pattern "${key}" for the "${field}" resolution of ${manifest} imported from ${parent}`,
      };
    }
  } else if (internal && typeof value === "string" && !/^(?:\/|\.\.\/|[a-z][a-z\d+.-]*:)/i.test(value)) return;
  const target = String(value);
  const label =
    (key === "." ? "main " : "") +
    "target " +
    JSON.stringify(target) +
    " defined" +
    (key === "." ? "" : " for '" + key + "'");
  const hint = !internal && target && !target.startsWith("./") ? '; targets must start with "./"' : "";
  return {
    code: "ERR_INVALID_PACKAGE_TARGET",
    message: (manifest, parent) =>
      `Invalid "${field}" ${label} in the package config ${manifest} imported from ${parent}${hint}`,
  };
}

/** Only invalid targets and explicit null allow an array to try the next
 * candidate. File existence is checked after the selection has finished. */
function select(value: unknown, match: Match, depth = 0): Target | undefined {
  if (depth > 32 || value === null) return null;
  const { conditions, substitution } = match;
  if (Array.isArray(value)) {
    let fallback: Target | undefined = value.length ? undefined : null;
    for (const entry of value) {
      const target = select(entry, match, depth + 1);
      if (target === undefined) continue;
      if (target === null || (typeof target === "object" && target.code === "ERR_INVALID_PACKAGE_TARGET"))
        fallback = target;
      else return target;
    }
    return fallback;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    if (conditions === command && keys.some((key) => /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 0xffffffff))
      return configError('"exports" cannot contain numeric property keys.');
    for (const key of keys) {
      if (!conditions.has(key)) continue;
      const target = select((value as Record<string, unknown>)[key], match, depth + 1);
      if (target !== undefined) return target;
    }
    return;
  }
  if (conditions === command) {
    const problem = validate(value, match);
    if (problem) return problem;
  }
  if (typeof value === "string") return substitution === undefined ? value : value.replaceAll("*", () => substitution);
}

/** Exact entries always win. Prefer the longest prefix before the star,
 * breaking ties by the length of the suffix. */
export function matchSubpathImports(map: Record<string, unknown>, id: string, conditions: ReadonlySet<string>): Target {
  if (Object.hasOwn(map, id) && !id.includes("*") && (conditions !== command || !id.endsWith("/")))
    return finalize(select(map[id], { key: id, conditions }) ?? null, conditions);
  let best = "",
    prefix = -1;
  for (const key of Object.keys(map)) {
    const star = key.indexOf("*");
    if (star < 0 || star !== key.lastIndexOf("*") || id.length < key.length) continue;
    if (star < prefix || (star === prefix && key.length <= best.length)) continue;
    if (!id.startsWith(key.slice(0, star)) || !id.endsWith(key.slice(star + 1))) continue;
    best = key;
    prefix = star;
  }
  if (!best) return null;
  return finalize(
    select(map[best], {
      key: best,
      substitution: id.slice(prefix, id.length - best.length + prefix + 1),
      conditions,
    }) ?? null,
    conditions,
  );
}

export function exportTarget(field: unknown, subpath: string, conditions: ReadonlySet<string>): Target {
  if (field && typeof field === "object" && !Array.isArray(field)) {
    const keys = Object.keys(field);
    if (keys.some((key) => key.startsWith("."))) {
      if (conditions === command && keys.some((key) => !key.startsWith(".")))
        return configError(
          `"exports" cannot contain some keys starting with '.' and some not. The exports object must either be an object of package subpath keys or an object of main entry condition name keys only.`,
        );
      return matchSubpathImports(field as Record<string, unknown>, subpath, conditions);
    }
  }
  return subpath === "." ? finalize(select(field, { key: ".", conditions }) ?? null, conditions) : null;
}
