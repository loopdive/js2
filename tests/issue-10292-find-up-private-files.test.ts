// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { packagePerfLimits } from "../scripts/lib/npm-compat-limits.mjs";
import { packageEntryCompileOptions, PACKAGE_ENTRY_LIMITS } from "./dogfood/package-entry-harness.mjs";
import { describe, expect, it } from "vitest";
import { setupPopular } from "./dogfood/popular/setup.mjs";
import { popularSpecs } from "./dogfood/popular/operations.mjs";

describe("find-up in the npm compatibility report", () => {
  it("uses the same isolated Node platform for the find-up entry and drivers", () => {
    const spec = popularSpecs["find-up"];
    expect(spec).toMatchObject({ platform: "node", privateFs: true });
    expect(spec.samples).toEqual(["package.json", "js2-missing-file", "node_modules"]);
    expect(packageEntryCompileOptions("find-up")).toMatchObject({ platform: "node", privateFs: true });
    expect(packagePerfLimits("find-up")).toEqual(PACKAGE_ENTRY_LIMITS);
    expect(packageEntryCompileOptions("ms")).not.toHaveProperty("privateFs");
  });
  // Only install the pinned packages for an explicit integration run.
  it.runIf(process.env.DOGFOOD_FIND_UP === "1")(
    "mirrors only the pinned manifests for find-up",
    async () => {
      const setup = setupPopular("find-up");
      expect(setup.privateFs).toEqual({
        "/package.json": readFileSync(new URL("./dogfood/popular/package.json", import.meta.url), "utf8"),
        "/node_modules/find-up/package.json": readFileSync(join(setup.root, "package.json"), "utf8"),
      });
      expect(packageEntryCompileOptions("find-up", setup.privateFs)).toMatchObject({ privateFs: setup.privateFs });
      expect(setupPopular("ms")).not.toHaveProperty("privateFs");
      const api = await import(/* @vite-ignore */ pathToFileURL(setup.entryModulePath).href);
      const spec = popularSpecs["find-up"];
      expect(spec.samples.map((input: string) => spec.nativeOperation(api, input))).toEqual([1, 0, 0]);
      expect(api.findUpSync("node_modules", { cwd: setup.driverRoot, type: "directory" })).toBe(
        join(setup.driverRoot, "node_modules"),
      );
    },
    200_000,
  );
});
