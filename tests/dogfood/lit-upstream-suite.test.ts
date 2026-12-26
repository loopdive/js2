import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runDogfoodScript } from "./run-dogfood-script";
import { compileProject, instantiateLinkedProject } from "../../src/index.ts";

// @ts-expect-error — .mjs dogfood setup has no declaration file
import { loadLitUpstreamSuitePin, setupLitImplementation } from "./setup-lit-upstream-suite.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// Every test that lit does not skip runs, whole file by whole file. Two files of styles (25 tests) need what jsdom does
// not have, so those fail in Node too and do not count.
const SCORED_FLOOR = 652;

describe("lit upstream suite", () => {
  it("compiles a published Lit provider once across test entries", async () => {
    const implementation = setupLitImplementation();
    const projectRoot = join(implementation.root, ".js2wasm-link-test");
    const entry = join(projectRoot, "entry.ts");
    mkdirSync(projectRoot, { recursive: true });
    const cacheDir = mkdtempSync(join(projectRoot, ".cache-"));
    writeFileSync(
      entry,
      'import { isServer } from "lit-html/is-server.js"; export function run(): number { return isServer ? 1 : 0; }\n',
    );
    const options = { allowJs: true, emitWat: false, skipSemanticDiagnostics: true, packageCacheDir: cacheDir };
    const first = await compileProject(entry, options);
    expect(first.linkPlan).toMatchObject({ mode: "separate", compiledProviders: 1, cachedProviders: 0 });
    const linked = await instantiateLinkedProject(first);
    // Without a page, a package's branch for Node is taken, and there `isServer` is true.
    expect(linked.instance.exports.run?.()).toBe(1);

    const second = await compileProject(entry, options);
    expect(second.linkPlan).toMatchObject({ mode: "separate", compiledProviders: 0, cachedProviders: 1 });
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
    for (const file of pin.testFiles) {
      expect(pin.testDirectories.some((directory: string) => file.startsWith(`${directory}/`))).toBe(true);
    }
  });

  const heavy = process.env.DOGFOOD_LIT_UPSTREAM === "1" ? it : it.skip;
  heavy("runs lit's own unit tests against compiled Wasm", { timeout: 3_600_000 }, async () => {
    const out = await runDogfoodScript(join(HERE, "lit-upstream-suite.mjs"), ["--json"], {
      maxBuffer: 256 * 1024 * 1024,
    });
    const report = JSON.parse(out);

    expect(report.upstreamSuite.commit).toBe("20afabd3c5bfd49fdcdf1b8518e05c7f99a46db6");

    expect(report.extraction.filesDeferred).toBe(0);
    expect(report.extraction.filesWithoutResultDetail).toEqual([]);
    expect(report.results.scored).toBeGreaterThanOrEqual(SCORED_FLOOR);
    expect(report.results.passed).toBe(report.results.scored);
  });
});
