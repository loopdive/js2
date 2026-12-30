// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TABLE = "const box = { table: new Uint16Array([257, 65539]) };";
const READ = "function read(box, i) { return box.table[i]; }";
const INHERITED = "Uint16Array.prototype.undefined = 37;";

async function check(source: string): Promise<string> {
  const script = source.replace("export ", "");
  const expected = engineAnswerOf(script);
  for (const target of ["standalone", "linear"])
    expect((await run(script, "real", { target })).answer, target).toBe(expected);
  return annotateIr("main.js", source);
}

describe("#10416 numeric typed array tables", () => {
  it("reads numeric indices through an object even with an inherited undefined property", async () => {
    const ir = await check(`${INHERITED}
      ${READ}
      export function test() {
        ${TABLE}
        return read(box, 0) + "," + read(box, 1) + "," + read(box, 2);
      }`);
    expect(ir).toContain("vec.set ");
    expect(ir).toContain("vec.get ");
  });

  it("keeps the table when general accesses outweigh specialization of the box", async () => {
    // The getter uses arguments, so the seven accesses on Cursor stay general beside a single box.table.
    const ir = await check(`
      function object(v) { return typeof v === "object"; }
      class Cursor {
        constructor(end) { this.i = 0; this.end = end; }
        get index() { return this.i + arguments.length; }
      }
      ${READ}
      export function test() {
        ${TABLE}
        const cursor = new Cursor(2);
        let total = 0;
        while (cursor.i < cursor.end) {
          total = total + read(box, cursor.index);
          cursor.i++;
        }
        if (!object(box.table) || object(total)) throw 1;
        return total;
      }`);
    expect(ir).not.toContain("func @read__body_0");
    expect(ir).toContain("vec.set ");
    expect(ir).toContain("vec.get ");
  });

  it.each([
    [
      "an inherited length getter",
      `Object.defineProperty(Uint16Array.prototype, "length", { get() { return 73; } });
       export function test() { ${TABLE} return box.table.length + box.table[0]; }`,
    ],
    [
      "a missing element used as a key",
      `${INHERITED}
       export function test() { ${TABLE} return box.table[box.table[2]]; }`,
    ],
    [
      "a property written through an alias while evaluating the key",
      `let count = 0;
       function change(a) { a.extra = ++count; return 0; }
       export function test() { ${TABLE} const alias = box.table; return box.table[change(alias)] + alias.extra; }`,
    ],
    [
      "an untracked use in a loop assignment pattern",
      `export function test() { ${TABLE} let i; for ([i] of [[1]]) {} return box.table[i]; }`,
    ],
  ])("keeps general storage for %s", async (_, source) => {
    expect(await check(source)).not.toMatch(/vec\.(get|set) /);
  });
});
