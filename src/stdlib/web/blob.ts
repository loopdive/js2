// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `Blob` and `File` (File API §3 and §4). */
import { type ReadableStream, streamOf } from "./streams.js";
import { utf8Bytes } from "../encoding/utf8.js";
import { utf8Document } from "./utf8-text.js";
import { argumentCount, bytesOf, concatenate, globalClass, isObject, text } from "./values.js";

interface BlobOptions {
  readonly type?: string;
  readonly endings?: "transparent" | "native";
}

const contents = new WeakMap<Blob, Uint8Array<ArrayBuffer>>();

/** The bytes of a Blob, which nobody may change. */
export const contentOf = (blob: Blob): Uint8Array<ArrayBuffer> => contents.get(blob)!;

const mimeType = (type: unknown): string => {
  const spelled = `${type as string}`;
  return /[^ -~]/.test(spelled) ? "" : spelled.toLowerCase();
};

const offset = (value: number | undefined, size: number, missing: number): number => {
  if (value === undefined) return missing;
  const whole = Math.trunc(Number(value)) || 0;
  return whole < 0 ? Math.max(size + whole, 0) : Math.min(whole, size);
};

class Blob {
  readonly #type: string;

  constructor(parts: Iterable<unknown> = [], options: BlobOptions | null = {}) {
    if (!isObject(parts) || typeof parts[Symbol.iterator] !== "function")
      throw new TypeError('The "sources" argument must be an instance of Sequence.');
    const endsNatively = options?.endings === "native";
    const chunks = Array.from(parts, (part) => {
      if (part instanceof Blob) return contentOf(part);
      return bytesOf(part) ?? utf8Bytes(endsNatively ? text(part).replace(/\r\n?/g, "\n") : text(part));
    });
    contents.set(this, concatenate(chunks));
    this.#type = mimeType(options?.type ?? "");
  }

  get size(): number {
    return contentOf(this).length;
  }

  get type(): string {
    return this.#type;
  }

  slice(start?: number, end?: number, type: string = ""): Blob {
    const bytes = contentOf(this);
    const from = offset(start, bytes.length, 0);
    return new Blob([bytes.subarray(from, Math.max(from, offset(end, bytes.length, bytes.length)))], { type });
  }

  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return contentOf(this).slice();
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return contentOf(this).slice().buffer;
  }

  async text(): Promise<string> {
    return utf8Document(contentOf(this));
  }

  stream(): ReadableStream {
    return streamOf(contentOf(this).slice());
  }
}

class File extends Blob {
  readonly #name: string;
  readonly #lastModified: number;

  constructor(parts: Iterable<unknown>, name: string, options: (BlobOptions & { lastModified?: number }) | null = {}) {
    argumentCount(arguments, 2, 'The "fileBits" and "fileName" arguments must be specified');
    super(parts, options);
    this.#name = text(name);
    const modified = options?.lastModified;
    this.#lastModified = modified === undefined ? Date.now() : Math.trunc(Number(modified)) || 0;
  }

  get name(): string {
    return this.#name;
  }

  get lastModified(): number {
    return this.#lastModified;
  }
}

Object.defineProperty(globalThis, "Blob", globalClass(Blob));
Object.defineProperty(globalThis, "File", globalClass(File));

export { Blob, File };
