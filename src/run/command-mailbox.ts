// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A private pair of bounded queues for a command and one child. No host network addresses. */
import type { MessagePort } from "node:worker_threads";

type Load = (name: string) => unknown;

export interface Mailbox {
  port: MessagePort;
  counts: Int32Array;
  side: number;
}

// These functions also run in the serialized worker or child. Neither can close over module state.
// A five-byte request takes a packet. Longer requests enqueue one. A one-byte reply is a status.
export function transfer(box: Mailbox, packet: Uint8Array, load: Load): Uint8Array {
  const { port, counts, side } = box;
  if (packet[0] !== 255 || packet.length < 5 || packet.length > 65536) return Uint8Array.of(0);
  if (packet.length === 5) {
    const { receiveMessageOnPort } = load("node:worker_threads") as typeof import("node:worker_threads");
    const item = receiveMessageOnPort(port);
    if (!item) return Uint8Array.of(0);
    Atomics.sub(counts, 1 - side, 1);
    return item.message;
  }
  if (Atomics.load(counts, side) >= 256) return Uint8Array.of(0);
  Atomics.add(counts, side, 1);
  // Never clone the guest's entire linear memory.
  const copy = new Uint8Array(packet);
  port.postMessage(copy, [copy.buffer]);
  return Uint8Array.of(1);
}

/** Only the supervisor owns the host end of the extra pipe. A child makes one request at a time. */
export function serve(pipe: import("node:stream").Duplex, exchange: (packet: Uint8Array) => Uint8Array): void {
  let length = 0;
  pipe.on("error", () => pipe.destroy());
  pipe.on("readable", () => {
    while (true) {
      if (!length) {
        const header = pipe.read(4) as Buffer | null;
        if (!header) return;
        length = header.readUInt32LE();
        if (length < 5 || length > 65536) {
          pipe.destroy();
          return;
        }
      }
      const bytes = pipe.read(length) as Buffer | null;
      if (!bytes) return;
      const result = exchange(bytes);
      const header = Buffer.alloc(4);
      header.writeUInt32LE(result.length);
      pipe.write(header);
      pipe.write(result);
      length = 0;
    }
  });
}

/** The guest sees only its packet descriptor. The bootstrap owns the transport pipe. */
export function childPackets(load: Load) {
  const { readSync, writeSync } = load("node:fs") as typeof import("node:fs");
  function move(bytes: Uint8Array, write: boolean): void {
    for (let at = 0; at < bytes.length; ) {
      const count = write
        ? writeSync(4, bytes, at, bytes.length - at)
        : readSync(4, bytes, at, bytes.length - at, null);
      if (!count) throw new Error("child channel closed");
      at += count;
    }
  }
  return (request: Uint8Array): Uint8Array[] => {
    if (request[0] !== 255 || request.length < 5) return [Uint8Array.of(0)];
    const header = Buffer.alloc(4);
    header.writeUInt32LE(request.length);
    move(header, true);
    move(request, true);
    move(header, false);
    const length = header.readUInt32LE();
    if (length === 0 || length > 65536) throw new Error("invalid child channel reply");
    const reply = Buffer.alloc(length);
    move(reply, false);
    return [reply];
  };
}

/** The supervisor and the guest read independently. The parent polls both
 * on one descriptor and drains all queued output before reporting exit. */
export function childChannels(load: Load, family: boolean, standard: boolean) {
  if (!family && !standard) return undefined;
  const { MessageChannel } = load("node:worker_threads") as typeof import("node:worker_threads");
  function pair(enabled: boolean): [Mailbox?, Mailbox?] {
    if (!enabled) return [];
    const { port1, port2 } = new MessageChannel();
    const counts = new Int32Array(new SharedArrayBuffer(8));
    return [
      { port: port1, counts, side: 0 },
      { port: port2, counts, side: 1 },
    ];
  }

  const [box, remote] = pair(family);
  const [pipes, supervisor] = pair(standard);
  return {
    remote: { box: remote, pipes: supervisor },
    ports: [remote, supervisor].flatMap((b) => (b ? [b.port] : [])),
    pending: () => (pipes && Atomics.load(pipes.counts, 1)) || (box && Atomics.load(box.counts, 1)),
    close() {
      box?.port.close();
      pipes?.port.close();
    },
    packet(request: Uint8Array) {
      if (pipes && request.length === 5 && Atomics.load(pipes.counts, 1)) {
        const bytes = transfer(pipes, request, load);
        if (bytes.length > 1) return bytes;
      }
      if (pipes && request.length >= 10) {
        const id = new DataView(request.buffer, request.byteOffset).getUint32(6, true);
        if (id >= 0x80000000 && id < 0x80000003) return transfer(pipes, request, load);
      }
      return box && transfer(box, request, load);
    },
  };
}
