// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ChildProcess } from "node:child_process";
import type { Mailbox } from "./command-mailbox.js";

/** Only the first three pipes reach the native process. The others belong to the guest.
 * Serialized into the supervisor. DATA and READY carry one chunk at a time in each direction,
 * with the same header as net/family.js. */
export function bridgeStdio(
  child: Pick<ChildProcess, "stdin" | "stdout" | "stderr">,
  box: Mailbox,
  send: (bytes: Uint8Array) => void,
): void {
  const base = 0x80000000;
  const [data, ready, end, reset, close] = [4, 5, 6, 7, 8] as const;
  const reply = (fd: number, kind: number, chunk?: Buffer) => {
    const packet = Buffer.alloc(10 + (chunk?.length ?? 0));
    packet[0] = 255;
    packet[5] = kind;
    packet.writeUInt32LE(base + fd, 6);
    if (chunk) packet.set(chunk, 10);
    send(packet);
  };
  const handlers = new Map<number, (kind: number, bytes: Uint8Array) => void>();
  const input = child.stdin;
  if (input) {
    let writing = false;
    input.on("error", () => input.destroy());
    input.on("close", () => reply(0, close));
    handlers.set(0, (kind, bytes) => {
      // Node may send END and CLOSE together while the final OS write is
      // still pending. Only RESET should discard the outstanding bytes.
      if (kind === end || kind === close) {
        if (!input.writableEnded) input.end();
      } else if (kind === reset) input.destroy();
      else if (kind === data && !writing && input.writable) {
        writing = true;
        input.write(bytes, (err) => {
          writing = false;
          reply(0, err ? close : ready);
        });
      }
    });
  }
  for (const [index, output] of [child.stdout, child.stderr].entries()) {
    if (!output) continue;
    const fd = index + 1;
    let waiting = false;
    function pump() {
      if (waiting) return;
      const bytes = output!.read(Math.min(output!.readableLength || 1, 65536 - 10)) as Buffer | null;
      if (bytes) {
        waiting = true;
        reply(fd, data, bytes);
      }
    }
    output.on("readable", pump);
    output.on("end", () => output.destroy());
    output.on("error", () => output.destroy());
    output.on("close", () => reply(fd, close));
    handlers.set(fd, (kind) => {
      if (kind === ready && waiting) {
        waiting = false;
        pump();
      } else if (kind === close || kind === reset) output.destroy();
      else if (kind === data) reply(fd, reset);
    });
  }
  box.port.on("message", (packet: Uint8Array) => {
    Atomics.sub(box.counts, 0, 1);
    const fd = new DataView(packet.buffer, packet.byteOffset).getUint32(6, true) - base;
    handlers.get(fd)?.(packet[5]!, packet.subarray(10));
  });
  // The root may stop polling while the child is blocked on a full stdout pipe.
  box.port.on("close", () => {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
  });
}
