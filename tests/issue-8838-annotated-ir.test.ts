// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) The IR of small programs, kept as comments behind their source lines in tests/fixtures/ir-text. After an
// intended change of the IR, `npx vitest run tests/issue-8838-annotated-ir.test.ts -u` rewrites them, and the diff of
// the fixtures is what the change does.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { forEachNestedBuffer, mapNestedBuffers, type IrInstr } from "../src/ir/core/nodes.js";
import { annotateSource, stripAnnotations } from "../src/ir/text/annotate-source.js";

const directory = new URL("./fixtures/ir-text/", import.meta.url);

describe("#8838 — the IR behind the lines of its source", () => {
  for (const name of readdirSync(directory)) {
    it(name, async () => {
      const file = new URL(name, directory);
      const source = stripAnnotations(readFileSync(file, "utf8"));
      await expect(annotateIr(name, source)).toMatchFileSnapshot(file.pathname);
    });
  }

  it("gives the program back without its notes, whatever they say", () => {
    const source = "f(); // a comment\n\n  g();\n";
    const annotated = annotateSource(
      source,
      new Map([
        [1, ['"//| one"', '"//| two"']],
        [3, ["a\nb"]],
      ]),
    );
    expect(annotated.split("\n")).toEqual([
      'f(); // a comment //| "//| one"',
      '                  //| "//| two"',
      "",
      "  g();            //| a\\nb",
      "",
    ]);
    expect(stripAnnotations(annotated)).toBe(source);
  });

  it("refuses a program that holds the marker itself", () => {
    expect(() => annotateSource('const text = "//|";', new Map())).toThrow("the marker");
  });

  it("finds no buffer in a switch without clauses", () => {
    const empty = { kind: "switch", bodies: [] } as unknown as IrInstr;
    forEachNestedBuffer(empty, () => expect.unreachable());
    expect(mapNestedBuffers(empty, () => expect.unreachable())).toBe(empty);
  });
});
