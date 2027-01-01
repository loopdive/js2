// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Buffer } from "node:buffer";
import { parseModule } from "../../resolve/module-specifiers.js";
import { guestEsModule, GuestModuleSyntaxError } from "./guest-esm.js";

type Template = NonNullable<ReturnType<typeof guestEsModule>>;
const constant = (value: object): Template => ({ async: false, emit: () => JSON.stringify(value) });

// WHATWG data URLs exclude the fragment but include the query in the
// payload. The serialized href is ASCII. Preserve malformed percent escapes
// and replace ill-formed UTF-8 rather than throwing in decodeURIComponent.
function body(href: string) {
  const comma = href.indexOf(",");
  if (comma < 0) return;
  const bytes = href
    .slice(comma + 1)
    .replace(/%([\da-f]{2})/gi, (_, pair: string) => String.fromCharCode(parseInt(pair, 16)));
  try {
    const decoded = /; *base64\s*$/i.test(href.slice(0, comma)) ? atob(bytes) : bytes;
    return Buffer.from(decoded, "latin1")
      .toString("utf8")
      .replace(/^\uFEFF/, "");
  } catch {
    return;
  }
}

// Only compile bodies named in the program. A new URL fragment reuses
// the factory, never the evaluated namespace. The guest still checks the
// actual MIME type and attributes against Node's loader rules at import.
export function embeddedModules(requests: Set<string>, builtins: Set<string>) {
  const modules = new Map<string, Template>();
  for (const id of requests) {
    const url = new URL(id);
    url.hash = "";
    const key = url.href;
    if (modules.has(key)) continue;
    const text = body(key);
    if (text === undefined) {
      modules.set(key, constant({ invalid: true }));
      continue;
    }
    if (url.pathname.startsWith("application/json;") || url.pathname.startsWith("application/json,")) {
      modules.set(key, constant({ json: text }));
      continue;
    }
    if (!/^\s*(text|application)\/javascript\s*[;,]/i.test(url.pathname)) continue;
    const source = parseModule("embedded.mjs", text);
    // The importer can catch an early error from an embedded module.
    // Only the guest syntax diagnostics are deferred to loading.
    try {
      modules.set(key, guestEsModule(source, builtins, requests)!);
    } catch (error) {
      if (!(error instanceof GuestModuleSyntaxError)) throw error;
      modules.set(key, constant({ syntaxError: true }));
    }
  }
  return modules;
}
