// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) The body of a request or a response (Fetch Standard §5.2 and §5.3). */
import { Blob, contentOf } from "./blob.js";
import { FormData, readMultipart, writeMultipart } from "./form-data.js";
import type { Headers } from "./headers.js";
import { URLSearchParams } from "./search-params.js";
import { isDisturbed, ReadableStream, readBytes, streamOf } from "./streams.js";
import { utf8Bytes } from "../encoding/utf8.js";
import { utf8Document, utf8Text } from "./utf8-text.js";
import { bytesOf, exposeMembers, isObject, text } from "./values.js";

/** Bytes, or the stream they come from; `null`: there is no body. */
type Content = Uint8Array<ArrayBuffer> | ReadableStream | null;

const boundaryOf = (): string => `----formdata-js2-0${`${Math.floor(Math.random() * 1e11)}`.padStart(11, "0")}`;

/** Whether chunks of `value` arrive one by one: a stream, or what Node takes for one. */
export const isStreamed = (value: unknown): value is AsyncIterable<unknown> =>
  isObject(value) && typeof (value as Partial<AsyncIterable<unknown>>)[Symbol.asyncIterator] === "function";

/** Whether `value` is a stream, of this library or of Node's. */
const isStream = (value: unknown): value is ReadableStream =>
  value instanceof ReadableStream || (isStreamed(value) && "getReader" in value);

async function* partsOf(items: AsyncIterable<unknown>): AsyncGenerator<Uint8Array> {
  for await (const item of items) yield bytesOf(item) ?? utf8Bytes(text(item));
}

/** §5.2 "extract a body": what `value` holds and the type it says. */
function extract(value: unknown): readonly [Content, type: string | null] {
  if (value === null || value === undefined) return [null, null];
  if (isStream(value)) {
    if (value.locked || isDisturbed(value))
      throw new TypeError("Response body object should not be disturbed or locked");
    return [value instanceof ReadableStream ? value : ReadableStream.from(value), null];
  }
  if (value instanceof Blob) return [contentOf(value), value.type || null];
  if (value instanceof FormData) {
    const boundary = boundaryOf();
    return [writeMultipart(value, boundary), `multipart/form-data; boundary=${boundary}`];
  }
  // The fields of a form: an instance of this library's class or of the one in Node's `url`.
  if (Object.prototype.toString.call(value) === "[object URLSearchParams]")
    return [utf8Bytes(text(value)), "application/x-www-form-urlencoded;charset=UTF-8"];
  if (isStreamed(value)) return [ReadableStream.from(partsOf(value)), null];
  const bytes = bytesOf(value);
  return bytes ? [bytes.slice(), null] : [utf8Bytes(text(value)), "text/plain;charset=UTF-8"];
}

/** What `Request` and `Response` have in common. */
export class Body {
  #content: Content;
  #isUsed = false;
  #stream: ReadableStream | null = null;
  readonly #headers: Headers;

  constructor(value: unknown, headers: Headers) {
    const [content, type] = extract(value);
    this.#content = content;
    this.#headers = headers;
    if (type !== null && !headers.has("content-type")) headers.append("content-type", type);
  }

  get headers(): Headers {
    return this.#headers;
  }

  get body(): ReadableStream | null {
    if (this.#content instanceof Uint8Array) {
      this.#content = streamOf(this.#content);
      // Whoever used the bytes has read the stream, too.
      if (this.#isUsed) void readBytes(this.#content);
    }
    return (this.#stream ??= this.#content);
  }

  get bodyUsed(): boolean {
    return this.#isUsed || (this.#stream !== null && isDisturbed(this.#stream));
  }

  /** The body for another object. A copy leaves this one its own; without one this body counts as used. */
  static take(body: Body, isCopy: boolean): Content {
    const content = body.#content;
    if (body.bodyUsed || (content instanceof ReadableStream && content.locked))
      throw new TypeError(
        isCopy ? "Response.clone: Body has already been consumed." : "Body is unusable: Body has already been read",
      );
    if (!isCopy) body.#isUsed = content !== null;
    if (!isCopy || !(content instanceof ReadableStream)) return content;
    const [own, other] = content.tee();
    body.#content = own;
    body.#stream = own;
    return other;
  }

  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    const content = takeContent(this, false);
    if (content instanceof ReadableStream) return readBytes(content);
    return content?.slice() ?? new Uint8Array(0);
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return (await this.bytes()).buffer;
  }

  async blob(): Promise<Blob> {
    return new Blob([await this.bytes()], { type: this.#headers.get("content-type") ?? "" });
  }

  async text(): Promise<string> {
    return utf8Document(await this.bytes());
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }

  async formData(): Promise<FormData> {
    const type = this.#headers.get("content-type") ?? "";
    const bytes = await this.bytes();
    if (/^multipart\/form-data *(;|$)/i.test(type)) {
      const boundary = /; *boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
      const form = boundary && readMultipart(bytes, (boundary[1] ?? boundary[2])!.trim());
      if (form) return form;
      throw new TypeError("Failed to parse body as FormData.");
    }
    if (!/^application\/x-www-form-urlencoded *(;|$)/i.test(type))
      throw new TypeError('Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".');
    const form = new FormData();
    for (const [name, value] of new URLSearchParams(utf8Text(bytes)).entries()) form.append(name, value);
    return form;
  }
}

export const takeContent = Body.take;
Reflect.deleteProperty(Body, "take");
exposeMembers(Body.prototype);
