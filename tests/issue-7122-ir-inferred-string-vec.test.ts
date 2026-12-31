// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7122 — an empty array literal whose stores are all `.push` of proven
// strings (`const buf = []; buf.push(s); buf.join(" ")`, the shape of the
// test262 harness helper `printStringCodePoints`) is inferred as a vec of the
// backend string carrier, so `push` / `join` / `indexOf` / `includes` lower
// through the IR. Every case runs under node, under an IR compile and under a
// legacy-only compile, on the host-free standalone lane and the WasmGC host
// lane, and all three must agree.

import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

async function expectNodeAgrees(source: string) {
  const { js2, node } = await allAnswersWith(
    { fileName: "issue-7122.js", allowJs: true, skipSemanticDiagnostics: true },
    source,
  );
  expect(js2).toEqual(node);
}

const PRINT_CODE_POINTS = `
/** @param {number} n */
function label(n) { return \`U+\${n}\`; }
function render(n) {
  const buf = [];
  for (let i = 0; i < n; i++) {
    let formatted = label(i * 3);
    buf.push(formatted);
  }
  return buf.join(" ");
}
export function printLike() {
  let r = 0;
  if (render(3) === "U+0 U+3 U+6") r += 1;
  if (render(1) === "U+0") r += 2;
  if (render(0) === "") r += 4;
  return r;
}
`;

const JOIN_SHAPES = `
function defaultSep() {
  const buf = [];
  buf.push("x");
  buf.push("");
  buf.push("y,z");
  return buf.join();
}
function emptySep() {
  const buf = [];
  buf.push("ab");
  buf.push("c");
  return buf.join("");
}
function selfJoin() {
  const buf = [];
  buf.push("a");
  buf.push(buf.join("+"));
  buf.push(buf.join("+"));
  return buf.join("/");
}
export function joins() {
  let r = 0;
  if (defaultSep() === "x,,y,z") r += 1;
  if (emptySep() === "abc") r += 2;
  if (selfJoin() === "a/a/a+a") r += 4;
  return r;
}
`;

const SEARCH_AND_LENGTH = `
function search() {
  const buf = [];
  buf.push("p");
  buf.push("q");
  buf.push("p");
  let r = 0;
  if (buf.indexOf("p") === 0) r += 1;
  if (buf.indexOf("q") === 1) r += 2;
  if (buf.indexOf("r") === -1) r += 4;
  if (buf.includes("q")) r += 8;
  if (!buf.includes("")) r += 16;
  return r;
}
function pushResult() {
  const buf = [];
  const first = buf.push("a");
  const second = buf.push("bb");
  return first * 10 + second + buf.length * 100;
}
export function searches() {
  return search() * 1000 + pushResult();
}
`;

const READS = `
function reads() {
  const buf = [];
  buf.push("ab");
  buf.push("c");
  let r = 0;
  if (buf[0] === "ab") r += 1;
  if (buf[1] + buf[0] === "cab") r += 2;
  if (buf[2] === undefined) r += 4;
  return r;
}
export function readAll() { return reads(); }
`;

const MIXED = `
  function mixed() { const buf = []; buf.push("a"); buf.push(1); return buf.join(); }
  function escapes(sink) { const buf = []; buf.push("a"); sink(buf); return buf.join(); }
  function unknownPush(v) { const buf = []; buf.push(v); return buf.join(); }
  export function run() { return mixed().length + escapes(() => 0).length + unknownPush("q").length; }
`;

describe("#7122: push, join and search on an empty literal that holds strings", () => {
  it.each([
    ["the shape of printStringCodePoints", PRINT_CODE_POINTS],
    ["separators, and a push of the array's own join", JOIN_SHAPES],
    ["indexOf, includes, the result of push and length", SEARCH_AND_LENGTH],
    ["element reads", READS],
    ["arrays that hold more than strings", MIXED],
  ])("answers as in Node: %s", async (_title, source) => {
    await expectNodeAgrees(source);
  });
});
