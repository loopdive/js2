// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10761 — the line budget of the compiler's layers, a rule of `scripts/check-loc-budget.mjs`: a change-set may not
 * add code lines to the middle, the built-ins or the output unless its own issue file grants a number with a reason.
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  GRANT_KEY,
  judgeLayers,
  LAYERS,
  layerGrants,
  layerGrowth,
  layerOf,
  layerSizes,
  overBudgetReport,
} from "../scripts/lib/layer-budget.mjs";
import { codeLines, rawLines } from "../scripts/lib/line-counts.mjs";
import { stageLineGate } from "./helpers/staged-line-gate.js";

/** `count` statements, one to a line. */
const code = (count: number, name = "v") =>
  Array.from({ length: count }, (_, at) => `export const ${name}${at} = ${at};\n`).join("");

describe("#10761 — code lines", () => {
  const cases: [string, string, number][] = [
    ["an empty file", "", 0],
    ["blank lines", "\n\n  \n", 0],
    ["a line comment beside code", "// a\nconst a = 1; // b\n", 1],
    ["block and documentation comments", "/* a\n b\n */\nconst a = 1;\n/** doc */\nfunction f() {}\n", 2],
    ["code on both lines of a block comment", "const a = /* x\n y */ 1;\n", 2],
    [
      "imports and re-exports",
      'import a from "a";\nimport {\n  b,\n} from "b";\nimport type { T } from "t";\nexport { d } from "d";\n' +
        'export * from "e";\nimport f = require("f");\nconst x = 1;\n',
      1,
    ],
    ["an export of the file's own names", "const a = 1;\nexport { a };\nexport default a;\n", 3],
    ["a dynamic import", 'const m = await import("m");\n', 1],
    ["a statement over several lines, with a blank one", "const a = [\n  1,\n\n  2,\n];\n", 4],
    ["comment marks inside a template", "const a = `x // no comment\n${b} /* neither */\ny`;\n", 3],
    ["a template inside a template", "const a = `a${`b${c}\n`}d\n`;\n", 3],
    ["a template without substitutions", "const a = `\n\n// x\n`;\n", 4],
    ["comment marks inside a regular expression", "const r = /\\/*/;\nconst t = /[/*]+/g; // c\n", 2],
    ["a division", "const q = a / b; // c / d\n", 1],
    ["comment marks inside strings", "const u = \"http://x\"; const v = '/* y */';\n", 1],
    ["no newline at the end", "const a = 1;\nconst b = 2;", 2],
    ["Windows line ends", "const a = 1;\r\n\r\n// c\r\nconst b = 2;\r\n", 2],
    ["types", "interface A {\n  // c\n  a: number;\n}\ntype B = A;\n", 4],
    ["an import beside code on its line", 'import b from "b"; const c = 2;\n', 1],
  ];
  it.each(cases)("counts %s", (_what, text, expected) => {
    expect(codeLines("x.ts", text)).toBe(expected);
  });

  it("counts raw lines as wc -l does", () => {
    expect(rawLines("")).toBe(0);
    expect(rawLines("a")).toBe(0);
    expect(rawLines("a\n\n// b\n")).toBe(3);
  });
});

