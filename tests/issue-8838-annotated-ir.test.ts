// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) The IR of small programs, kept as comments behind their source lines in tests/fixtures/ir-text. After an
// intended change of the IR, `npx vitest run tests/issue-8838-annotated-ir.test.ts -u` rewrites them, and the diff of
// the fixtures is what the change does.
import { describe, expect, it } from "vitest";
import { forEachNestedBuffer, mapNestedBuffers, type IrInstr } from "../src/ir/core/nodes.js";
import { annotateSource } from "../src/ir/text/annotate-source.js";

describe("#8838 — the IR behind the lines of its source", () => {
  it("refuses a program that holds the marker itself", () => {
    expect(() => annotateSource('const text = "//|";', new Map())).toThrow("the marker");
  });

  it("finds no buffer in a switch without clauses", () => {
    const empty = { kind: "switch", bodies: [] } as unknown as IrInstr;
    forEachNestedBuffer(empty, () => expect.unreachable());
    expect(mapNestedBuffers(empty, () => expect.unreachable())).toBe(empty);
  });
});
