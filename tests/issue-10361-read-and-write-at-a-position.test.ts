// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10361) `readSync` and `writeSync` of a WASI command at a position of the file, on both backends. What the programs
// print is what Node 25.9 prints.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { CompileOptions } from "../src/index.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "js2-10361-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const BACKENDS: readonly (readonly [string, CompileOptions])[] = [
  ["WasmGC", { target: "wasi" }],
  ["linear memory", { target: "linear", environment: "wasi" }],
];
/** More than the memory shared with the host holds at once. */
const LARGE = Uint8Array.from({ length: 150_001 }, (_, index) => (index * 7 + (index >> 8)) & 255);

describe.each(BACKENDS)("#10361 a position in a file: %s", (_name, how) => {
  const run = (source: string) => runWasiCommand(source, { compile: how, preopens: { "/data": folder } });

  it("reads there, and the file goes on from where it was", async () => {
    writeFileSync(join(folder, "given.txt"), "0123456789");
    const source = `import { openSync, readSync } from "node:fs";
      const file = openSync("/data/given.txt", "r");
      const bytes = new Uint8Array(4);
      const show = (count: number): void => {
        let text = count + ":";
        for (let index = 0; index < count; index++) text += String.fromCharCode(bytes[index]!);
        process.stdout.write(text + " ");
      };
      show(readSync(file, bytes, 0, 4, 2));
      show(readSync(file, bytes, 1, 2, 0));
      show(readSync(file, bytes, 0, 4, null));
      show(readSync(file, bytes, { length: 3, position: 8 }));
      show(readSync(file, bytes, 0, 4, 100));
      show(readSync(file, bytes, 0, 4, -1));
      show(readSync(file, bytes, 0, 4, 5n));
      show(readSync(file, bytes));`;
    expect((await run(source)).out).toBe("4:2345 2:20 4:0123 2:89 0: 4:4567 4:5678 2:89 ");
  });

  it("writes there, and the file goes on from where it was", async () => {
    const source = `import { openSync, writeSync } from "node:fs";
      const file = openSync("/data/written.txt", "w");
      writeSync(file, "0123456789");
      const counts = [
        writeSync(file, "é", 2),
        writeSync(file, new Uint8Array([65, 66, 67]), 1, 2, 6),
        writeSync(file, new Uint8Array([68]), { position: 0 }),
        writeSync(file, "!", null),
      ];
      process.stdout.write(counts.join());`;
    expect((await run(source)).out).toBe("2,2,1,1");
    expect(readFileSync(join(folder, "written.txt"), "utf8")).toBe("D1é45BC89!");
  });

  it("moves more bytes than one block holds", async () => {
    writeFileSync(join(folder, "large"), LARGE);
    const source = `import { openSync, readSync, writeSync } from "node:fs";
      const bytes = new Uint8Array(${LARGE.length});
      const count = readSync(openSync("/data/large", "r"), bytes, 0, bytes.length, 1);
      const written = writeSync(openSync("/data/copy", "w"), bytes, 0, count, 1);
      process.stdout.write(count + " " + written);`;
    expect((await run(source)).out).toBe(`${LARGE.length - 1} ${LARGE.length - 1}`);
    const copy = readFileSync(join(folder, "copy"));
    expect(copy[0]).toBe(0);
    expect(Buffer.compare(copy.subarray(1), LARGE.subarray(1))).toBe(0);
  });

  it("refuses what is no position", async () => {
    writeFileSync(join(folder, "given.txt"), "0123456789");
    const source = `import { openSync, readSync } from "node:fs";
      const file = openSync("/data/given.txt", "r");
      const read = (from: number, position: any): void => {
        try { readSync(from, new Uint8Array(4), 0, 4, position); } catch (error) {
          process.stdout.write((error as any).code + " " + (error as Error).message + "\\n");
        }
      };
      read(file, -2); read(file, 1.5); read(file, "3"); read(99, 0);`;
    expect((await run(source)).out).toBe(
      `ERR_OUT_OF_RANGE The value of "position" is out of range. It must be >= -1 && <= 9007199254740991. Received -2
ERR_OUT_OF_RANGE The value of "position" is out of range. It must be an integer. Received 1.5
ERR_INVALID_ARG_TYPE The "position" argument must be of type bigint or integer.
EBADF EBADF: bad file descriptor, read
`,
    );
  });
});
