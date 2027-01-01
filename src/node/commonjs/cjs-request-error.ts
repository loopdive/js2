// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A request the linker can prove invalid even without looking for a file. */
import { getDefaultEnvironment } from "../../env.js";

export interface RequestError {
  readonly code: "ERR_UNKNOWN_BUILTIN_MODULE" | "ERR_INVALID_ARG_VALUE" | "MODULE_NOT_FOUND";
  readonly message: string;
}

/** A missing implementation of a real builtin is not evidence that Node rejects its name. */
export function invalidRequire(id: string): RequestError | undefined {
  if (id === "")
    return { code: "ERR_INVALID_ARG_VALUE", message: "The argument 'id' must be a non-empty string. Received ''" };
  if (id.startsWith("node:") && getDefaultEnvironment().module?.isBuiltin(id) === false)
    return { code: "ERR_UNKNOWN_BUILTIN_MODULE", message: "No such built-in module: " + id };
  if (id.includes("\0")) return { code: "MODULE_NOT_FOUND", message: "Cannot find module '" + id + "'" };
}

/** Broken package entries can also report MODULE_NOT_FOUND. Only accept
 * a miss for this request, with the original caller first on the stack. */
export function isRequireMiss(error: unknown, id: string, caller: string): boolean {
  const failure = error as { code?: string; message?: string; requireStack?: string[] };
  if (failure?.code !== "MODULE_NOT_FOUND" || failure.requireStack?.[0] !== caller) return false;
  const names = (name: string) => failure.message?.startsWith("Cannot find module '" + name + "'\nRequire stack:");
  // A host loader such as tsx appends a slash to a final . or .. segment.
  // Keep the original spelling in the guest error and its require stack.
  return !!(names(id) || (/(?:^|\/)\.{1,2}$/.test(id) && names(id + "/")));
}

/** Construct a new error in the guest on each call, after all argument effects. */
export function throwRequestError({ code, message }: RequestError): string {
  const name = code === "ERR_INVALID_ARG_VALUE" ? "TypeError" : "Error";
  return `const error = new ${name}(${JSON.stringify(message)}); error.code = "${code}"; throw error;`;
}

/** Like internal/modules/helpers.getRequireStack, walk the first parents at the time of failure.
 * Resolution follows the owning module, even when its require runs after cache eviction. */
export function requireStackSource(parent = "cursor.parent"): string {
  return `const stack = [];
    const seen = [];
    for (let cursor = owner; cursor && !seen.includes(cursor); cursor = ${parent}) {
      seen.push(cursor);
      stack.push(cursor.filename || cursor.id);
    }`;
}

export function missingModule(parent = "cursor.parent"): string {
  return `function missingModule(id, owner, parents) {
    ${requireStackSource(parent)}
    const error = new Error("Cannot find module '" + id + "'" +
      (stack.length ? "\\nRequire stack:\\n- " + stack.join("\\n- ") : ""));
    error.code = "MODULE_NOT_FOUND";
    error.requireStack = stack;
    throw error;
  }`;
}
