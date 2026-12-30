// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7696) The M1 driver generator and the wall census, on their pure parts and one small compile. The acorn
// compile itself is opt-in work (`pnpm run dogfood:acorn-prepared`): it takes minutes.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { loadInputs } from "./acorn-corpus.mjs";
import {
  AST_DIGEST,
  astDigest,
  generateDriver,
  locateFailingCheck,
  pinnedAcorn,
  scriptForm,
} from "./acorn-prepared-driver.mjs";
import {
  BASE_INPUTS,
  census,
  corpusInputs,
  leadingStatements,
  peel,
  programForm,
  refusalFamily,
  selfParseInput,
  summary,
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

/** Two top-level statements, so a digest check can name the second. */
const STATEMENTS = { name: "statements", source: "a; b;", options: { ecmaVersion: 2022 } };

describe("acorn M1 driver (#7696)", () => {
  it("compiles acorn as a Script or as its dist module", () => {
    expect(programForm(acorn, "script")).toBe(acorn.script);
    expect(programForm(acorn, "module")).toBe(acorn.module);
    expect(acorn.module).toMatch(/^export \{/m);
    expect(() => programForm(acorn, "esm")).toThrow(/unknown form/);
  });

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

  it("keeps the native messaging script and module in the differential corpus", () => {
    const inputs = loadInputs({ includeAcornSelf: false, entryModulePath: undefined });
    const real = inputs.filter(({ group }) => group === "real");
    expect(real.map(({ name, opts }) => [name, opts.sourceType])).toEqual([
      ["real/background.js", "script"],
      ["real/edge.js", "module"],
    ]);
    const edge = real[1]!;
    const { body } = acorn.oracle.parse(edge.src, edge.opts);
    expect(body).toHaveLength(6);
    expect(body[2]).toMatchObject({
      type: "ExportNamedDeclaration",
      declaration: { async: true, id: { name: "runWithEdge" } },
    });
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

  it.each([
    { inputs: BASE_INPUTS, digest: false },
    { inputs: [STATEMENTS], digest: true },
  ])("fails on the broken check, by its number, and bisects to it (digest: $digest)", async ({ inputs, digest }) => {
    const driver = (limit?: number) => generateDriver(acorn.oracle, inputs, { limit, digest, breakCheck: true });
    const broken = driver();
    expect(runInNode(broken.source)).toBe(broken.checks.length);
    const completes = async (limit: number) => runInNode(driver(limit).source) === "completed";
    expect(await locateFailingCheck(completes, broken.checks.length)).toBe(broken.checks.length);
    expect(await locateFailingCheck(async () => false, 5)).toBe(0);
  });
});

describe("acorn self-parse by AST digest (#7719)", () => {
  const fnv1a = (text: string) => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
    return hash;
  };

  it("hashes by 32-bit FNV-1a without Math.imul, and tells the value kinds apart", () => {
    expect(AST_DIGEST).not.toMatch(/Math|JSON/);
    expect(astDigest("x\u{1F600}")).toEqual({ count: 1, hash: fnv1a("s3:x\u{1F600}") });
    const hashes = [null, undefined, 0, -0, "0", false, [], {}].map((value) => astDigest(value).hash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("ignores a literal value that its regex or bigint field carries", () => {
    const ast = acorn.oracle.parse("/a/g; 1n;", { ecmaVersion: 2022 });
    const before = astDigest(ast);
    for (const statement of ast.body) statement.expression.value = null;
    expect(astDigest(ast)).toEqual(before);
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

  it("fails exactly the hash check of the statement whose AST changed", () => {
    const perturbed = {
      parse(source: string, options: object) {
        const ast = acorn.oracle.parse(source, options);
        ast.body[1].expression.name = "c";
        return ast;
      },
    };
    const { checks: expected } = generateDriver(acorn.oracle, [STATEMENTS], { digest: true });
    const { source, checks } = generateDriver(perturbed, [STATEMENTS], { digest: true });
    const differing = checks.flatMap((check, index) => (check.expected === expected[index].expected ? [] : [index]));
    expect(differing.map((index) => checks[index].path)).toEqual(["digest[1].hash"]);
    expect(runInNode(source)).toBe(differing[0] + 1);
  });

  it("narrows a statement to its own per-field checks", () => {
    const fields = generateDriver(acorn.oracle, [STATEMENTS]).checks;
    const narrowed = generateDriver(acorn.oracle, [STATEMENTS], { statement: 1 });
    expect(narrowed.checks.map(({ path }) => path)).toEqual(
      fields.map(({ path }) => path).filter((path) => path.startsWith("ast.body[1].") || path === "error"),
    );
    expect(runInNode(narrowed.source)).toBe("completed");
  });

  it.runIf(process.env.ACORN_PREPARED === "1")(
    "compiled acorn parses the corpus and itself like node-acorn on the Prepared path",
    async () => {
      // `ACORN_PREPARED_FORM=module` switches to milestone M2 (#7714).
      const form = process.env.ACORN_PREPARED_FORM ?? "script";
      const inputs = [...BASE_INPUTS, ...corpusInputs(), selfParseInput(acorn)];
      const compile = (breakCheck: boolean) =>
        census(programForm(acorn, form) + generateDriver(acorn.oracle, inputs, { digest: true, breakCheck }).source);
      const found = await compile(false);
      // A standalone binary exports no exception tag, so the thrown check number cannot be read here.
      const message = `${summary(found)}; to name the failing check, run \`pnpm run dogfood:acorn-prepared --corpus --self-parse --locate\``;
      expect(found.abortBodies?.count, message).toBe(0);
      expect(found.run?.completed, message).toBe(true);
      const broken = await compile(true);
      expect(broken.run?.completed, `a failing check passed, so the driver did not run: ${summary(broken)}`).toBe(
        false,
      );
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
