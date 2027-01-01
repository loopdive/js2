// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8054 — the npm speed history switched from the ordinary compiler to the Prepared path. A trend shows one compiler only.
import { expect, it } from "vitest";
import { npmPage } from "./helpers/npm-page.js";

const lane = { status: "measured", wasmUs: 2, nodeUs: 1, ratio: 0.5 };
const run = (day: number, compilerPath?: string) => ({
  generatedAt: `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`,
  ...(compilerPath ? { compilerPath } : {}),
  packages: { "pkg-0": { linear: { dynamic: day / 10 } } },
});

async function trendOf(runs: object[], pkg: object = {}) {
  const page = await npmPage(
    {
      performanceMethodology: { compilerPath: "prepared-ir" },
      packages: [{ perf: { lanes: { linearDynamic: lane } }, ...pkg }],
    },
    { history: { runs } },
  );
  return page.root.querySelector(".sparkline title")?.textContent;
}

it("leaves out the runs of the earlier compiler", async () => {
  const runs = [run(1), run(2), run(3, "prepared-ir")];
  expect(await trendOf(runs)).toBe("Warm speed 0.30× on Dec 3, 0.50× on Dec 27");
});

it("ends with the last run that measured a package", async () => {
  const runs = [run(3, "prepared-ir"), run(4, "prepared-ir")];
  expect(await trendOf(runs, { refresh: { status: "stale" } })).toBe("Warm speed 0.30× on Dec 3, 0.40× on Dec 4");
});

it("does not compare the speeds of two different calls", async () => {
  const perf = { workloadId: "new-call", lanes: { linearDynamic: lane } };
  expect(await trendOf([run(3, "prepared-ir")], { perf })).toBeUndefined();
});
