// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { projectGuestFilename } from "../../../src/resolve/keyed-project-graph.ts";
import type { ModuleResolver } from "../../../src/resolve.ts";
import { ts } from "../../../src/ts-api.ts";
import { dataModule } from "../../../src/node/resolve/data-url.ts";
import { fileTarget, type LocalTarget } from "../../../src/node/resolve/node-import-target.ts";
import { requestedAttributes, requestedType } from "../../../src/shared/requested-module.ts";
import { sourceError } from "./unverified.mts";

type Failure = Exclude<LocalTarget, { file: string }>;
const reject = (code: string, message: string, url: string | null = null): Failure => ({ code, message, url });

// Only a proven package miss has an answer here. A missing export file
// needs a URL and an unresolved edge can still be an unavailable module.
export function missingPackage(resolver: ModuleResolver, root: string, file: string, id: string): Failure | undefined {
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.-]+)*$/.test(id)) return;
  const target = resolver.dynamicPackage(id, file);
  if (!target || typeof target === "string" || !("code" in target) || target.code !== "ERR_MODULE_NOT_FOUND") return;
  const owner = projectGuestFilename(root, file);
  if (owner && target.message.endsWith(" imported from " + owner))
    return reject(target.code, target.message.slice(0, -owner.length) + file, "");
}

// Leave getters, spreads and dynamic values to the actual import operation.
// Node checks unknown attribute names before it checks the type.
function attributes(arg: ts.Expression, href: string, format: "javascript" | "json" | undefined) {
  const entries = requestedAttributes(arg, true);
  if (!entries) return;
  const values = new Map<string, string>();
  for (const [name, value] of entries) {
    if (!ts.isStringLiteralLike(value) || name.text === "__proto__") return;
    values.set(name.text, value.text);
  }
  const unsupported = (key: string, value: string) =>
    reject(
      "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
      `Import attribute "${key}" with value "${value}" is not supported in ${href}`,
    );
  const type = values.get("type");
  // Node consults its module cache by URL and type first. A cache hit
  // can bypass an otherwise invalid extra key on a matching request.
  if (format && (type ?? "javascript") === format && (values.size > 1 || (format === "javascript" && values.size > 0)))
    return;
  for (const [name, value] of values) if (name !== "type") return unsupported(name, value);
  if (!format || type === undefined) return "javascript";
  return type === "json" ? type : unsupported("type", type);
}

/** A hook may load valid JavaScript from a JSON URL. Only a guest resolution
 * on a lazy edge can confirm this choice before the module executes. */
export function staticFormat(file: string, request: ts.ImportDeclaration | ts.ExportDeclaration, hooks: boolean) {
  if (!file.endsWith(".json")) return request.attributes ? undefined : "module";
  if (request.attributes?.token === ts.SyntaxKind.WithKeyword && requestedType(request.moduleSpecifier!) === "json")
    return "json";
  if (hooks && !request.attributes && !sourceError(file, readFileSync(file, "utf8"))) return "hook";
}

export function dynamicTarget(file: string, call: ts.CallExpression): LocalTarget | undefined {
  const href = pathToFileURL(file).href;
  const type = attributes(call.arguments[0]!, href, file.endsWith(".json") ? "json" : "javascript");
  return typeof type === "string" ? fileTarget(file, href, type) : type;
}

type Embedded = { file: string; source?: string } | Failure;

function resolveData(url: URL, arg: ts.Expression): Embedded | undefined {
  const { href, pathname } = url;
  const data = dataModule(url);
  if (data?.format === "invalid") return reject("ERR_INVALID_URL", "Invalid URL", href);
  const known = data && pathname.includes(",");
  const type = attributes(arg, href, known ? data.format : undefined);
  if (typeof type !== "string") return type;
  // Unknown formats ignore the type but still reject other attribute keys.
  if (!known) {
    const mime = /^data:([^/]+\/[^;,]+)(?:;[^,]*)?,/.exec(href)?.[1] ?? null;
    if (mime === "application/wasm") return;
    return reject("ERR_UNKNOWN_MODULE_FORMAT", `Unknown module format: ${mime} for URL ${href}`);
  }
  const target = fileTarget(href, href, type, data.format === "json");
  if ("code" in target || data.format === "json") return target;
  return { file: href, source: data.text };
}

/** A dynamic load can reject before the module executes. An invalid
 * static child rejects its importer too. Do not select among competing
 * link errors or resolve a relative path against an opaque URL. */
export function embeddedTarget(name: string, arg: ts.Expression): Embedded | undefined {
  const url = URL.parse(name);
  if (url?.protocol !== "data:") return;
  const result = resolveData(url, arg);
  if (!result || !("file" in result) || result.source === undefined || !ts.isCallExpression(arg.parent)) return result;
  const error = sourceError(url.href, result.source);
  if (error !== undefined)
    return error.startsWith("SyntaxError: ") ? reject("SyntaxError", error.slice("SyntaxError: ".length)) : undefined;
  if (!result.source.includes("data:")) return result;
  const parsed = ts.createSourceFile(url.href, result.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const children = parsed.statements.flatMap((node) =>
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
      ? [node.moduleSpecifier]
      : [],
  );
  const child = children[0];
  if (children.length === 1 && child && ts.isStringLiteral(child) && /^data:/i.test(child.text)) {
    const target = resolveData(new URL(child.text), child);
    if (target && "code" in target) return target;
  }
  return result;
}
