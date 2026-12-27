// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2632: a command reads its input through the events of `process.stdin`, flowing or in parts of a size.
import { describe, expect, it } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

const FLOWING = `
  process.stdin.on("data", (chunk: string) => { console.log("d:" + chunk); });
  process.stdin.on("end", () => { console.log("end"); });`;

// The consumer narrows what it read and hands it on. What is left over comes at the end.
const IN_PARTS = `
  const s = process.stdin;
  s.pause();
  function emit(chunk: string): void { console.log("r:" + chunk); }
  s.on("readable", () => {
    let x = s.read(3);
    while (x !== null) { emit(x); x = s.read(3); }
  });
  s.on("end", () => { console.log("eof"); });`;

const RESUMED = `
  const s = process.stdin;
  let count = 0;
  s.on("data", (b: string) => { count = count + b.length; });
  s.on("end", () => { console.log("total:" + count); });
  s.pause();
  setTimeout(() => { s.resume(); }, 1);`;

const rows: [title: string, source: string, stdin: string, lines: string[]][] = [
  ["flowing", FLOWING, "Hi", ["d:Hi", "end"]],
  ["flowing, without input", FLOWING, "", ["end"]],
  ["in parts of three", IN_PARTS, "ABCDE", ["r:ABC", "r:DE", "eof"]],
  ["in parts of three, one left over", IN_PARTS, "ABCDEFG", ["r:ABC", "r:DEF", "r:G", "eof"]],
  ["in parts, without input", IN_PARTS, "", ["eof"]],
  ["resumed by a timer", RESUMED, "Hello", ["total:5"]],
];

describe("#2632 the events of process.stdin", () => {
  it.each(rows)("%s", async (_title, source, stdin, lines) => {
    const { out } = await runWasiCommand(source, { stdin, compile: { skipSemanticDiagnostics: true } });
    expect(out.split("\n").filter(Boolean)).toEqual(lines);
  });
});
