// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7696) The M1 driver generator and the wall census, on their pure parts and one small compile. The acorn
// compile itself is opt-in work (`pnpm run dogfood:acorn-prepared`): it takes minutes.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { generateDriver, pinnedAcorn, scriptForm } from "./acorn-prepared-driver.mjs";
import {
  DEFAULT_INPUT,
  PARSE_OPTIONS,
  census,
  leadingStatements,
  peel,
  refusalFamily,
} from "./acorn-prepared-walls.mjs";

const acorn = await pinnedAcorn();

/** The M1 program run by Node itself: what the compiled binary has to reproduce. */
function runInNode(driver: string): unknown {
  try {
    runInNewContext(acorn.script + driver);
    return "completed";
  } catch (thrown) {
    return thrown;
  }
}

describe("acorn M1 driver (#7696)", () => {
  it("removes exactly the export list from the dist module", () => {
    expect(scriptForm("var a = 1;\nexport { a };\n")).toBe("var a = 1;\n\n");
    expect(acorn.script).not.toMatch(/^export /m);
    expect(() => scriptForm("export var a = 1;")).toThrow(/one export list/);
  });

  it("generates checks the Script form of acorn satisfies in Node", () => {
    const { source, checks } = generateDriver(acorn.oracle, DEFAULT_INPUT, PARSE_OPTIONS);
    expect(checks).toContainEqual({
      path: "ast.body[0].declarations[0].id.name",
      expected: '"x"',
    });
    expect(checks).toContainEqual({ path: "ast.body.length", expected: "1" });
    expect(runInNode(source)).toBe("completed");
  });

  it("fails on the broken check, by its number", () => {
    const { source, checks } = generateDriver(acorn.oracle, DEFAULT_INPUT, PARSE_OPTIONS, { breakCheck: true });
    expect(runInNode(source)).toBe(checks.length);
  });

  it("skips a RegExp value and keeps its pattern", () => {
    const { checks } = generateDriver(acorn.oracle, "/a+/g", PARSE_OPTIONS);
    expect(checks.some(({ path }) => path.endsWith(".value"))).toBe(false);
    expect(checks).toContainEqual({
      path: "ast.body[0].expression.regex.pattern",
      expected: '"a+"',
    });
  });
});

describe("acorn wall census (#7696)", () => {
  it("peels every site of the walls #7684 records", () => {
    const all = ["regexp-literal", "new-regexp", "or-function", "symbol-guard"];
    const { text, sites } = peel(acorn.script, all);
    expect(sites).toEqual({
      "regexp-literal": 15,
      "new-regexp": 5,
      "or-function": 2,
      "symbol-guard": 1,
    });
    expect(Object.values(peel(text, all).sites)).toEqual([0, 0, 0, 0]);
    expect(() => peel("", ["nope"])).toThrow(/unknown peel/);
  });

  it("cuts a program after whole top-level statements", () => {
    expect(leadingStatements("var a = 1;\nfunction f() { return a; }\nf();\n", 2)).toBe(
      "var a = 1;\nfunction f() { return a; }\n",
    );
  });

  it("groups refusals that differ only in names and numbers", () => {
    const family = refusalFamily({
      code: "c",
      detail: 'ir/from-ast: assignment to "cur" (f64) got dynamic in getLineInfo',
    });
    expect(family).toBe(
      refusalFamily({
        code: "c",
        detail: 'ir/from-ast: assignment to "ch" (f64) got dynamic in pp$9.x',
      }),
    );
  });

  it("reports a compiled program's abort bodies and how its run ends", async () => {
    const done = await census("function f(a) { return a + 1; }\nif (f(1) !== 2) throw 1;\n");
    expect(done).toMatchObject({
      compiled: true,
      abortBodies: { count: 0 },
      run: { imports: 0, completed: true },
    });
    const thrown = await census("function f(a) { return a + 1; }\nif (f(1) !== 3) throw 1;\n");
    expect(thrown.run).toMatchObject({ completed: false });
  }, 120_000);
});
