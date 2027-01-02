// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NPM_COMPAT_ALL_PACKAGE_NAMES } from "./dogfood/npm-compat-catalog.mjs";
import { downloads, popularNames, declarationsOnly } from "./dogfood/popular/setup.mjs";
import { packagePerfLimits } from "../scripts/lib/npm-compat-limits.mjs";
import { packageEntryCompileOptions, PACKAGE_ENTRY_LIMITS } from "./dogfood/package-entry-harness.mjs";
import { buildNpmCompatPerfDriver } from "./dogfood/npm-compat-perf-specs.mjs";
import { popularSpecs } from "./dogfood/popular/operations.mjs";
import { compareSamples, sampleEvidence } from "./dogfood/popular/evidence.mjs";
const json = (name: string) => JSON.parse(readFileSync(new URL("./dogfood/popular/" + name, import.meta.url), "utf8"));
describe("npm popular packages", () => {
  it("covers the download leaders once, including 50 new runtime packages", () => {
    const ranking = Object.keys(downloads.packages).sort((a, b) => downloads.packages[b] - downloads.packages[a]);
    expect(ranking.length).toBeGreaterThanOrEqual(downloads.candidateCount);
    expect(ranking.slice(0, 54).filter((name) => name !== "typescript")).toEqual(popularNames);
    expect(popularNames.filter(declarationsOnly)).toEqual(["@types/node", "undici-types", "type-fest"]);
    expect(Object.keys(popularSpecs)).toHaveLength(50);
    expect(Object.keys(popularSpecs).sort()).toEqual(
      popularNames.filter((name: string) => !declarationsOnly(name)).sort(),
    );
    for (const name of ranking.slice(0, 54))
      expect(NPM_COMPAT_ALL_PACKAGE_NAMES.filter((n: string) => n === name)).toEqual([name]);
  });
  it("pins each public entry with a registry integrity check", () => {
    const entries = json("entries.json");
    const dependencies = json("package.json").dependencies;
    const lock = json("package-lock.json").packages;
    expect(lock[""].dependencies).toEqual(dependencies);
    for (const name of popularNames) {
      expect(entries[name]).toMatch(/\.[cm]?js$|\.d\.ts$/);
      expect(lock["node_modules/" + name].version).toBe(dependencies[name]);
      expect(lock["node_modules/" + name].integrity).toMatch(/^sha512-/);
      if (!declarationsOnly(name)) expect(new Set(popularSpecs[name].samples).size).toBe(3);
    }
  });
  it("supplies private storage to the public source-map entry and both drivers", () => {
    const options = { platform: "node", privateFs: true };
    expect(popularSpecs["source-map"]).toMatchObject(options);
    expect(packagePerfLimits("source-map")).toEqual(PACKAGE_ENTRY_LIMITS);
    expect(packageEntryCompileOptions("source-map")).toMatchObject(options);
    expect(packageEntryCompileOptions("semver")).not.toHaveProperty("privateFs");
  });
  it("gives isexe and which programs to find in the file system of the driver (#10743)", () => {
    for (const name of ["isexe", "which"]) {
      const spec = popularSpecs[name];
      expect(spec).toMatchObject({ platform: "node", privateFs: true });
      expect(packagePerfLimits(name)).toEqual(PACKAGE_ENTRY_LIMITS);
      const driver = buildNpmCompatPerfDriver(spec, "x", "standalone-dynamic");
      expect(driver).toContain('writeFileSync("/bin/sh", "", { mode: 0o755 });');
      expect(driver).toContain('writeFileSync("/bin/ls", "", { mode: 0o755 });');
    }
    expect(buildNpmCompatPerfDriver(popularSpecs.ms, "x", "standalone-dynamic")).not.toContain("node:fs");
  });
  it("catches mismatches that cancel out and traps without crediting blocked calls", async () => {
    const node = (seed: number) => seed;
    const bad = await compareSamples(3, node, (_: number, s: number) => 2 - s);
    expect(bad).toMatchObject({ passed: 1, total: 3, status: "measured" });
    expect(
      await compareSamples(3, node, () => {
        throw Error("trap");
      }),
    ).toMatchObject({ passed: 0, total: 3 });
    expect(
      await compareSamples(
        3,
        () => NaN,
        () => 0,
      ),
    ).toMatchObject({ status: "blocked" });
    expect(sampleEvidence({ lanes: { standaloneDynamic: { apiTests: bad } } })).toBe(bad);
    expect(sampleEvidence({ lanes: { standalone: { status: "measured" } } })).toMatchObject({ status: "blocked" });
  });
});
