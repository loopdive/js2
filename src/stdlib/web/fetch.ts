// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10482) Scheme fetch for URLs that carry their own response. */
import { utf8Bytes } from "../encoding/utf8.js";
import { decodeBase64 } from "./base64.js";
import { Request, type RequestOptions } from "./request.js";
import { fetchedResponse, type Response } from "./response.js";
import { URL } from "./url.js";
import { globalValue } from "./values.js";

type Resource = ConstructorParameters<typeof Request>[0];
type Processor = (url: URL) => "failure" | { mimeType: object; body: Uint8Array };
declare function makeDataURLProcessor(dependencies: object): Processor;

function base64Body(data: string, encoding: string): Uint8Array {
  if (encoding !== "base64") throw new Error("Unsupported data URL encoding");
  const digits = data.replace(/==?$/, "");
  const bytes = new Uint8Array(Math.floor((digits.length * 3) / 4));
  decodeBase64(digits, bytes);
  return bytes;
}

// Keep the processor lazy. Merely checking for fetch need not initialize Node's MIME parser.
let processor: Processor | undefined;

function dataURL(url: URL) {
  processor ??= makeDataURLProcessor({
    "internal/assert"(condition: boolean) {
      if (!condition) throw new Error("Expected a data URL");
    },
    "internal/errors": { codes: { ERR_ILLEGAL_CONSTRUCTOR: TypeError, ERR_INVALID_MIME_SYNTAX: TypeError } },
    "internal/encoding": {
      TextEncoder: class {
        encode(value: string) {
          return utf8Bytes(value);
        }
      },
    },
    buffer: { Buffer: { from: base64Body } },
  });
  return processor(url);
}

type Transport = (request: Request, url: URL) => Promise<Response>;
let httpTransport: Transport | undefined;
let blobTransport: Transport | undefined;
export function setHttpTransport(transport: Transport): void {
  httpTransport = transport;
}
export function setBlobTransport(transport: Transport): void {
  blobTransport = transport;
}

export function fetchFailure(message: string): never {
  throw new TypeError("fetch failed", { cause: new Error(message) });
}

async function schemeFetch(input: Resource, init?: RequestOptions | null): Promise<Response> {
  const request = new Request(input, init);
  request.signal.throwIfAborted();
  const url = new URL(request.url);
  url.hash = "";
  // Capture the registration before user code can revoke it.
  if (url.protocol === "blob:" && blobTransport && !request.integrity) return blobTransport(request, url);
  await Promise.resolve();
  request.signal.throwIfAborted();
  if (request.integrity) fetchFailure("js2 fetch cannot verify subresource integrity");
  if (url.protocol === "http:" && httpTransport) return httpTransport(request, url);
  if (url.protocol !== "data:") fetchFailure("js2 fetch has no transport for this URL");
  const decoded = dataURL(url);
  if (decoded === "failure") fetchFailure("failed to fetch the data URL");
  return fetchedResponse(url.href, request.method === "HEAD" ? null : decoded.body, {
    statusText: "OK",
    headers: { "content-type": decoded.mimeType.toString() },
  });
}

function fetch(input: Resource, init: RequestOptions | null = null): Promise<Response> {
  return schemeFetch(input, init);
}

Object.defineProperty(globalThis, "fetch", { ...globalValue(fetch), enumerable: true });
