import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildSync } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runDogfoodScript } from "./run-dogfood-script";
import { compileProject } from "../../src/index.ts";
import { instantiateProject } from "../helpers/instantiate-project.js";

// @ts-expect-error — .mjs dogfood setup has no declaration file
import { loadLitUpstreamSuitePin, setupLitImplementation } from "./setup-lit-upstream-suite.mjs";

// @ts-expect-error — .mjs dogfood adapter has no declaration file
import { checkLitTypes } from "./lit-upstream-suite.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// Native failures (including unavailable CSS features in jsdom) are recorded separately.
const TYPE_FILE = "packages/lit-html/src/test/directives/types_are_inferrable_test.ts";
const STYLE_FILE = "packages/lit-element/src/test/lit-element_styling_apply_test.ts";
const SCORED_FLOOR = 652;

describe("lit upstream suite", () => {
  it("compiles an entry that imports a published Lit package", async () => {
    const implementation = setupLitImplementation();
    const projectRoot = join(implementation.root, ".js2wasm-link-test");
    const entry = join(projectRoot, "entry.ts");
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(
      entry,
      'import { isServer } from "lit-html/is-server.js"; export function run(): number { return isServer ? 1 : 0; }\n',
    );
    const result = await compileProject(entry, { allowJs: true, skipSemanticDiagnostics: true });
    const { instance } = await instantiateProject(result);
    // Without a page, a package's branch for Node is taken, and there `isServer` is true.
    expect(instance.exports.run?.()).toBe(1);
  });

  it("pins the source revision matching the published implementation packages", () => {
    const pin = loadLitUpstreamSuitePin();
    expect(pin.tag).toBe("lit@3.3.3");
    expect(pin.commit).toBe("20afabd3c5bfd49fdcdf1b8518e05c7f99a46db6");

    // The `lit` tarball is a four-line barrel with no implementation in it, so
    // the suite pins the three packages that carry lit's code, and the page
    // stand-in that their builds for Node import. If this list ever collapses back to `lit`, the suite would be
    // measuring a re-export list again — which is the whole reason #3977 exists.
    expect(pin.implementation.map((entry: { name: string }) => entry.name).sort()).toEqual([
      "@lit-labs/ssr-dom-shim",
      "@lit/reactive-element",
      "lit-element",
      "lit-html",
    ]);
    for (const entry of pin.implementation) {
      expect(entry.shasum, `${entry.name} must be pinned by sha1`).toMatch(/^[0-9a-f]{40}$/);
    }

    // The whole src/test tree of all three packages.
    expect(pin.testFiles.length).toBeGreaterThanOrEqual(58);
    expect(new Set(pin.testFiles).size).toBe(pin.testFiles.length);
    expect(pin.typeTestFiles).toEqual([TYPE_FILE]);
    expect(pin.testFiles).toContain(TYPE_FILE);
    expect(pin.testFiles).toContain(STYLE_FILE);
    expect(pin.developmentFiles).toHaveLength(6);
    expect(pin.developmentFiles).toEqual(pin.testFiles.filter((file: string) => file.includes("_dev_mode")));
    for (const file of pin.testFiles) {
      expect(pin.testDirectories.some((directory: string) => file.startsWith(`${directory}/`))).toBe(true);
    }
  });

  it("bundles the published styling shim used by the apply tests", () => {
    const { metafile } = buildSync({
      stdin: { contents: 'import "@webcomponents/shadycss/apply-shim.min.js";', resolveDir: HERE },
      bundle: true,
      write: false,
      platform: "browser",
      metafile: true,
    });
    expect(
      Object.keys(metafile.inputs).some((path) => path.endsWith("@webcomponents/shadycss/apply-shim.min.js")),
    ).toBe(true);
  });

  it("fails when a TypeScript assertion no longer reports the expected error", { timeout: 30000 }, () => {
    const root = mkdtempSync(join(tmpdir(), "lit-type-test-"));
    try {
      const file = "sample.ts";
      writeFileSync(join(root, file), "// @ts-expect-error\nexport const value: number = 1;\n");
      expect(() => checkLitTypes(file, root, { root })).toThrow(/TS2578/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const heavy = process.env.DOGFOOD_LIT_UPSTREAM === "1" ? it : it.skip;
  heavy("runs lit's own unit tests against compiled Wasm", { timeout: 3_600_000 }, async () => {
    const out = await runDogfoodScript(join(HERE, "lit-upstream-suite.mjs"), ["--json"], {
      maxBuffer: 256 * 1024 * 1024,
    });
    const report = JSON.parse(out);

    expect(report.upstreamSuite.commit).toBe("20afabd3c5bfd49fdcdf1b8518e05c7f99a46db6");

    const pin = loadLitUpstreamSuitePin();
    expect(report.upstreamSuite.typeChecks).toEqual([{ file: TYPE_FILE, compiler: expect.any(String) }]);
    expect(report.upstreamSuite.developmentFiles).toEqual(pin.developmentFiles);
    const casesFor = (file: string) => report.results.tests.filter((entry: { file: string }) => entry.file === file);
    expect(casesFor(TYPE_FILE)).toEqual([]);
    for (const file of pin.developmentFiles) {
      const cases = casesFor(file);
      expect(cases.length, file).toBeGreaterThanOrEqual(file.endsWith("/reactive-element_dev_mode_test.ts") ? 9 : 1);
      expect(
        cases.every((entry: { status: string }) => entry.status === "passed"),
        file,
      ).toBe(true);
    }
    expect(casesFor(STYLE_FILE)).toHaveLength(4);
    expect(report.compile.details).toContainEqual(
      expect.objectContaining({ file: STYLE_FILE, success: true, validates: true }),
    );
    expect(report.extraction.filesDeferred).toBe(0);
    expect(report.extraction.filesWithoutResultDetail).toEqual([]);
    expect(report.results.scored).toBeGreaterThanOrEqual(SCORED_FLOOR);
    expect(report.results.passed).toBe(report.results.scored);
  });
});
