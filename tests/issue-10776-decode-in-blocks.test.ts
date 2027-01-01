// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10776: a command turns bytes into text by way of the memory that it shares with its host, a block at once. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileFilesApart } from "./helpers/child-compile.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const directory = mkdtempSync(join(tmpdir(), "js2-10776-"));
afterAll(() => rmSync(directory, { recursive: true }));

/** Sequences of one to four bytes, so that some lie across the end of a block of 64 KB. */
const TEXT = "aé€𝄞z".repeat(12_000);
const MALFORMED = [
  [0xc3],
  [0xe2, 0x82, 0x41],
  [0xf0, 0x9f, 0x98, 0x80, 0xff, 0xfe, 0x41],
  [0xed, 0xa0, 0x80],
  [0xc0, 0x80, 0x42],
  [0x41, 0xe2, 0x28, 0xa1],
];
const NAMES = ["plain", "ä", "ü€", "𝄞"];

async function run(main: string) {
  const { binary, errors } = await compileFilesApart({ "./main.js": main }, "./main.js", {
    target: "linear",
    environment: "wasi",
    ir: true,
    emitWat: false,
  });
  expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { out, err } = await runWasiModule(binary, { args: ["command"], preopens: { ".": directory } });
  expect(err).toBe("");
  return JSON.parse(out);
}

describe("#10776 bytes as text", () => {
  writeFileSync(join(directory, "long"), TEXT);
  writeFileSync(join(directory, "ascii"), "x".repeat(70_000));
  for (const [index, bytes] of MALFORMED.entries())
    writeFileSync(join(directory, `bad${index}`), Uint8Array.from(bytes));
  mkdirSync(join(directory, "names"));
  for (const name of NAMES) writeFileSync(join(directory, "names", name), "");

  const isRight = [true, true, MALFORMED.map((bytes) => Buffer.from(bytes).toString())];
  const reads = (text: (path: string) => string) => `
    const text = (path) => ${text("path")};
    const right = [text("long") === "aé€𝄞z".repeat(12000), text("ascii") === "x".repeat(70000),
      [${MALFORMED.map((_, index) => `text("bad${index}")`).join(", ")}]];`;

  it("reads files as text with the library of a small command", async () => {
    const answer = await run(`import { readFileSync } from "node:fs";
      ${reads((path) => `readFileSync(${path}, "utf8")`)}
      console.log(JSON.stringify(right));`);
    expect(answer).toEqual(isRight);
  });

  it("gives Node's Buffer the same texts, and names of files", async () => {
    const answer = await run(`import { readdirSync, readFileSync, opendirSync } from "node:fs";
      ${reads((path) => `readFileSync(${path}).toString()`)}
      const bytes = Buffer.from([0x41, 0xc3, 0xa9, 0xff]);
      const others = ["latin1", "ascii", "hex", "base64"].map((encoding) => bytes.toString(encoding));
      console.log(JSON.stringify([right, readdirSync("names"), others, bytes.toString("utf8", 1, 3), typeof opendirSync]));`);
    const others = ["Aé".replace("é", "\xc3\xa9") + "\xff", "AC)\x7f", "41c3a9ff", "QcOp/w=="];
    expect(answer).toEqual([isRight, [...NAMES].sort(), others, "é", "function"]);
  });
});
