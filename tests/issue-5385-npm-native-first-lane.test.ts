import { describe, expect, it } from "vitest";
import {
  failedPerfLane,
  npmPerfHistoryPoint,
  npmPerfRows,
  packagePerfRecord,
} from "../scripts/lib/npm-compat-perf.mjs";
import { buildNpmCompatPerfDriver, getNpmCompatPerfSpec } from "./dogfood/npm-compat-perf-specs.mjs";

// (#6979 S7) The JS-host lane was the native regime. (#8054) It ended: CI measures
// only the Prepared path, so records and chart rows carry the standalone lanes, while
// the history backfill still reads the JS-host lane of reports measured before.
describe("native-first npm performance evidence after the JS-host lane ended", () => {
  it("has no JS-host driver", () => {
    for (const name of ["react", "hono", "redux"]) {
      expect(() => buildNpmCompatPerfDriver(getNpmCompatPerfSpec(name), "./package/index.js", "js-host")).toThrow(
        /No npm compatibility performance driver for lane js-host/,
      );
    }
  });

  it("a perf record holds the standalone lanes only", () => {
    const standalone = failedPerfLane("standalone", "compile-error", "refused: unsupported");
    const perf = packagePerfRecord("op", { standalone });
    expect(perf).toEqual({ sampleOp: "op", lanes: { standalone } });
    expect(perf).not.toHaveProperty("ratio");
  });

  it("a carried-forward JS-host measurement makes no chart row, but stays in the history backfill", () => {
    const jsHost = { status: "measured", ratio: 2, wasmUs: 1, nodeUs: 2, placement: "js-host" };
    const packages = [{ name: "pkg", entryFile: "index.js", perf: { sampleOp: "op", lanes: { jsHost } } }];
    expect(npmPerfRows(packages)).toEqual([]);
    expect(npmPerfHistoryPoint(packages, "2026-09-07").packages.pkg).toEqual({
      jsHost: { dynamic: 2 },
      standalone: {},
    });
  });
});
