// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `FormData` (XMLHttpRequest Standard §5) and its text as `multipart/form-data` (RFC 7578). */
import { Blob, contentOf, File } from "./blob.js";
import { utf8Bytes } from "../encoding/utf8.js";
import { utf8Text } from "./utf8-text.js";
import { concatenate, argumentCount, globalClass, text } from "./values.js";

type FormValue = string | File;

const needs = (member: string, count: number, present: number): string =>
  `FormData.${member}: ${count} argument${count === 1 ? "" : "s"} required, but only ${present} found.`;

/** A Blob becomes a File; one that is a File keeps its name unless `filename` is given. */
function formValue(value: unknown, filename: string | undefined, member: string): FormValue {
  if (!(value instanceof Blob)) {
    if (filename === undefined) return text(value);
    throw new TypeError(`FormData.${member}: Expected value ("${text(value)}") to be an instance of Blob.`);
  }
  if (value instanceof File && filename === undefined) return value;
  const lastModified = value instanceof File ? value.lastModified : undefined;
  return new File([value], filename ?? "blob", { type: value.type, lastModified });
}

class FormData {
  #entries: [string, FormValue][] = [];

  constructor(form: undefined = undefined) {
    if (form !== undefined)
      throw new TypeError("FormData constructor: Argument 1 could not be converted to one of: undefined.");
  }

  append(name: string, value: unknown, filename?: string): void {
    argumentCount(arguments, 2, needs("append", 2, arguments.length));
    this.#entries.push([text(name), formValue(value, filename === undefined ? undefined : text(filename), "append")]);
  }

  delete(name: string): void {
    argumentCount(arguments, 1, needs("delete", 1, 0));
    const removed = text(name);
    this.#entries = this.#entries.filter(([key]) => key !== removed);
  }

  get(name: string): FormValue | null {
    argumentCount(arguments, 1, needs("get", 1, 0));
    const wanted = text(name);
    return this.#entries.find(([key]) => key === wanted)?.[1] ?? null;
  }

  getAll(name: string): FormValue[] {
    argumentCount(arguments, 1, needs("getAll", 1, 0));
    const wanted = text(name);
    return this.#entries.filter(([key]) => key === wanted).map(([, value]) => value);
  }

  has(name: string): boolean {
    argumentCount(arguments, 1, needs("has", 1, 0));
    const wanted = text(name);
    return this.#entries.some(([key]) => key === wanted);
  }

  set(name: string, value: unknown, filename?: string): void {
    argumentCount(arguments, 2, needs("set", 2, arguments.length));
    const key = text(name);
    const entry: [string, FormValue] = [
      key,
      formValue(value, filename === undefined ? undefined : text(filename), "set"),
    ];
    const first = this.#entries.findIndex(([other]) => other === key);
    if (first < 0) this.#entries.push(entry);
    else
      this.#entries = this.#entries.flatMap((old, index) => (index === first ? [entry] : old[0] === key ? [] : [old]));
  }

  forEach(callback: (value: FormValue, name: string, form: FormData) => void, receiver?: unknown): void {
    if (typeof callback !== "function")
      throw new TypeError("Failed to execute 'forEach' on 'FormData': parameter 1 is not of type 'Function'.");
    for (const [name, value] of this.entries()) Reflect.apply(callback, receiver, [value, name, this]);
  }

  /** Follows entries that are added meanwhile. */
  *entries(): Generator<[string, FormValue]> {
    for (let index = 0; index < this.#entries.length; index++) {
      const [name, value] = this.#entries[index]!;
      yield [name, value];
    }
  }

  *keys(): Generator<string> {
    for (const [name] of this.entries()) yield name;
  }

  *values(): Generator<FormValue> {
    for (const [, value] of this.entries()) yield value;
  }
}

Object.defineProperty(globalThis, "FormData", globalClass(FormData, true));

const quoted = (name: string): string => name.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");

const lines = (value: string): string => value.replace(/\r\n?|\n/g, "\r\n");

export function writeMultipart(form: FormData, boundary: string): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  form.forEach((value, name) => {
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(lines(name))}"`;
    if (typeof value === "string") chunks.push(utf8Bytes(`${head}\r\n\r\n${lines(value)}\r\n`));
    else
      chunks.push(
        utf8Bytes(
          `${head}; filename="${quoted(value.name)}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`,
        ),
        contentOf(value),
        utf8Bytes("\r\n"),
      );
  });
  chunks.push(utf8Bytes(`--${boundary}--\r\n`));
  return concatenate(chunks);
}

/** Where `sought` begins in `bytes`, at `from` or after it; -1 if nowhere. */
function indexOfBytes(bytes: Uint8Array, sought: Uint8Array, from: number): number {
  for (let at = bytes.indexOf(sought[0]!, from); at >= 0; at = bytes.indexOf(sought[0]!, at + 1))
    if (sought.every((byte, index) => bytes[at + index] === byte)) return at;
  return -1;
}

const unquoted = (name: string): string => name.replace(/%0A/gi, "\n").replace(/%0D/gi, "\r").replace(/%22/g, '"');

/** The entries of a body with this `boundary`; `undefined` if it is not well formed. */
export function readMultipart(bytes: Uint8Array, boundary: string): FormData | undefined {
  const form = new FormData();
  const headEnd = utf8Bytes("\r\n\r\n");
  const delimiter = utf8Bytes(`\r\n--${boundary}`);
  let at = indexOfBytes(bytes, delimiter.subarray(2), 0);
  if (at < 0) return undefined;
  at += delimiter.length - 2;
  // "--" ends the body.
  while (!(bytes[at] === 45 && bytes[at + 1] === 45)) {
    const contentStart = indexOfBytes(bytes, headEnd, at);
    const end = contentStart < 0 ? -1 : indexOfBytes(bytes, delimiter, contentStart + 2);
    if (end < 0) return undefined;
    const head = utf8Text(bytes.subarray(at, contentStart));
    const content = bytes.subarray(contentStart + 4, Math.max(contentStart + 4, end));
    const name = /^content-disposition: *form-data;.*?[; ]name="([^"]*)"/im.exec(head)?.[1];
    if (name === undefined) return undefined;
    const filename = /^content-disposition:.*[; ]filename="([^"]*)"/im.exec(head)?.[1];
    if (filename === undefined) form.append(unquoted(name), utf8Text(content));
    else {
      const type = /^content-type: *(.*?) *$/im.exec(head)?.[1] ?? "text/plain";
      form.append(unquoted(name), new File([content], unquoted(filename), { type }));
    }
    at = end + delimiter.length;
  }
  return form;
}

export { FormData };