describe("#10761 — layers", () => {
  it("assigns a source to the layer with the longest matching prefix", () => {
    expect(layerOf("src/ir/analysis/object-flow/flow.ts")).toBe("middle");
    expect(layerOf("src/ir/program/dynamic-array.ts")).toBe("built-ins");
    expect(layerOf("src/ir/program/dynamic-array/sort.ts")).toBe("built-ins");
    expect(layerOf("src/ir/program/dispatch.ts")).toBe("middle");
    expect(layerOf("src/ir/realm/names.ts")).toBe("built-ins");
    expect(layerOf("src/stdlib/array.ts")).toBe("built-ins");
    expect(layerOf("src/runtime/wasmgc/values/string.ts")).toBe("built-ins");
    expect(layerOf("src/runtime/wasmgc/collector.ts")).toBe("output");
    expect(layerOf("src/backend/wasmgc/resources/tables.ts")).toBe("built-ins");
    expect(layerOf("src/backend/linear/emit.ts")).toBe("output");
  });

  it("budgets neither generated sources nor anything outside the three layers", () => {
    expect(layerOf("src/stdlib/generated/intl-library.ts")).toBeUndefined();
    expect(layerOf("src/runtime/direct-dom.generated.ts")).toBeUndefined();
    expect(layerOf("src/checker/oracle.ts")).toBeUndefined();
    expect(layerOf("packages/frontend-python/src/parser.ts")).toBeUndefined();
    expect(layerOf("src/cli.ts")).toBeUndefined();
  });

  it("sums the growth of a layer over files that are added, changed, deleted and moved", () => {
    const growth = layerGrowth([
      { path: "src/ir/a.ts", before: code(10), after: code(4) },
      { path: "src/ir/b.ts", before: undefined, after: code(9) },
      { path: "src/ir/gone.ts", before: code(2), after: undefined },
      { path: "src/ir/old-name.ts", before: code(30), after: undefined },
      { path: "src/ir/new-name.ts", before: undefined, after: code(30) },
      { path: "src/ir/comments.ts", before: code(3), after: `// why\n${code(3)}\n` },
      { path: "src/backend/linear/emit.ts", before: code(1), after: code(6) },
      { path: "src/checker/oracle.ts", before: undefined, after: code(500) },
    ]);
    expect(growth.get("middle")!.lines).toBe(1);
    expect(growth.get("middle")!.files).toEqual([
      { path: "src/ir/a.ts", lines: -6 },
      { path: "src/ir/b.ts", lines: 9 },
      { path: "src/ir/gone.ts", lines: -2 },
      { path: "src/ir/old-name.ts", lines: -30 },
      { path: "src/ir/new-name.ts", lines: 30 },
    ]);
    expect(growth.get("built-ins")).toEqual({ lines: 0, files: [] });
    expect(growth.get("output")!.lines).toBe(5);
  });

  const issue = (frontmatter: string) => `---\nid: 1\n${frontmatter}---\n# An issue\n`;
  const grant = (layer: string, count: number | string, reason = "2026-12-31: no smaller form") =>
    `${GRANT_KEY}-${layer}:\n  count: ${count}\n  reason: "${reason}"\n`;

  it("reads a grant per layer and adds up the grants of several issue files", () => {
    const { grants, invalid } = layerGrants([
      { path: "plan/issues/1-a.md", text: issue(grant("middle", 40) + grant("output", 7)) },
      { path: "plan/issues/2-b.md", text: issue(grant("middle", 2)) },
      { path: "plan/issues/3-c.md", text: issue("loc-budget-allow:\n  - src/ir/a.ts\n") },
    ]);
    expect(invalid).toEqual([]);
    expect(grants.get("middle")).toEqual({ count: 42, sources: ["plan/issues/1-a.md", "plan/issues/2-b.md"] });
    expect(grants.get("output")).toEqual({ count: 7, sources: ["plan/issues/1-a.md"] });
    expect(grants.has("built-ins")).toBe(false);
  });

  it("reports a grant without a positive count or without a reason, and does not count it", () => {
    const { grants, invalid } = layerGrants([
      { path: "plan/issues/1-a.md", text: issue(grant("middle", 0)) },
      { path: "plan/issues/2-b.md", text: issue(grant("output", 5, "")) },
      { path: "plan/issues/3-c.md", text: issue(`${GRANT_KEY}-built-ins: 12\n`) },
    ]);
    expect(grants.size).toBe(0);
    expect(invalid).toEqual([
      `${GRANT_KEY}-middle in plan/issues/1-a.md`,
      `${GRANT_KEY}-built-ins in plan/issues/3-c.md`,
      `${GRANT_KEY}-output in plan/issues/2-b.md`,
    ]);
  });

  const growthOf = (middle: number, output = 0) =>
    new Map([
      ["middle", { lines: middle, files: middle === 0 ? [] : [{ path: "src/ir/a.ts", lines: middle }] }],
      ["built-ins", { lines: 0, files: [] }],
      ["output", { lines: output, files: output === 0 ? [] : [{ path: "src/wasm/b.ts", lines: output }] }],
    ]);
  const granted = (count: number) => new Map([["middle", { count, sources: ["plan/issues/1-a.md"] }]]);

  it("passes a layer that shrinks, stays, or grows within its grant", () => {
    expect(judgeLayers(growthOf(-5), new Map()).over).toEqual([]);
    expect(judgeLayers(growthOf(0), new Map()).over).toEqual([]);
    const within = judgeLayers(growthOf(40), granted(40));
    expect(within.over).toEqual([]);
    expect(within.used).toEqual(["    layer middle: +40 code lines, 40 granted by plan/issues/1-a.md"]);
    expect(within.summary).toBe("middle +40, built-ins 0, output 0");
  });

  it("fails a layer that grows without a grant or past it, and lists the files that grew, largest first", () => {
    expect(judgeLayers(growthOf(1), new Map()).over).toEqual([
      { id: "middle", lines: 1, granted: 0, grown: [{ path: "src/ir/a.ts", lines: 1 }] },
    ]);
    expect(judgeLayers(growthOf(41), granted(40)).over.map(({ id, granted }) => [id, granted])).toEqual([
      ["middle", 40],
    ]);
    const mixed = new Map([
      [
        "middle",
        {
          lines: 5,
          files: [
            { path: "src/ir/shrunk.ts", lines: -20 },
            { path: "src/ir/small.ts", lines: 5 },
            { path: "src/ir/large.ts", lines: 20 },
          ],
        },
      ],
    ]);
    expect(judgeLayers(mixed, new Map()).over[0].grown).toEqual([
      { path: "src/ir/large.ts", lines: 20 },
      { path: "src/ir/small.ts", lines: 5 },
    ]);
  });

  it("another layer's grant does not cover a layer", () => {
    expect(judgeLayers(growthOf(0, 3), granted(100)).over.map(({ id }) => id)).toEqual(["output"]);
  });

  it("prints the block that grants exactly the growth", () => {
    const report = overBudgetReport(judgeLayers(growthOf(12, 3), new Map()).over);
    expect(report).toContain("    middle: +12\n      +12 src/ir/a.ts");
    expect(report).toContain(`  ${GRANT_KEY}-middle:\n    count: 12\n    reason: `);
    expect(report).toContain(`  ${GRANT_KEY}-output:\n    count: 3\n    reason: `);
  });

  it("measures every layer of a tree and puts the rest under unbudgeted", () => {
    const sizes = layerSizes([
      { path: "src/ir/a.ts", text: `// c\n${code(3)}` },
      { path: "src/ir/b.ts", text: code(2) },
      { path: "src/stdlib/generated/x.ts", text: code(7) },
    ]);
    expect([...sizes.keys()]).toEqual([...LAYERS.map(({ id }) => id), "unbudgeted"]);
    expect(sizes.get("middle")).toEqual({ files: 2, raw: 6, code: 5 });
    expect(sizes.get("unbudgeted")).toEqual({ files: 1, raw: 7, code: 7 });
  });
});

