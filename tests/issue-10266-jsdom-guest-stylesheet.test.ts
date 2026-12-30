// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { packagePerfEntry } from "../scripts/lib/npm-compat-driver-program.mjs";
import { privateFileError, privateFileSetup } from "../src/node-library/private-files.js";
import { projectGuestFilename } from "../src/resolve/keyed-project-graph.js";
import { runHarness as jsdomWorkload } from "./dogfood/jsdom-harness.mjs";
import { runNpmCompatCatalogHarness } from "./dogfood/npm-compat-catalog-harness.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import { buildNpmCompatPerfDriver, NPM_COMPAT_PERF_SPECS } from "./dogfood/npm-compat-perf-specs.mjs";
import { createNpmWorkloadHarness } from "./dogfood/npm-workload-harness.mjs";

// Inspect the real child arguments and stop before compiling a thousand-module project.
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawnSync: spawn,
}));

async function probeOptions(start: () => Promise<unknown>) {
  const stop = new Error("captured probe");
  spawn.mockImplementationOnce(() => {
    throw stop;
  });
  await expect(start()).rejects.toBe(stop);
  const args: string[] = spawn.mock.lastCall![1];
  const i = args.findIndex((a) => a.includes("compile-project"));
  expect(i).toBeGreaterThan(0);
  return { entry: args[i + 1], options: JSON.parse(args[i + 2]) };
}

function checkAsset(root: string, files: Record<string, string>) {
  const setup = setupNpmCompatCatalogPackage("jsdom");
  const path = join(setup.root, "package/lib/jsdom/browser/default-stylesheet.css");
  const guest = projectGuestFilename(root, path);
  expect(guest).toBeDefined();
  expect(privateFileError(files)).toBeUndefined();
  expect(Object.keys(files)).toEqual([guest]);
  expect(files[guest!]).toBe(readFileSync(path, "utf8"));
  expect(privateFileSetup(files)).not.toContain(setup.root);
}

describe("#10266 pinned jsdom guest stylesheet", () => {
  it("uses the entry directory for the catalog probe", async () => {
    const { entry, options } = await probeOptions(() => runNpmCompatCatalogHarness("jsdom", { quiet: true }));
    expect(options.platform).toBe("node");
    checkAsset(dirname(entry), options.privateFs);
  });

  it("uses the public API driver directory for the workload", async () => {
    const { entry, options } = await probeOptions(() => jsdomWorkload({ quiet: true }));
    expect(options.platform).toBe("node");
    checkAsset(dirname(entry), options.privateFs);
  });

  it.each(["standalone-static", "standalone-dynamic"])("uses a single file for %s", (lane) => {
    const setup = setupNpmCompatCatalogPackage("jsdom");
    const spec = NPM_COMPAT_PERF_SPECS.jsdom;
    const { driverRoot, specifier } = packagePerfEntry(setup, spec);
    expect(spec.privateFs).toBe(true);
    expect(buildNpmCompatPerfDriver(spec, specifier, lane)).toContain('from "./package/lib/api.js"');
    checkAsset(driverRoot, setup.privateFs);
  });

  it.each([undefined, false, { "/own": "only" }])("preserves other workload settings (%j)", async (privateFs) => {
    const root = mkdtempSync(join(tmpdir(), "js2-other-workload-"));
    try {
      const probe = createNpmWorkloadHarness({
        name: "other",
        issue: null,
        setup: () => ({
          root,
          version: "1",
          pin: {},
          entryModulePath: join(root, "index.js"),
          privateFs: { "/secret": "unused" },
        }),
        driverPath: () => join(root, "driver.mjs"),
        driverSource: "export function runCase() { return 1; }",
        oracle: () => {
          throw new Error("unexpected run");
        },
        compile: privateFs === undefined ? {} : { privateFs },
      });
      const { options } = await probeOptions(() => probe({ quiet: true }));
      expect(options.privateFs).toEqual(privateFs);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
