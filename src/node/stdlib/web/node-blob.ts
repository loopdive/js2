// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A Node program using object URLs shares the Blob binding of node:buffer. */
import { DOMException } from "../../../stdlib/web/dom-exception.js";
import { globalValue } from "../../../stdlib/web/values.js";

type NodeBuffer = typeof import("node:buffer");
type NodeBlob = import("node:buffer").Blob;
interface NodeLoader {
  (id: "buffer"): NodeBuffer;
  (id: "url"): typeof import("node:url");
  (id: "internal/blob"): { kHandle: symbol };
}
interface BlobHandle {
  getReader(): { pull(read: (status: number, bytes?: ArrayBuffer) => void): void };
}

export let Blob: NodeBuffer["Blob"];
export let File: NodeBuffer["File"];
export let URL: typeof import("node:url").URL;
export let URLSearchParams: typeof import("node:url").URLSearchParams;
export let resolveNodeBlob: NodeBuffer["resolveObjectURL"];
let blobHandle: symbol;

export function normalUrl(value: string): string | null {
  return URL.parse(value)?.href ?? null;
}

export function installObjectURLs(load: NodeLoader): void {
  const buffer = load("buffer");
  Blob = buffer.Blob;
  File = buffer.File;
  resolveNodeBlob = buffer.resolveObjectURL;
  blobHandle = load("internal/blob").kHandle;
  Object.defineProperty(globalThis, "Blob", globalValue(Blob));
  Object.defineProperty(globalThis, "File", globalValue(File));
  const url = load("url");
  URL = url.URL;
  URLSearchParams = url.URLSearchParams;
  Object.defineProperty(globalThis, "URL", globalValue(URL));
  Object.defineProperty(globalThis, "URLSearchParams", globalValue(URLSearchParams));
}

/** The guest Blob binding completes each pull inline and hands ownership of a chunk to its reader. */
export function blobChunks(blob: NodeBlob): () => Uint8Array<ArrayBuffer> | null {
  const handle = (blob as unknown as Record<symbol, BlobHandle>)[blobHandle]!;
  const reader = handle.getReader();
  return () => {
    let chunk: Uint8Array<ArrayBuffer> | null = null;
    reader.pull((status, part) => {
      if (status < 0) throw new DOMException("The blob could not be read", "NotReadableError");
      if (part) chunk = new Uint8Array(part);
    });
    return chunk;
  };
}

/** Body and FormData need a synchronous snapshot. */
export function contentOf(blob: NodeBlob): Uint8Array<ArrayBuffer> {
  const next = blobChunks(blob);
  const bytes = new Uint8Array(blob.size);
  let offset = 0;
  for (let chunk = next(); chunk; chunk = next()) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