describe("#10761 — the gate on a change-set", () => {
  const repo = stageLineGate();
  afterAll(() => repo.dispose());

  const ISSUE = "plan/issues/1-an-issue.md";
  repo.write("src/ir/a.ts", code(10));
  repo.write("src/ir/b.ts", code(10, "w"));
  repo.write("src/checker/c.ts", code(10));
  repo.write(ISSUE, "---\nid: 1\n---\n# An issue\n");
  const base = repo.baseOf("src", "plan");

  /** Run the gate on the base with these files written over it, then put the base back. */
  function gateWith(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    const result = repo.gate(base);
    repo.git("checkout", "--", "src", "plan");
    repo.git("clean", "-fdq", "--", "src", "plan");
    return result;
  }
  const issueGranting = (count: number) =>
    `---\nid: 1\n${GRANT_KEY}-middle:\n  count: ${count}\n  reason: "2026-12-31: no smaller form"\n---\n# An issue\n`;

  it("fails growth of a layer, names the file and prints the grant", () => {
    const result = gateWith({ "src/ir/a.ts": code(15) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("LOC budget gate FAILED");
    expect(result.stderr).toContain("    middle: +5\n      +5 src/ir/a.ts");
    expect(result.stderr).toContain(`  ${GRANT_KEY}-middle:\n    count: 5\n`);
    expect(result.stderr).not.toContain("loc-budget-allow");
  });

  it("passes growth that the change-set's own issue file grants, and says who granted it", () => {
    const result = gateWith({ "src/ir/a.ts": code(15), [ISSUE]: issueGranting(5) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`    layer middle: +5 code lines, 5 granted by ${ISSUE}`);
    expect(result.stdout).toContain("Layer budget: OK — code lines middle +5, built-ins 0, output 0.");
  });

  it("fails growth past the grant", () => {
    const result = gateWith({ "src/ir/a.ts": code(16), [ISSUE]: issueGranting(5) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("    middle: +6 (5 granted)");
  });

  it("warns about a grant without a reason and does not count it", () => {
    const noReason = `---\nid: 1\n${GRANT_KEY}-middle:\n  count: 5\n---\n# An issue\n`;
    const result = gateWith({ "src/ir/a.ts": code(15), [ISSUE]: noReason });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${GRANT_KEY}-middle in ${ISSUE} lacks a positive count or a reason`);
    expect(result.stderr).toContain("    middle: +5\n");
  });

  it("passes code that moves between files of a layer, and comments and imports that are added", () => {
    const moved = gateWith({
      "src/ir/a.ts": code(4),
      "src/ir/new.ts": `import { w0 } from "./b.js";\n\n// Why this is its own module.\n${code(6)}`,
    });
    expect(moved.status, moved.stderr).toBe(0);
    expect(moved.stdout).toContain("2 changed src file(s)");
    expect(moved.stdout).toContain("net +3 LOC");
    expect(moved.stdout).toContain("code lines middle 0, built-ins 0, output 0.");
  });

  it("passes growth that the same layer gives back, and growth outside the layers", () => {
    const offset = gateWith({ "src/ir/a.ts": code(18), "src/ir/b.ts": code(1, "w") });
    expect(offset.status, offset.stderr).toBe(0);
    expect(offset.stdout).toContain("code lines middle -1, built-ins 0, output 0.");
    const outside = gateWith({ "src/checker/c.ts": code(400), "src/stdlib/generated/x.ts": code(400) });
    expect(outside.status, outside.stderr).toBe(0);
  });

  it("does not let a shrinking layer pay for a growing one", () => {
    const result = gateWith({ "src/ir/a.ts": code(1), "src/backend/linear/emit.ts": code(4) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("    output: +4\n      +4 src/backend/linear/emit.ts");
    expect(result.stderr).not.toContain("    middle:");
  });
});
