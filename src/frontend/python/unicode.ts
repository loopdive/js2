// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython's Unicode database for the lexer and the evaluator. No host ICU dependency. */
import { UNICODE_DATA } from "../../stdlib/generated/python-unicode.js";

type Property = (code: number, old: number) => number;
export type TextProperty = "category" | "bidirectional" | "east_asian_width" | "decomposition" | "name";
export type NumberProperty = "combining" | "mirrored" | "digit" | "decimal" | "numeric";
export const CASE_METHODS = ["title", "upper", "lower", "casefold", "swapcase", "capitalize"] as const;
export const PREDICATES = [
  "isalnum",
  "isalpha",
  "isdecimal",
  "isdigit",
  "islower",
  "isnumeric",
  "isspace",
  "istitle",
  "isupper",
  "isidentifier",
  "isprintable",
] as const;
type CaseMethod = (typeof CASE_METHODS)[number];
type Predicate = (typeof PREDICATES)[number];
interface Database
  extends Record<TextProperty | NumberProperty, Property>, Record<CaseMethod | Predicate, (n: number) => number> {
  memory: WebAssembly.Memory;
  buffer(): number;
  version(): number;
  lookup(length: number, old: number, sequences: number): number;
  allocate(size: number): number;
  normalize(length: number, old: number, compose: number, compatibility: number): number;
  length(): number;
  release(): void;
}

let instance: Database | undefined;
function database(): Database {
  if (!instance) {
    const bytes = Uint8Array.from(atob(UNICODE_DATA), (c) => c.charCodeAt(0));
    instance = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as unknown as Database;
  }
  return instance;
}

function read(address: number): string {
  const bytes = new Uint8Array(database().memory.buffer, address);
  return String.fromCharCode(...bytes.subarray(0, bytes.indexOf(0)));
}
export const unicodeVersion = () => read(database().version());

/** Only lookup() can return a named sequence, never a source escape. */
export function characterByName(name: string, old = false, sequences = false): string | undefined {
  if (!name.length || name.length > 256 || /[^\x20-\x7e]/.test(name)) return;
  const db = database();
  const address = db.buffer();
  const bytes = new Uint8Array(db.memory.buffer, address, name.length);
  for (let i = 0; i < name.length; i++) bytes[i] = name.charCodeAt(i);
  const code = db.lookup(name.length, +old, +sequences);
  if (code >= 0) return String.fromCodePoint(code);
  if (code !== -1) return String.fromCharCode(...new Uint16Array(db.memory.buffer, address, -code));
  return;
}
export function unicodeText(property: TextProperty, code: number, old: boolean): string | undefined {
  const address = database()[property](code, +old);
  return address ? read(address) : undefined;
}
export function unicodeNumber(property: NumberProperty, code: number, old: boolean): number | undefined {
  const value = database()[property](code, +old);
  return Number.isNaN(value) ? undefined : value;
}

/** Pass UCS-4 to CPython. Its allocator can grow Wasm memory, so read each view after allocation. */
function send(text: string): number {
  const db = database();
  const input = db.allocate(text.length);
  if (!input) throw Error("Unicode string input allocation failed");
  const codes = new Uint32Array(db.memory.buffer, input, text.length);
  let count = 0;
  for (const char of text) codes[count++] = char.codePointAt(0)!;
  return count;
}
export function normalized(text: string, form: string, old: boolean): string {
  if (!text) return text;
  return receive(database().normalize(send(text), +old, +form.endsWith("C"), +form.includes("K")));
}
export function testText(text: string, method: Predicate): boolean {
  return !!database()[method](send(text));
}
export function mapCase(text: string, method: CaseMethod): string {
  if (!text) return text;
  // Avoid allocating the Unicode database for the common ASCII case.
  if ((method === "lower" || method === "upper") && !/[\x80-\uffff]/.test(text))
    return method === "lower" ? text.toLowerCase() : text.toUpperCase();
  return receive(database()[method](send(text)));
}
function receive(output: number): string {
  const db = database();
  if (!output) throw Error("Unicode string failed");
  try {
    const result = new Uint32Array(db.memory.buffer, output, db.length());
    let s = "";
    for (let i = 0; i < result.length; i += 4096) s += String.fromCodePoint(...result.subarray(i, i + 4096));
    return s;
  } finally {
    db.release();
  }
}
