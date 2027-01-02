// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The snapshots that a test has in its own text, as Vitest and Jest write them: `pretty-format`, one entry on each line.
import { mismatch } from "./checks.js";

const errorText = (error) => "[" + Error.prototype.toString.call(error) + "]";
const className = (value) => value.constructor?.name || "Object";

/** What stands before the entries of a value and which ones it has. */
function entriesOf(value, write) {
  const tag = Object.prototype.toString.call(value).slice("[object ".length, -1);
  if (Array.isArray(value) || ArrayBuffer.isView(value) || tag === "Arguments") {
    const name = tag === "Arguments" ? tag : className(value);
    // A hole in an array has an empty line.
    const lines = Array.from(value, (entry, index) => (index in value ? write(entry) : ""));
    return { open: name === "Array" ? "[" : name + " [", close: "]", lines };
  }
  if (value instanceof Map) {
    const lines = Array.from(value, ([key, entry]) => write(key) + " => " + write(entry));
    return { open: "Map {", close: "}", lines };
  }
  if (value instanceof Set) return { open: "Set {", close: "}", lines: Array.from(value, write) };
  const symbols = Object.getOwnPropertySymbols(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );
  const lines = [...Object.keys(value).sort(), ...symbols].map((key) => write(key) + ": " + write(value[key]));
  const name = className(value);
  return { open: name === "Object" ? "{" : name + " {", close: "}", lines };
}

export function prettyFormat(value, indent = "", around = []) {
  if (typeof value === "string") return '"' + value + '"';
  if (typeof value === "bigint") return value + "n";
  if (Object.is(value, -0)) return "-0";
  if (typeof value === "function") return "[Function]";
  if (value === null || typeof value !== "object") return String(value);
  if (around.includes(value)) return "[Circular]";
  if (value instanceof Error) return errorText(value);
  if (value instanceof RegExp) return String(value).replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Date { NaN }" : value.toISOString();

  const inner = indent + "  ";
  const parents = [...around, value];
  if (typeof value.toJSON === "function") return prettyFormat(value.toJSON(), indent, parents);
  const { open, close, lines } = entriesOf(value, (entry) => prettyFormat(entry, inner, parents));
  return (
    open + lines.map((line) => "\n" + inner + line + ",").join("") + (lines.length > 0 ? "\n" + indent : "") + close
  );
}

/** The snapshot without the indentation that it has in the text of the test. */
function withoutIndentation(snapshot) {
  const lines = snapshot.replaceAll("\r\n", "\n").split("\n");
  const indentation = lines.length > 2 && lines[0].trim() === "" ? /^\s*/.exec(lines[1])[0] : "";
  const isIndented = lines.slice(1, -1).every((line) => line === "" || line.startsWith(indentation));
  const texts = isIndented ? lines.map((line) => line.replace(indentation, "")) : lines;
  return texts.join("\n").trim();
}

/** What is wrong with the value, if anything. A missing snapshot is an error, as in the frameworks' runs for CI. */
export function inlineMismatch(value, args) {
  const [snapshot] = args;
  if (typeof snapshot !== "string") return "inline snapshot: this setup needs one, and has no property matchers";
  const actual = prettyFormat(value).replaceAll("\r\n", "\n").trim();
  const expected = withoutIndentation(snapshot);
  return actual === expected ? undefined : "inline snapshot: " + mismatch(actual, expected);
}

/** Jest writes the message of an error alone. */
export const inlineMismatchInJest = (value, args, isError) =>
  isError && value instanceof Error ? inlineMismatch(value.message, args) : inlineMismatch(value, args);
