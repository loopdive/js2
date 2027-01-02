// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  withProbeEnvironment,
} from "./dogfood/npm-compat-perf-specs.mjs";
import { setupPopular } from "./dogfood/popular/setup.mjs";

const spec = getNpmCompatPerfSpec("supports-color");
const host = { FORCE_COLOR: "0", TF_BUILD: "1", AGENT_NAME: "runner", TERM: "dumb" };

const snapshot = () =>
  Object.fromEntries(
    [...Object.keys(spec.environment), "AGENT_NAME", "COLORTERM", "TERM_PROGRAM", "TEAMCITY_VERSION"].map((key) => [
      key,
      process.env[key],
    ]),
  );

describe("#10276 supports-color terminal", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("restores present, empty and missing variables even after a rejected lane", async () => {
    for (const [key, value] of Object.entries(host)) vi.stubEnv(key, value);
    vi.stubEnv("CI", "");
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    const env = process.env;
    const before = snapshot();
    await expect(
      withProbeEnvironment(spec, async () => {
        await Promise.resolve();
        expect(snapshot()).toMatchObject({ CI: "true", GITHUB_ACTIONS: "true", TERM: "xterm", AGENT_NAME: "runner" });
        expect(Object.hasOwn(env, "TF_BUILD")).toBe(false);
        expect(Object.hasOwn(env, "FORCE_COLOR")).toBe(false);
        throw new Error("lane failed");
      }),
    ).rejects.toThrow("lane failed");
    expect(snapshot()).toEqual(before);
  });

  it("keeps the original three inputs, with environment setup outside the loop and absent for ms", async () => {
    expect(spec.samples).toEqual(["1", "0", "true"]);
    const other = getNpmCompatPerfSpec("ms");
    vi.stubEnv("TERM", "dumb");
    expect(await withProbeEnvironment(other, () => process.env.TERM)).toBe("dumb");
    for (const lane of ["standalone-static", "standalone-dynamic"]) {
      const driver = buildNpmCompatPerfDriver(spec, "./index.js", lane);
      const [setup, loop] = driver.split("for (let index");
      expect(setup.indexOf("process.env[")).toBeLessThan(setup.indexOf("createSupportsColor({"));
      expect(setup).toContain('process.env["GITHUB_ACTIONS"] = "true"');
      expect(loop).not.toContain("process.env");
      expect(buildNpmCompatPerfDriver(other, "./index.js", lane)).not.toContain("node:process");
    }
  });

  // Install from the popular-package lockfile only when running the integration check.
  it.runIf(process.env.DOGFOOD_SUPPORTS_COLOR === "1")(
    "checks the published package under CI and a local terminal",
    async () => {
      const { entryModulePath } = setupPopular("supports-color");
      const url = pathToFileURL(entryModulePath).href;
      const api = await import(/* @vite-ignore */ url);
      const local = {
        ...spec,
        environment: {
          ...spec.environment,
          CI: null,
          GITHUB_ACTIONS: null,
          COLORTERM: null,
          TERM_PROGRAM: null,
          TEAMCITY_VERSION: null,
          TERM: "xterm-256color",
        },
      };
      for (const [profile, level] of [
        [spec, 3],
        [local, 2],
      ] as const) {
        const before = snapshot();
        const actual = await withProbeEnvironment(profile, () =>
          profile.samples.map((s: string) => profile.nativeOperation(api, s)),
        );
        expect(snapshot()).toEqual(before);
        expect(actual).toEqual([level, 0, 0]);
        for (const lane of ["standalone-static", "standalone-dynamic"]) {
          const driver = buildNpmCompatPerfDriver(profile, url, lane);
          const script =
            driver + `\nconsole.log(JSON.stringify([0,1,2].map(seed=>${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(1, seed))))`;
          const result = execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
            encoding: "utf8",
            env: { ...process.env, ...host },
          });
          expect(JSON.parse(result)).toEqual(lane === "standalone-static" ? [level, level, level] : actual);
        }
      }
    },
    200_000,
  );
});
