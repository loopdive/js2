// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";

import { compile } from "../src/index.js";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

const ISSUE_1387 = /#1387: with statement requires a proven closed object-literal shape/;

async function compileSloppyWith(src: string) {
  return compile(src, {
    allowJs: true,
    fileName: "issue-1387.js",
    skipSemanticDiagnostics: true,
  });
}

describe("#1387 with statement closed-shape proof gate", () => {
  it("refuses opaque identifier targets with a shape-specific diagnostic", async () => {
    const r = await compileSloppyWith(`function run(obj) {
  with (obj) {
    value = 1;
  }
}`);

    const msg = r.errors.map((e) => e.message).join("\n");
    expect(msg).toMatch(ISSUE_1387);
    expect(msg).toContain("target Identifier is not a closed object literal");
  });

  it("does not fall back to the generic unsupported statement diagnostic", async () => {
    const r = await compileSloppyWith(`function run() {
  with (makeScope()) {}
}`);

    const messages = r.errors.map((e) => e.message);
    expect(messages.some((m) => m.includes("Unsupported statement: WithStatement"))).toBe(false);
    expect(messages.some((m) => ISSUE_1387.test(m))).toBe(true);
  });
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "refuses inherited Object.prototype bindings until the static slice can route them soundly": `function run() {
  var out = 0;
  with ({ a: 1 }) {
    out = toString;
  }
}`,
};

describe("#1387 with statement closed-shape proof gate (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
