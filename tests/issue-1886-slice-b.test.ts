// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1886 Slice B: a command reads bytes into a `Uint8Array` with `node:fs`, changes them and writes them back.
import { describe, expect, it } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

const FS_IO = `import { readSync, writeSync } from "node:fs";`;

describe("#1886 Slice B: a Uint8Array between stdin and stdout", () => {
  it("writes the bytes that it read and changed", async () => {
    const { out } = await runWasiCommand(
      `${FS_IO}
      export function main(): void {
        const buf = new Uint8Array(8);
        readSync(0, buf, 0, 8, null);
        buf[0] = (buf[0]! + 1) & 255;
        writeSync(1, buf);
      }`,
      { stdin: "abcdefgh" },
    );
    expect(out).toBe("bbcdefgh");
  });

  it("changes a buffer that a function returned", async () => {
    const { out } = await runWasiCommand(
      `${FS_IO}
      function read(): Uint8Array {
        const buf = new Uint8Array(4);
        readSync(0, buf, 0, 4, null);
        return buf;
      }
      export function main(): void {
        const buf = read();
        buf[1] = buf[0]!;
        writeSync(1, buf);
      }`,
      { stdin: "abcd" },
    );
    expect(out).toBe("aacd");
  });

  it("mixes bytes with text output", async () => {
    const { out } = await runWasiCommand(
      `${FS_IO}
      export function main(): void {
        const buf = new Uint8Array(4);
        readSync(0, buf, 0, 4, null);
        console.log("done");
        writeSync(1, buf);
      }`,
      { stdin: "abcd" },
    );
    expect(out).toBe("done\nabcd");
  });
});
