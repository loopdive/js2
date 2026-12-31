// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's lean `http` (`scripts/node-lib/runtime/lean/`) in plain Node, uncompiled: its loader, and a host that gives a
 * server connections from outside as a compiled program would get them.
 */
import { readFileSync } from "node:fs";
import type http from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo, createServer, type Server } from "node:net";

const RUNTIME = new URL("../../scripts/node-lib/runtime/", import.meta.url);
const require = createRequire(import.meta.url);

/** What the host calls on a connection of the lean server. */
interface LeanConnection {
  readonly destroyed: boolean;
  receive(bytes: string): void;
  receiveEnd(): void;
  take(): string;
  destroy(): void;
}
interface LeanServer extends http.Server {
  accept(address: string | undefined, port: number | undefined): LeanConnection;
}

const loaded = new Map<string, { exports: any }>();
function load(id: string): any {
  const known = loaded.get(id);
  if (known) return known.exports;
  const module = { exports: {} };
  loaded.set(id, module);
  const source = readFileSync(new URL(`${id}.js`, RUNTIME), "utf8");
  const run = new Function("module", "require", "requireBuiltin", "internalBinding", "absent", source);
  run(module, require, requireBuiltin, internalBinding, () => {});
  return module.exports;
}
/** js2 has its own timers; nothing else of them is used here. */
const TIMERS = { now: () => performance.now() };
const internalBinding = (name: string): any => (name === "timers" ? TIMERS : load(`bindings/${name}`));
/** Programs here name Node's `Buffer`, so bodies are of that class. */
const requireBuiltin = Object.assign(
  (id: string): any => (id.startsWith("lean/") && id !== "lean/buffer" ? load(id) : require(id.replace("lean/", ""))),
  { library: { internalBinding } },
);

export const leanHttp: typeof http = load("lean/http");
export const { Buffer: LeanBuffer } = load("lean/buffer") as { Buffer: typeof Buffer };
const { enter } = load("lean/http/jobs") as { enter(work: () => void): void };

/** How often what a server sends of its own accord goes out, in milliseconds. */
const PAUSE = 3;

/** Listens on a free port for `server`, which has `listen` behind it. */
export async function hostLean(server: http.Server): Promise<Server> {
  const host = createServer({ allowHalfOpen: true }, (socket) => {
    let connection!: LeanConnection;
    enter(() => {
      connection = (server as LeanServer).accept(socket.remoteAddress, socket.remotePort);
    });
    const flush = (): void => {
      if (socket.destroyed) return;
      const bytes = connection.take();
      if (bytes !== "") socket.write(bytes, "latin1");
      if (connection.destroyed) socket.end();
    };
    const pass = (work: () => void) => (): void => {
      enter(work);
      flush();
    };
    socket.on("data", (bytes) => pass(() => connection.receive(bytes.toString("latin1")))());
    socket.on(
      "end",
      pass(() => connection.receiveEnd()),
    );
    socket.on("error", () => {});
    const clock = setInterval(flush, PAUSE);
    socket.on("close", () => {
      clearInterval(clock);
      enter(() => connection.destroy());
    });
  });
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  return host;
}

export const portOf = (server: Server): number => (server.address() as AddressInfo).port;
