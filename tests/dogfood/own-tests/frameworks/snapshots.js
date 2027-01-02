// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Stored snapshots: a value's text, in the form of Node's `util.inspect` with one line for each entry and sorted keys,
// compared with the text that the package's repository has.
import { check, mismatch } from "./checks.js";

const LINE = 80;
const IDENTIFIER = /^[a-zA-Z_][a-zA-Z_0-9]*$/;
const ESCAPES = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", "\\": "\\\\" };

function quoted(text) {
  const quote = !text.includes("'") ? "'" : !text.includes('"') ? '"' : !/`|\$\{/.test(text) ? "`" : "'";
  const escaped = text.replace(/[\0-\x1f\\\x7f-\x9f]/g, (character) => {
    const code = character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");
    return ESCAPES[character] ?? "\\x" + code;
  });
  return quote + (quote === "'" ? escaped.replaceAll("'", "\\'") : escaped) + quote;
}

/** A long text has one line for each of its own. */
const linesOf = (text, indent) =>
  text.length > 16 && text.length > LINE - indent.length - 4
    ? text
        .split(/(?<=\n)/)
        .map(quoted)
        .join(" +\n" + indent)
    : quoted(text);

const keyText = (key) => (typeof key === "symbol" ? "[" + String(key) + "]" : IDENTIFIER.test(key) ? key : quoted(key));

/** What stands before the braces of an object: its class, unless it is a plain object or array. */
function classOf(value) {
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null) return "[Object: null prototype] ";
  const name = prototype.constructor?.name ?? "Object";
  const tag = value[Symbol.toStringTag];
  const size = value instanceof Map || value instanceof Set ? "(" + value.size + ")" : "";
  if (size === "" && (name === "Object" || name === "Array") && !tag) return "";
  return name + size + (tag && tag !== name ? " [" + tag + "]" : "") + " ";
}

export function inspect(value, indent = "") {
  if (typeof value === "string") return linesOf(value, indent);
  if (typeof value === "bigint") return value + "n";
  if (Object.is(value, -0)) return "-0";
  if (typeof value === "function") return value.name ? "[Function: " + value.name + "]" : "[Function (anonymous)]";
  if (value === null || typeof value !== "object") return String(value);
  if (value instanceof RegExp) return String(value);
  if (value instanceof Date) return value.toISOString();

  const inner = indent + "  ";
  const isArray = Array.isArray(value);
  const symbols = Object.getOwnPropertySymbols(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );
  const properties = [...Object.keys(value).slice(isArray ? value.length : 0), ...symbols].map(
    (key) => keyText(key) + ": " + inspect(value[key], inner),
  );
  const elements = isArray ? value.map((element) => inspect(element, inner)) : [];
  if (value instanceof Map)
    for (const [key, entry] of value) properties.push(inspect(key, inner) + " => " + inspect(entry, inner));
  if (value instanceof Set) for (const entry of value) properties.push(inspect(entry, inner));
  const lines = [...elements, ...properties.sort()];
  const [open, close] = isArray ? "[]" : "{}";
  return (
    classOf(value) + open + (lines.length > 0 ? "\n" + inner + lines.join(",\n" + inner) + "\n" + indent : "") + close
  );
}

const storedByFile = new Map();
export const storeSnapshots = (file, texts) => void storedByFile.set(file, texts);

/** The snapshots of one run of a test, which counts those of the same name. */
export class Snapshots {
  constructor(file, test) {
    this.texts = storedByFile.get(file) ?? {};
    this.test = test;
    this.counts = new Map();
  }
  check(value, message = "") {
    const label = message.replace(/\s+/g, " ").trim();
    const name = label === "" ? this.test : this.test + " > " + label;
    const count = (this.counts.get(name) ?? 0) + 1;
    this.counts.set(name, count);
    const key = name + " " + count;
    check(Object.hasOwn(this.texts, key), undefined, "no stored snapshot " + key);
    const actual = typeof value === "string" ? value : inspect(value);
    check(actual === this.texts[key], undefined, mismatch(actual, this.texts[key]));
  }
}
