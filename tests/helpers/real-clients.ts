// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Preloaded into Node: the clients of `CLIENTS`, scripts as `scripted-sockets.ts` has them, come over TCP to the first
 * server that the program lets listen. What each got is printed at the end.
 */
import { writeSync } from "node:fs";
import { Server, connect } from "node:net";
import type { AddressInfo } from "node:net";
import { CLIENTS, type ClientStep } from "./scripted-sockets.ts";

const scripts: ClientStep[][] = JSON.parse(process.env[CLIENTS]!);
const outputs = scripts.map(() => "");

function run(steps: ClientStep[], index: number, port: number, stays = false): void {
  const [first] = steps;
  if (typeof first === "object" && "after" in first) {
    setTimeout(() => run(steps.slice(1), index, port, first.stays), first.after);
    return;
  }
  const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
  const advance = (): void => {
    for (let step = steps[0]; step !== undefined; step = steps[0]) {
      if (step === "end") socket.end();
      else if ("send" in step) {
        // A write after the server's last reply can turn its FIN into a reset on macOS.
        if (step.mayReset)
          socket.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "ECONNRESET") throw error;
            if (!socket.readableEnded) outputs[index] += "(closed)";
          });
        socket.write(step.send, "latin1");
      } else if ("until" in step && !outputs[index]!.includes(step.until)) return;
      steps.shift();
    }
  };
  socket.setEncoding("latin1").on("connect", advance);
  socket.on("data", (text) => {
    outputs[index] += text;
    advance();
  });
  socket.on("end", () => {
    outputs[index] += "(closed)";
    if (stays) socket.unref();
    else socket.end();
  });
}

const { listen } = Server.prototype;
Server.prototype.listen = function (this: Server, ...args: unknown[]) {
  Server.prototype.listen = listen;
  this.once("listening", () =>
    scripts.forEach((steps, index) => run(steps, index, (this.address() as AddressInfo).port)),
  );
  return Reflect.apply(listen, this, args) as Server;
} as typeof listen;

/** A pipe may be full, and an ending process waits for no other write. */
process.on("exit", () => {
  let rest = Buffer.from(`${JSON.stringify(outputs)}\n`);
  while (rest.length > 0)
    try {
      rest = rest.subarray(writeSync(1, rest));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    }
});
