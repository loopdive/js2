// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import assert from "node:assert/strict";

export const runtimeInputExports = Object.freeze([
  Object.freeze({ name: "resetSource", arity: 0 }),
  Object.freeze({ name: "appendSourceUnit", arity: 1 }),
  Object.freeze({ name: "finishSource", arity: 0 }),
]);

const blockWidth = 32;
const blockParameters = Array.from({ length: blockWidth }, (_, i) => `u${i}`);

// The caller supplies UTF-16 code units after instantiation. Accumulate in
// bounded chunks to avoid growing the whole input at every host call.
// Finish materializes the received text as a flat string view once, before use.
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
export function appendSourceBlock(${blockParameters.map((name) => `${name}: number`).join(", ")}): number {
  return appendSourceText(String.fromCharCode(${blockParameters.join(", ")}));
}
export function finishSource(): number {
  runtimeInputBuffer.source = runtimeInputBuffer.source + runtimeInputBuffer.chunk;
  runtimeInputBuffer.chunk = "";
  runtimeInputBuffer.source = runtimeInputBuffer.source.slice(0); return +runtimeInputBuffer.source.length;
}
`;

export function loadRuntimeInput(exports, source) {
  assert.equal(typeof source, "string", "expected runtime Acorn source text");
  for (const { name } of runtimeInputExports)
    assert.equal(typeof exports?.[name], "function", `missing runtime input export ${name}`);
  const { resetSource, appendSourceBlock, appendSourceUnit, finishSource } = exports;
  resetSource();
  let i = 0;
  if (typeof appendSourceBlock === "function" && source.length >= blockWidth) {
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
