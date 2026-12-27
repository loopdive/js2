// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `DOMException` (Web IDL §2.8.1). */
import { globalClass } from "./values.js";

/** The names that have a code, by it; the empty places are codes of names that are gone. */
const CODED_NAMES =
  "IndexSizeError,,HierarchyRequestError,WrongDocumentError,InvalidCharacterError,,NoModificationAllowedError," +
  "NotFoundError,NotSupportedError,InUseAttributeError,InvalidStateError,SyntaxError,InvalidModificationError," +
  "NamespaceError,InvalidAccessError,,TypeMismatchError,SecurityError,NetworkError,AbortError,URLMismatchError," +
  "QuotaExceededError,TimeoutError,InvalidNodeTypeError,DataCloneError";

const CODES: ReadonlyMap<string, number> = new Map(
  CODED_NAMES.split(",").flatMap((name, index) => (name === "" ? [] : [[name, index + 1] as const])),
);

class DOMException extends Error {
  readonly #name: string;

  constructor(message = "", options: string | { name?: string; cause?: unknown } = "Error") {
    super(`${message}`);
    const isBag = typeof options === "object" && options !== null;
    this.#name = `${isBag ? (options.name ?? "Error") : options}`;
    if (isBag && "cause" in options)
      Object.defineProperty(this, "cause", { value: options.cause, writable: true, configurable: true });
  }

  override get name(): string {
    return this.#name;
  }

  get code(): number {
    return CODES.get(this.#name) ?? 0;
  }
}

Object.defineProperty(globalThis, "DOMException", globalClass(DOMException));
for (const [name, value] of [
  ...CODES,
  ["DOMStringSizeError", 2],
  ["NoDataAllowedError", 6],
  ["ValidationError", 16],
] as const) {
  const key = `${name
    .replace("InUse", "Inuse")
    .replace(/Error$/, "")
    .replace(/(?<=[a-z])(?=[A-Z])|(?<=URL)/g, "_")
    .toUpperCase()}_ERR`;
  for (const holder of [DOMException, DOMException.prototype])
    Object.defineProperty(holder, key, { value, enumerable: true });
}

export { DOMException };
