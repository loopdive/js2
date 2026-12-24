// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The line node's console prints for its arguments (`util.format`). `%o` prints as `%O`. */
import {
  BUILT_IN_CLASSES,
  enumerableKeys,
  getOwnPropertyDescriptor,
  getPrototypeOf,
  hasOwn,
  isInstance,
} from "./built-ins.js";
import { inspect, inspectValue } from "./inspect.js";
import { numberText, primitiveText } from "./primitive.js";
import { newPrinter } from "./printer.js";

/** What `%d` writes. */
function numberDirective(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  return typeof value === "symbol" ? "NaN" : numberText(Number(value));
}

/** What `%i` writes. */
function integerDirective(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  return typeof value === "symbol" ? "NaN" : numberText(parseInt(value as string));
}

/** What `%f` writes. */
function floatDirective(value: unknown): string {
  return typeof value === "symbol" ? "NaN" : numberText(parseFloat(value as string));
}

/** What `%j` writes. */
function jsonDirective(value: unknown): string {
  try {
    return String(JSON.stringify(value));
  } catch (error) {
    if (isCircular(value, [])) return "[Circular]";
    throw error;
  }
}

/** Whether the objects in `value` lead back to one of `around`. */
function isCircular(value: unknown, around: readonly unknown[]): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (around.includes(value)) return true;
  return enumerableKeys(value).some((key) => isCircular((value as Record<string, unknown>)[key], [...around, value]));
}

/** Whether the program says how `value` becomes a string: a method of its own or of a class that is no built-in. */
function writesItself(value: object): boolean {
  if (isInstance(value, Error)) return true;
  for (const key of ["toString", Symbol.toPrimitive]) {
    let holder: object | null = value;
    while (holder !== null && !hasOwn.call(holder, key)) holder = getPrototypeOf(holder);
    if (holder === null) continue;
    const maker = getOwnPropertyDescriptor(holder, "constructor")?.value;
    if (holder === value || typeof maker !== "function" || !BUILT_IN_CLASSES.includes(maker.name)) return true;
  }
  return false;
}

function textDirective(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "bigint" || typeof value === "number") return primitiveText(value);
  if (typeof value !== "object" || value === null || writesItself(value)) return String(value);
  return inspectValue(newPrinter(0), value, 0);
}

/** What the directive `letter` writes for `value`; undefined where there is no such directive. */
function directive(letter: string, value: unknown): string | undefined {
  switch (letter) {
    case "s":
      return textDirective(value);
    case "d":
      return numberDirective(value);
    case "i":
      return integerDirective(value);
    case "f":
      return floatDirective(value);
    case "j":
      return jsonDirective(value);
    case "o":
    case "O":
      return inspect(value);
    case "c":
      return "";
    default:
      return undefined;
  }
}

export function format(args: readonly unknown[]): string {
  const [first] = args;
  let next = 0;
  let line = "";
  if (typeof first === "string") {
    next = 1;
    let start = 0;
    for (let i = 0; args.length > 1 && i < first.length - 1; i++) {
      if (first[i] !== "%") continue;
      const letter = first[++i]!;
      const isPercent = letter === "%";
      const written = isPercent ? "%" : next < args.length ? directive(letter, args[next]) : undefined;
      if (written === undefined) continue;
      if (!isPercent) next++;
      line += first.slice(start, i - 1) + written;
      start = i + 1;
    }
    line += first.slice(start);
  }
  for (; next < args.length; next++) {
    const value = args[next];
    line += (next > 0 ? " " : "") + (typeof value === "string" ? value : inspect(value));
  }
  return line;
}
