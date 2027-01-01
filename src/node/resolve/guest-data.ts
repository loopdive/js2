// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { dataModule } from "./data-url.js";
import { parseModule } from "../../resolve/module-specifiers.js";
import { guestEsModule, GuestModuleSyntaxError } from "./guest-esm.js";

type Template = NonNullable<ReturnType<typeof guestEsModule>>;
const constant = (value: object): Template => ({ async: false, emit: () => JSON.stringify(value) });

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
    const data = dataModule(url);
    if (!data) continue;
    if (data.format !== "javascript") {
      modules.set(key, constant(data.format === "json" ? { json: data.text } : { invalid: true }));
      continue;
    }
    const source = parseModule("embedded.mjs", data.text);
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
