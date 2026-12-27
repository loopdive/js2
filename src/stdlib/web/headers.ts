// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `Headers` (Fetch Standard §5.1). */
import { argumentCount, globalClass, isObject, isToken, pairsOf } from "./values.js";

const NOT_A_PAIR = "Headers constructor: expected name/value pair to be length 2.";

/** `name`, in lower case. */
function fieldName(name: unknown, member: string): string {
  const spelled = `${name as string}`;
  if (!isToken(spelled))
    throw new TypeError(`Headers.${member}: ${JSON.stringify(spelled)} is an invalid header name.`);
  return spelled.toLowerCase();
}

function fieldValue(value: unknown, member: string): string {
  const trimmed = `${value as string}`.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, "");
  if (/[\0\n\r]/.test(trimmed))
    throw new TypeError(`Headers.${member}: ${JSON.stringify(trimmed)} is an invalid header value.`);
  if (/[^\0-\xff]/.test(trimmed))
    throw new TypeError(
      "Cannot convert argument to a ByteString because it has a character with a value greater than 255.",
    );
  return trimmed;
}

const byName = ([a]: [string, string], [b]: [string, string]): number => (a < b ? -1 : a > b ? 1 : 0);

/** The headers nobody may change: those of `Response.error()` and `Response.redirect()`. */
export const immutableHeaders = new WeakSet<Headers>();

class Headers {
  /** By their names in lower case, `set-cookie` apart, whose values are never joined. */
  readonly #fields = new Map<string, string>();
  #cookies: string[] = [];

  constructor(init: unknown = undefined) {
    if (init === undefined) return;
    if (!isObject(init))
      throw new TypeError(
        "Headers constructor: Argument 1 could not be converted to one of: sequence<sequence<ByteString>>, record<ByteString, ByteString>.",
      );
    for (const [name, value] of pairsOf(init, NOT_A_PAIR)) this.append(name as string, value as string);
  }

  #requireMutable(): void {
    if (immutableHeaders.has(this)) throw new TypeError("immutable");
  }

  append(name: string, value: string): void {
    argumentCount(arguments, 2, `Headers.append: 2 arguments required, but only ${arguments.length} present.`);
    const key = fieldName(name, "append");
    const added = fieldValue(value, "append");
    this.#requireMutable();
    const field = this.#fields.get(key);
    if (key === "set-cookie") this.#cookies.push(added);
    else if (field === undefined) this.#fields.set(key, added);
    else this.#fields.set(key, `${field}${key === "cookie" ? "; " : ", "}${added}`);
  }

  delete(name: string): void {
    argumentCount(arguments, 1, "Headers.delete: 1 argument required, but only 0 present.");
    const key = fieldName(name, "delete");
    this.#requireMutable();
    if (key === "set-cookie") this.#cookies = [];
    else this.#fields.delete(key);
  }

  get(name: string): string | null {
    argumentCount(arguments, 1, "Headers.get: 1 argument required, but only 0 present.");
    const key = fieldName(name, "get");
    if (key === "set-cookie") return this.#cookies.length === 0 ? null : this.#cookies.join(", ");
    return this.#fields.get(key) ?? null;
  }

  has(name: string): boolean {
    argumentCount(arguments, 1, "Headers.has: 1 argument required, but only 0 present.");
    const key = fieldName(name, "has");
    return key === "set-cookie" ? this.#cookies.length > 0 : this.#fields.has(key);
  }

  set(name: string, value: string): void {
    argumentCount(arguments, 2, `Headers.set: 2 arguments required, but only ${arguments.length} present.`);
    const key = fieldName(name, "set");
    const only = fieldValue(value, "set");
    this.#requireMutable();
    if (key === "set-cookie") this.#cookies = [only];
    else this.#fields.set(key, only);
  }

  getSetCookie(): string[] {
    return [...this.#cookies];
  }

  /** §5.1: sorted by name and combined, each cookie alone. */
  #sorted(): [string, string][] {
    const rows: [string, string][] = [];
    this.#fields.forEach((value, name) => rows.push([name, value]));
    for (const cookie of this.#cookies) rows.push(["set-cookie", cookie]);
    return rows.sort(byName);
  }

  forEach(callback: (value: string, name: string, headers: Headers) => void, receiver?: unknown): void {
    if (typeof callback !== "function")
      throw new TypeError("Failed to execute 'forEach' on 'Headers': parameter 1 is not of type 'Function'.");
    for (const [name, value] of this.#sorted()) Reflect.apply(callback, receiver, [value, name, this]);
  }

  *entries(): Generator<[string, string]> {
    yield* this.#sorted();
  }

  *keys(): Generator<string> {
    for (const [name] of this.#sorted()) yield name;
  }

  *values(): Generator<string> {
    for (const [, value] of this.#sorted()) yield value;
  }
}

Object.defineProperty(globalThis, "Headers", globalClass(Headers, true));

export { Headers };
