// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7696) The M1 driver generator and the wall census, on their pure parts and one small compile. The acorn
// compile itself is opt-in work (`pnpm run dogfood:acorn-prepared`): it takes minutes.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { AST_DIGEST, generateDriver, locateFailingCheck, pinnedAcorn, scriptForm } from "./acorn-prepared-driver.mjs";
import {
  BASE_INPUTS,
  census,
  corpusInputs,
  leadingStatements,
  peel,
  refusalFamily,
  selfParseInput,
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

describe("acorn self-parse by AST digest (#7719)", () => {
  const astDigest = new Function(`${AST_DIGEST}\nreturn __astDigest;`)();
  const fnv1a = (text: string) => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
    return hash;
  };
  const statements = { name: "statements", source: "a; b;", options: { ecmaVersion: 2022 } };

  it("hashes by 32-bit FNV-1a without Math.imul, and tells the value kinds apart", () => {
    expect(AST_DIGEST).not.toMatch(/Math|JSON/);
    expect(astDigest("x\u{1F600}")).toEqual({ count: 1, hash: fnv1a("s3:x\u{1F600}") });
    const hashes = [null, undefined, 0, "0", false, [], {}].map((value) => astDigest(value).hash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("checks root fields, body length and two digests per statement, and acorn in Node satisfies them", () => {
    const inputs = [...BASE_INPUTS, ...corpusInputs(), selfParseInput(acorn)];
    const { source, checks } = generateDriver(acorn.oracle, inputs, { digest: true });
    const selfParse = checks.filter(({ input }) => input === "self-parse");
    const statementCount = acorn.oracle.parse(acorn.module, selfParseInput(acorn).options).body.length;
    expect(selfParse).toContainEqual({
      input: "self-parse",
      path: "ast.body.length",
      expected: String(statementCount),
    });
    expect(selfParse.filter(({ path }) => path.startsWith("digest["))).toHaveLength(2 * statementCount);
    expect(source.match(/function __astDigest/g)).toHaveLength(1);
    expect(runInNode(source)).toBe("completed");
    expect(runInNode(generateDriver(acorn.oracle, inputs, { digest: true, limit: 7 }).source)).toBe("completed");
  });

  it("fails on the broken check, by its number, and bisects to it", async () => {
    const driver = (limit?: number) =>
      generateDriver(acorn.oracle, [statements], { digest: true, breakCheck: true, limit });
    const { source, checks } = driver();
    expect(runInNode(source)).toBe(checks.length);
    const completes = async (limit: number) => runInNode(driver(limit).source) === "completed";
    expect(await locateFailingCheck(completes, checks.length)).toBe(checks.length);
  });

  it("fails exactly the hash check of the statement whose AST changed", () => {
    const perturbed = {
      parse(source: string, options: object) {
        const ast = acorn.oracle.parse(source, options);
        ast.body[1].expression.name = "c";
        return ast;
      },
    };
    const { checks: expected } = generateDriver(acorn.oracle, [statements], { digest: true });
    const { source, checks } = generateDriver(perturbed, [statements], { digest: true });
    const differing = checks.flatMap((check, index) => (check.expected === expected[index].expected ? [] : [index]));
    expect(differing.map((index) => checks[index].path)).toEqual(["digest[1].hash"]);
    expect(runInNode(source)).toBe(differing[0] + 1);
  });

  /** Why a census's run did not complete: the refusal, the abort-body families, or the run's error and frames. */
  const verdict = (found: Awaited<ReturnType<typeof census>>) => {
    if (!found.compiled) return `refused: ${found.refusal.code}: ${found.refusal.detail}`;
    if (found.abortBodies.count > 0)
      return `abort bodies: ${found.abortBodies.families.map(({ family, count }) => `${count}× ${family}`).join("; ")}`;
    return found.run.completed ? "completed" : `run: ${found.run.error} at ${found.run.frames.join(" < ")}`;
  };

  it.runIf(process.env.ACORN_PREPARED === "1")(
    "compiled acorn parses the corpus like node-acorn on the Prepared path",
    async () => {
      const driver = generateDriver(acorn.oracle, [...BASE_INPUTS, ...corpusInputs()], { digest: true });
      const found = await census(acorn.script + driver.source);
      expect(found.run?.completed, verdict(found)).toBe(true);
    },
    1_800_000,
  );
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
