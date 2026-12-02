// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7696) The M1 driver generator and the wall census, on their pure parts and one small compile. The acorn
// compile itself is opt-in work (`pnpm run dogfood:acorn-prepared`): it takes minutes.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { corpusInputs } from "./dogfood/acorn-corpus-inputs.mjs";
import { generateDriver, locateFailingCheck, pinnedAcorn, scriptForm } from "./dogfood/acorn-prepared-driver.mjs";
import { BASE_INPUTS, census, leadingStatements, peel, refusalFamily } from "./dogfood/acorn-prepared-walls.mjs";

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

  it("checks every field of a valid and an invalid input, and acorn in Node satisfies them", () => {
    const { source, checks } = generateDriver(acorn.oracle, BASE_INPUTS);
    expect(checks).toContainEqual({
      input: "valid",
      path: "ast.body[0].declarations[0].id.name",
      expected: '"x"',
    });
    expect(checks).toContainEqual({
      input: "valid",
      path: "ast.end",
      expected: "9",
    });
    expect(checks).toContainEqual({
      input: "valid",
      path: "error",
      expected: "null",
    });
    expect(checks).toContainEqual({
      input: "invalid",
      path: "error.message",
      expected: '"Unexpected token (1:8)"',
    });
    expect(checks).toContainEqual({
      input: "invalid",
      path: "error.pos",
      expected: "8",
    });
    expect(runInNode(source)).toBe("completed");
  });

  it("covers the corpus with the oracle's options for each file", () => {
    const inputs = corpusInputs();
    expect(inputs).toHaveLength(20);
    expect(inputs.filter(({ options }) => options.sourceType === "module")).toHaveLength(3);
    const { source, checks } = generateDriver(acorn.oracle, inputs);
    expect(checks.filter(({ path }) => path === "error").every(({ expected }) => expected === "null")).toBe(true);
    expect(checks).toContainEqual(
      expect.objectContaining({
        input: "corpus/regex.js",
        path: expect.stringMatching(/regex\.pattern$/),
      }),
    );
    expect(checks.some(({ path }) => /\.regex$|\.value\.source$/.test(path))).toBe(false);
    expect(runInNode(source)).toBe("completed");
  });

  it("writes a non-finite number as an expression, not as null", () => {
    const { source, checks } = generateDriver(acorn.oracle, [
      { name: "huge", source: "1e400", options: { ecmaVersion: 2022 } },
    ]);
    expect(checks).toContainEqual({
      input: "huge",
      path: "ast.body[0].expression.value",
      expected: "(1/0)",
    });
    expect(runInNode(source)).toBe("completed");
  });

  it("fails on the broken check, by its number, and bisects to it", async () => {
    const broken = generateDriver(acorn.oracle, BASE_INPUTS, {
      breakCheck: true,
    });
    expect(runInNode(broken.source)).toBe(broken.checks.length);
    const completes = async (limit: number) =>
      runInNode(generateDriver(acorn.oracle, BASE_INPUTS, { limit, breakCheck: true }).source) === "completed";
    expect(await locateFailingCheck(completes, broken.checks.length)).toBe(broken.checks.length);
    expect(await locateFailingCheck(async () => false, 5)).toBe(0);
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

  it("names a refusal of the path and a syntax error", async () => {
    expect(await census("var re = /a/;\nre;\n")).toMatchObject({
      compiled: false,
      refusal: { code: "regexp-constructor-unsupported" },
    });
    expect(await census("var = ;\n")).toMatchObject({
      compiled: false,
      refusal: { code: "frontend-syntax", errors: expect.any(Number) },
    });
  }, 120_000);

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
