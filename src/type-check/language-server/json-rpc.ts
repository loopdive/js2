// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The messages of the Language Server Protocol on a pair of streams: JSON-RPC 2.0 with a header for the length.
import type { Readable, Writable } from "node:stream";

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
}

type Handler = (params: never) => unknown;

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;
const HEADER_END = "\r\n\r\n";

export class Connection {
  #buffer = Buffer.alloc(0);
  #requests = 0;

  constructor(
    input: Readable,
    private readonly output: Writable,
    private readonly handlers: Readonly<Record<string, Handler>>,
  ) {
    input.on("data", (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      for (let body = this.#next(); body !== undefined; body = this.#next())
        void this.#handle(JSON.parse(body) as Message);
    });
  }

  notify(method: string, params: unknown): void {
    this.#send({ method, params });
  }

  /** The client's answer is not waited for. */
  request(method: string): void {
    this.#send({ id: `server-${++this.#requests}`, method });
  }

  /** The next message, once all of it has arrived. */
  #next(): string | undefined {
    const headerEnd = this.#buffer.indexOf(HEADER_END);
    if (headerEnd < 0) return undefined;
    const length = /content-length: *(\d+)/i.exec(this.#buffer.toString("latin1", 0, headerEnd))?.[1];
    if (length === undefined) throw new Error("a message without Content-Length");
    const start = headerEnd + HEADER_END.length;
    const end = start + Number(length);
    if (this.#buffer.length < end) return undefined;
    const body = this.#buffer.toString("utf8", start, end);
    this.#buffer = this.#buffer.subarray(end);
    return body;
  }

  async #handle({ id, method, params }: Message): Promise<void> {
    if (method === undefined) return;
    const handler = this.handlers[method];
    if (id === undefined) {
      handler?.(params as never);
      return;
    }
    if (!handler)
      return this.#send({
        id,
        error: { code: METHOD_NOT_FOUND, message: `no method ${method}` },
      });
    try {
      this.#send({ id, result: (await handler(params as never)) ?? null });
    } catch (error) {
      this.#send({
        id,
        error: { code: INTERNAL_ERROR, message: (error as Error).message },
      });
    }
  }

  #send(message: object): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    this.output.write(`Content-Length: ${body.length}${HEADER_END}`);
    this.output.write(body);
  }
}
