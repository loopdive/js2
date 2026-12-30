// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import assert from "node:assert/strict";

export const runtimeInputExports = Object.freeze([
  Object.freeze({ name: "resetSource", arity: 0 }),
  Object.freeze({ name: "appendSourceUnit", arity: 1 }),
  Object.freeze({ name: "finishSource", arity: 0 }),
]);

const blockWidth = 32;
const wideBlockWidth = 64;

function appendBlock(name, width) {
  const parameters = Array.from({ length: width }, (_, i) => `u${i}`);
  return `export function ${name}(${parameters.map((name) => `${name}: number`).join(", ")}): number {
  return appendSourceText(String.fromCharCode(${parameters.join(", ")}));
}`;
}

// All hosts can use the original 32-unit export. For Node, 64 is the largest
// direct fromCharCode site whose known numeric arguments need no vector.
export const runtimeInputDriver = `
const runtimeInputBuffer: any = { source: "", chunk: "" };
export function resetSource(): number {
  runtimeInputBuffer.source = "";
  runtimeInputBuffer.chunk = "";
  return 0;
}
function appendSourceText(text: any): number {
  runtimeInputBuffer.chunk = runtimeInputBuffer.chunk + text;
  if (runtimeInputBuffer.chunk.length >= 2048) {
    runtimeInputBuffer.source = runtimeInputBuffer.source + runtimeInputBuffer.chunk;
    runtimeInputBuffer.chunk = "";
  }
  return 0;
}
export function appendSourceUnit(unit: number): number {
  return appendSourceText(String.fromCharCode(unit));
}
${appendBlock("appendSourceBlock", blockWidth)}
${appendBlock("appendSourceBlock64", wideBlockWidth)}
export function finishSource(): number {
  runtimeInputBuffer.source = runtimeInputBuffer.source + runtimeInputBuffer.chunk;
  runtimeInputBuffer.chunk = "";
  runtimeInputBuffer.source = runtimeInputBuffer.source.slice(0);
  return +runtimeInputBuffer.source.length;
}
`;

export function loadRuntimeInput(exports, source) {
  assert.equal(typeof source, "string", "expected runtime Acorn source text");
  for (const { name } of runtimeInputExports)
    assert.equal(typeof exports?.[name], "function", `missing runtime input export ${name}`);
  const { resetSource, appendSourceBlock64, appendSourceBlock, appendSourceUnit, finishSource } = exports;
  resetSource();
  let i = typeof appendSourceBlock64 === "function" ? appendWideBlocks(appendSourceBlock64, source) : 0;
  if (typeof appendSourceBlock === "function" && source.length - i >= blockWidth) {
    const units = new Array(blockWidth);
    const lastBlockStart = source.length - blockWidth;
    for (; i <= lastBlockStart; i += blockWidth) {
      for (let j = 0; j < blockWidth; j++) units[j] = source.charCodeAt(i + j);
      appendSourceBlock(...units);
    }
  }
  for (; i < source.length; i++) appendSourceUnit(source.charCodeAt(i));
  assert.equal(finishSource(), source.length, "runtime Acorn source length differs");
}

// Keep the fixed-arity call in one place. Spreading even a reused array
// at this boundary loses most of the benefit of the larger blocks.
function appendWideBlocks(appendSourceBlock64, source) {
  let i = 0;
  for (; i <= source.length - wideBlockWidth; i += wideBlockWidth) {
    appendSourceBlock64(
      source.charCodeAt(i + 0),
      source.charCodeAt(i + 1),
      source.charCodeAt(i + 2),
      source.charCodeAt(i + 3),
      source.charCodeAt(i + 4),
      source.charCodeAt(i + 5),
      source.charCodeAt(i + 6),
      source.charCodeAt(i + 7),
      source.charCodeAt(i + 8),
      source.charCodeAt(i + 9),
      source.charCodeAt(i + 10),
      source.charCodeAt(i + 11),
      source.charCodeAt(i + 12),
      source.charCodeAt(i + 13),
      source.charCodeAt(i + 14),
      source.charCodeAt(i + 15),
      source.charCodeAt(i + 16),
      source.charCodeAt(i + 17),
      source.charCodeAt(i + 18),
      source.charCodeAt(i + 19),
      source.charCodeAt(i + 20),
      source.charCodeAt(i + 21),
      source.charCodeAt(i + 22),
      source.charCodeAt(i + 23),
      source.charCodeAt(i + 24),
      source.charCodeAt(i + 25),
      source.charCodeAt(i + 26),
      source.charCodeAt(i + 27),
      source.charCodeAt(i + 28),
      source.charCodeAt(i + 29),
      source.charCodeAt(i + 30),
      source.charCodeAt(i + 31),
      source.charCodeAt(i + 32),
      source.charCodeAt(i + 33),
      source.charCodeAt(i + 34),
      source.charCodeAt(i + 35),
      source.charCodeAt(i + 36),
      source.charCodeAt(i + 37),
      source.charCodeAt(i + 38),
      source.charCodeAt(i + 39),
      source.charCodeAt(i + 40),
      source.charCodeAt(i + 41),
      source.charCodeAt(i + 42),
      source.charCodeAt(i + 43),
      source.charCodeAt(i + 44),
      source.charCodeAt(i + 45),
      source.charCodeAt(i + 46),
      source.charCodeAt(i + 47),
      source.charCodeAt(i + 48),
      source.charCodeAt(i + 49),
      source.charCodeAt(i + 50),
      source.charCodeAt(i + 51),
      source.charCodeAt(i + 52),
      source.charCodeAt(i + 53),
      source.charCodeAt(i + 54),
      source.charCodeAt(i + 55),
      source.charCodeAt(i + 56),
      source.charCodeAt(i + 57),
      source.charCodeAt(i + 58),
      source.charCodeAt(i + 59),
      source.charCodeAt(i + 60),
      source.charCodeAt(i + 61),
      source.charCodeAt(i + 62),
      source.charCodeAt(i + 63),
    );
  }
  return i;
}

// Linear memory may grow in reserveText. Acquire its buffer only after the call.
export function loadUtf16(exports, source, [memory, begin, reserve, end]) {
  exports[begin]();
  const address = exports[reserve](source.length);
  assert(Number.isSafeInteger(address) && address >= 0 && address % 2 === 0);
  const bytes = Buffer.from(exports[memory].buffer, address, source.length * 2);
  assert.equal(bytes.write(source, "utf16le"), bytes.length);
  exports[end](0);
}
