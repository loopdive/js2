import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runDogfoodScript } from "./run-dogfood-script";

// @ts-expect-error — .mjs dogfood module has no declaration file
import { reactJestProgram } from "./react-jest-program.mjs";
// @ts-expect-error — .mjs dogfood environment has no declaration file
import { installReactTestEnvironment } from "./react-test-environment.mjs";
import {
  isReactUpstreamSuiteCheckoutValid,
  loadReactUpstreamSuitePin,
  setupReactPackages,
  // @ts-expect-error — .mjs dogfood setup has no declaration file
} from "./setup-react-upstream-suite.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// Regression floors, not targets. Raise them whenever a compiler fix moves the numbers up.
const FLOORS = {
  react: { passed: 237, scored: 238 },
  "react-dom": { passed: 2_861, scored: 2_865 },
};

/** A repository of React's shape with one test file, and what every program of its tests loads. */
function writeRepository(root: string, test: string) {
  const files = {
    "packages/shared/forks/ReactFeatureFlags.readonly.js": "export const enableThings = true;",
    "packages/internal-test-utils/consoleMock.js":
      "export const patchConsoleMethods = () => {}; export const resetAllUnexpectedConsoleCalls = () => {};" +
      "export const assertConsoleLogsCleared = () => {};",
    "scripts/error-codes/codes.json": '{ "7": "It failed for %s." }',
    "packages/thing/src/__tests__/Thing-test.js": test,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

describe("react upstream suite", () => {
  it("provides the browser globals used by the native React oracle", () => {
    const dom = installReactTestEnvironment();
    try {
      expect(document.createElement("div").ownerDocument).toBe(document);
      expect(typeof window.requestAnimationFrame).toBe("function");
      expect(typeof customElements.define).toBe("function");
      expect((globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT).toBe(
        true,
      );
    } finally {
      dom.cleanup();
    }
  });

  it("rejects a malformed generated source checkout so setup can repair it", () => {
    const root = mkdtempSync(join(tmpdir(), "js2-react-suite-"));
    try {
      mkdirSync(join(root, ".git"));
      expect(isReactUpstreamSuiteCheckoutValid(root, "eaf3e95ca92be7a23d3c9cc8ffd6f199a40be401")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pins the source revision matching the published packages", () => {
    const pin = loadReactUpstreamSuitePin();
    expect(pin.tag).toBe("v19.2.6");
    expect(pin.commit).toBe("eaf3e95ca92be7a23d3c9cc8ffd6f199a40be401");
    for (const [name, atLeast] of [
      ["react", 18],
      ["react-dom", 129],
    ] as const) {
      expect(pin.packages.find((entry: { name: string }) => entry.name === name).version).toBe("19.2.6");
      expect(pin.suites[name].length).toBeGreaterThanOrEqual(atLeast);
      for (const file of pin.suites[name]) expect(file).toMatch(new RegExp(`^packages/${name}/src/.*-test\\.js$`));
    }
  });

  it("loads modules, mocks and conditions as React's own Jest setup does", async () => {
    const suiteRoot = mkdtempSync(join(tmpdir(), "js2-react-suite-"));
    const test = `
let React;
describe("things", () => {
  beforeEach(() => { jest.resetModules(); React = require("react"); });
  it("has a new React after each reset", () => {
    const first = React;
    jest.resetModules();
    expect(require("react")).not.toBe(first);
    expect(require("react").version).toBe("19.2.6");
  });
  it("turns JSX into elements", () => expect(<b id="x">text</b>.props).toEqual({ id: "x", children: "text", none: undefined }));
  // @gate !enableThings
  it("must fail", () => { throw new Error("as it should"); });
  // @gate enableThings
  it("runs with the flag", () => expect(__DEV__).toBe(false));
  it("takes a mock for a module", () => {
    jest.mock("scheduler", () => ({ isMock: true }));
    expect(require("scheduler").isMock).toBe(true);
  });
  it("cannot find what is not published", () => require("react-noop-renderer"));
});`;
    try {
      writeRepository(suiteRoot, test);
      const file = "packages/thing/src/__tests__/Thing-test.js";
      const setup = { suiteRoot, packages: setupReactPackages(), build: "production" };
      const { source, missing } = reactJestProgram([file], setup);
      expect(missing).toContain("react-noop-renderer");
      const program = join(suiteRoot, "program.mjs");
      const { transformSync } = await import("esbuild");
      writeFileSync(program, transformSync(source, { loader: "ts", format: "esm" }).code);
      const page = installReactTestEnvironment();
      try {
        const suite = await import(/* @vite-ignore */ program);
        const outcome: Record<string, string> = {};
        for (let index = 0; index < suite.upstreamTestCount(); index++) {
          const passed = (await suite.runUpstreamTest(index)) === 1;
          outcome[suite.upstreamTestNames()[index]] = passed ? "" : suite.upstreamTestErrors()[index];
        }
        expect(outcome).toEqual({
          [`${file} > has a new React after each reset`]: "",
          [`${file} > turns JSX into elements`]: "",
          [`${file} > [GATED, SHOULD FAIL] must fail`]: "",
          [`${file} > runs with the flag`]: "",
          [`${file} > takes a mock for a module`]: "",
          [`${file} > cannot find what is not published`]: "Cannot find module 'react-noop-renderer'",
        });
      } finally {
        page.cleanup();
      }
    } finally {
      rmSync(suiteRoot, { recursive: true, force: true });
    }
  });

  const heavy = process.env.DOGFOOD_REACT_UPSTREAM === "1" ? it : it.skip;
  heavy.each(["react", "react-dom"] as const)("runs the tests of %s", { timeout: 14_400_000 }, async (name) => {
    const out = await runDogfoodScript(join(HERE, "react-jest-suite.mjs"), [`--package=${name}`, "--json"], {
      maxBuffer: 256 * 1024 * 1024,
    });
    const report = JSON.parse(out);
    expect(report.extraction.filesWithoutResultDetail).toEqual([]);
    expect(report.extraction.failedTogether).toEqual([]);
    expect(report.compile.validated).toBe(report.compile.modules);
    expect(report.results.scored).toBeGreaterThanOrEqual(FLOORS[name].scored);
    expect(report.results.passed).toBeGreaterThanOrEqual(FLOORS[name].passed);
  });
});
