// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A listening socket for a WASI command in this process, whose clients follow a script. `node:wasi` can hand a command no
 * socket, and a real client could not run while the command waits.
 */

/** What a client does one after the other: it sends a text, waits until all it got holds one, or sends nothing more. */
export type ClientStep = { readonly send: string } | { readonly until: string } | "end";

/** The variable of the environment with the scripts of the clients. */
export const CLIENTS = "JS2_TEST_CLIENTS";

type Imports = Record<string, (...args: any[]) => number>;

const [AGAIN, BAD_DESCRIPTOR, NO_SYSTEM] = [6, 8, 52];
const SOCKET_STREAM = 6;
const [CLOCK, READ] = [0, 1];
/** Few enough that a longer answer takes several calls. */
const MOST_WRITTEN = 1000;
const FIRST_CONNECTION = 100;

class Client {
  output = "";
  #input = "";
  #isEnded = false;
  /** Whether the program sends nothing more; the client then does not either. */
  isClosed = false;

  private readonly steps: ClientStep[];

  constructor(steps: ClientStep[]) {
    this.steps = steps;
    this.advance();
  }
  advance(): void {
    for (let step = this.steps[0]; step !== undefined; step = this.steps[0]) {
      if (step === "end") this.#isEnded = true;
      else if ("send" in step) this.#input += step.send;
      else if (!this.output.includes(step.until)) return;
      this.steps.shift();
    }
  }
  get isReadable(): boolean {
    return this.#input !== "" || this.#isEnded || this.isClosed;
  }
  /** Up to `length` bytes, or undefined while there is nothing. */
  read(length: number): string | undefined {
    if (!this.isReadable) return undefined;
    const bytes = this.#input.slice(0, length);
    this.#input = this.#input.slice(length);
    return bytes;
  }
}

/** Puts a listening socket at `descriptor` of the calls `system`, to which `scripts` come, and a client's answer in its place. */
export function withClients(
  system: Imports,
  memory: () => WebAssembly.Memory,
  descriptor: number,
  scripts: readonly ClientStep[][],
): { readonly imports: Imports; readonly outputs: () => string[] } {
  const clients = scripts.map((steps) => new Client([...steps]));
  let accepted = 0;
  const view = (): DataView => new DataView(memory().buffer);
  const bytes = (): Uint8Array => new Uint8Array(memory().buffer);
  const vectorAt = (at: number): [number, number] => [view().getUint32(at, true), view().getUint32(at + 4, true)];
  const clientAt = (socket: number): Client | undefined =>
    socket >= FIRST_CONNECTION ? clients[socket - FIRST_CONNECTION] : undefined;
  const isReady = (socket: number, kind: number): boolean => {
    if (socket === descriptor) return accepted < clients.length;
    return kind !== READ || clientAt(socket)!.isReadable;
  };
  const imports: Imports = {
    ...system,
    fd_fdstat_get(asked, out) {
      if (asked !== descriptor) return system.fd_fdstat_get!(asked, out);
      bytes()[out] = SOCKET_STREAM;
      return 0;
    },
    sock_accept(asked, _flags, out) {
      if (asked !== descriptor) return BAD_DESCRIPTOR;
      if (accepted === clients.length) return AGAIN;
      view().setUint32(out, FIRST_CONNECTION + accepted++, true);
      return 0;
    },
    sock_shutdown(socket) {
      clientAt(socket)!.isClosed = true;
      return 0;
    },
    fd_close(socket) {
      const client = clientAt(socket);
      if (client === undefined) return system.fd_close!(socket);
      client.isClosed = true;
      return 0;
    },
    fd_read(socket, vector, count, size) {
      const client = clientAt(socket);
      if (client === undefined) return system.fd_read!(socket, vector, count, size);
      const [at, length] = vectorAt(vector);
      const text = client.read(length);
      if (text === undefined) return AGAIN;
      bytes().set(Buffer.from(text, "latin1"), at);
      view().setUint32(size, text.length, true);
      return 0;
    },
    fd_write(socket, vector, count, size) {
      const client = clientAt(socket);
      if (client === undefined) return system.fd_write!(socket, vector, count, size);
      const [at, length] = vectorAt(vector);
      const written = Math.min(length, MOST_WRITTEN);
      client.output += Buffer.from(bytes().slice(at, at + written)).toString("latin1");
      view().setUint32(size, written, true);
      client.advance();
      return 0;
    },
    poll_oneoff(subscriptions, events, count, size) {
      const asked = Array.from({ length: count }, (_, index) => {
        const at = subscriptions + 48 * index;
        return { at, kind: view().getUint8(at + 8), socket: view().getUint32(at + 16, true) };
      });
      const ready = asked.filter(({ kind, socket }) => kind !== CLOCK && isReady(socket, kind));
      const clock = asked.find(({ kind }) => kind === CLOCK);
      if (ready.length === 0 && clock === undefined) return NO_SYSTEM;
      if (ready.length === 0) return system.poll_oneoff!(clock!.at, events, 1, size);
      ready.forEach(({ at, kind }, index) => {
        const event = events + 32 * index;
        bytes().fill(0, event, event + 32);
        view().setBigUint64(event, view().getBigUint64(at, true), true);
        view().setUint8(event + 10, kind);
      });
      view().setUint32(size, ready.length, true);
      return 0;
    },
  };
  return { imports, outputs: () => clients.map(({ output, isClosed }) => output + (isClosed ? "(closed)" : "")) };
}
