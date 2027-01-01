// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { WASI } from "node:wasi";
import { pollWithStreams } from "../../src/wasi/host/child-poll.js";
import type { SystemCall } from "../../src/wasi/host/child-streams.js";

/** Returns the indices of readable descriptors, or the clock index on timeout. */
export function waitForReads(view: DataView, poll: SystemCall, ms: number, ...descriptors: number[]): number[] {
  const [at, events] = [16384, 20480];
  new Uint8Array(view.buffer, at, 4096).fill(0);
  for (const [index, descriptor] of [...descriptors, 1].entries()) {
    const isClock = index === descriptors.length;
    view.setBigUint64(at + 48 * index, BigInt(index), true);
    view.setUint8(at + 48 * index + 8, isClock ? 0 : 1);
    view.setUint32(at + 48 * index + 16, descriptor, true);
    if (isClock) view.setBigUint64(at + 48 * index + 24, BigInt(ms * 1e6), true);
  }
  assert.equal(poll(at, events, descriptors.length + 1, 8), 0);
  return Array.from({ length: view.getUint32(8, true) }, (_, index) =>
    Number(view.getBigUint64(events + 32 * index, true)),
  );
}

/** Runs with a pipe for stdin. The parent writes only after the clock fires. */
export function checkMixedWait(): void {
  const wasi = new WASI({ version: "preview1", stdin: 0 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  wasi.finalizeBindings({ exports: { memory } });
  const quiet = 0x4000_0000;
  const streams = { isReady: (at: number) => (at === quiet ? false : undefined), hear: () => {} };
  const poll = pollWithStreams(streams, () => memory, wasi.wasiImport.poll_oneoff as SystemCall);
  const view = new DataView(memory.buffer);
  assert.deepEqual(waitForReads(view, poll, 50, 0, quiet), [2]);
  console.log("ready");
  assert.deepEqual(waitForReads(view, poll, 20000, 0, quiet), [0]);
}
