// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) An editor for tests: runs `js2wasm lsp` and speaks the Language Server Protocol with it.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly message: string };
}

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

export class LspClient {
  readonly received: Message[] = [];
  readonly #server: ChildProcess = spawn(process.execPath, ["--import", "tsx", CLI, "lsp", "--no-fetch"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  #buffer = Buffer.alloc(0);
  #ids = 0;
  #wake: () => void = () => {};

  constructor() {
    this.#server.stdout!.on("data", (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      for (;;) {
        const [header, length] = /^Content-Length: (\d+)\r\n\r\n/.exec(this.#buffer.toString("latin1", 0, 64)) ?? [];
        const end = header === undefined ? Number.POSITIVE_INFINITY : header.length + Number(length);
        if (this.#buffer.length < end) break;
        this.received.push(JSON.parse(this.#buffer.toString("utf8", header!.length, end)) as Message);
        this.#buffer = this.#buffer.subarray(end);
      }
      this.#wake();
    });
  }

  notify(method: string, params: unknown): void {
    this.#send({ method, params });
  }

  async request<T>(method: string, params: unknown): Promise<T> {
    const id = ++this.#ids;
    this.#send({ id, method, params });
    const { result, error } = await this.waitFor((message) => message.id === id && message.method === undefined);
    if (error) throw new Error(error.message);
    return result as T;
  }

  async waitFor(isWanted: (message: Message) => boolean): Promise<Message> {
    for (;;) {
      const found = this.received.find(isWanted);
      if (found) return found;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  /** Ends the server as an editor does; its exit code. */
  async stop(): Promise<number> {
    const exited = once(this.#server, "exit");
    await this.request("shutdown", null);
    this.notify("exit", null);
    return (await exited)[0] as number;
  }

  #send(message: object): void {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.#server.stdin!.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }
}
