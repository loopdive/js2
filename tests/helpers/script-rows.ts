// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { beforeAll, expect, it } from "vitest";
import type { Row } from "./rows-in-one-module.js";
import { scriptLinesOfBoth } from "./script-lines.js";

const ANSWER = `function answer(row, run) {
  var text;
  try { text = String(run()); } catch (error) { text = "!" + error.name; }
  LOG(row + ": " + text);
}`;

/** A row whose answer is still wrong in js2 says so with `"gap"`, which turns its test into `it.fails`. */
type ScriptRow = readonly [...Row, known?: "gap"];

/**
 * One test for each row: its function answers in js2 what it answers in Node. All of them are one script, for speed;
 * unlike a module, a script is sloppy where a row does not start with "use strict". `prelude` is at its start.
 */
export function scriptRowsAgreeWithNode(rows: readonly ScriptRow[], prelude = ""): void {
  let lines: Awaited<ReturnType<typeof scriptLinesOfBoth>>;
  beforeAll(async () => {
    const calls = rows.map(([, body], i) => `answer(${i}, function () {\n${body}\n});`);
    lines = await scriptLinesOfBoth([ANSWER, prelude, ...calls].join("\n"));
  }, 300_000);
  for (const [i, [title, , known]] of rows.entries()) {
    (known === "gap" ? it.fails : it)(title, () => {
      expect(lines.node[i]).toMatch(/^\d+: [^!]/);
      expect(lines.js2[i]).toBe(lines.node[i]);
    });
  }
}
