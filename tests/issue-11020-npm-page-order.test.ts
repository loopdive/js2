// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11020) The order of the npm page, and its summary on the homepage.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { npmPage } from "./helpers/npm-page.js";

const read = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", file), "utf8"));
const lane = (ratio: number, cold: number) => ({ status: "measured", ratio, coldWasmUs: 1, coldNodeUs: cold });
const own = { kind: "upstream-suite", passed: 2, total: 2 };
const packages = [
  { name: "react", weeklyDownloads: 20, tests: own, perf: { lanes: { linearDynamic: lane(0.5, 4) } } },
  { name: "ansi", weeklyDownloads: 90, tests: own, perf: { lanes: { linearDynamic: lane(3, 2) } } },
  { name: "zod", weeklyDownloads: 30, tests: { ...own, kind: "api-workload" } },
];
const parents = { ansi: "jest" };

beforeEach(() => history.replaceState(null, "", "?"));

it("puts packages that others bring along behind the ones installed for themselves", async () => {
  const page = await npmPage({ packages }, { parents });
  expect(page.names()).toEqual(["zod", "react", "ansi"]);
  expect(page.titles()).toEqual(["Packages (2)", "Installed by other packages (1)"]);
  expect(page.row("ansi")).toContain("1.0.0 · also installed by jest");
});

it("embeds the pinned references of a package in its details (#10678)", async () => {
  const { body } = (await npmPage({ packages }, { parents })).open("react");
  expect(body.querySelector("npm-package-links")?.getAttribute("package-version")).toBe("react@1.0.0");
  expect(body.querySelector("dd .links")?.textContent).toContain("npmindex.js");
});

it("sorts by warm and by cold speed, and keeps the choice in the address", async () => {
  const page = await npmPage({ packages }, { parents });
  page.press("Warm speed");
  expect(page.names()).toEqual(["ansi", "react", "zod"]);
  page.press("Cold speed");
  expect(page.names()).toEqual(["react", "ansi", "zod"]);
  expect(location.search).toBe("?sort=cold");
  expect((await npmPage({ packages }, { parents })).names()).toEqual(["react", "ansi", "zod"]);
  page.press("Popularity");
  expect(location.search).toBe("");
});

it("sorts by the best WebAssembly build, whatever the native program reaches", async () => {
  const both = (linear: number, native: number) => ({
    perf: { lanes: { linearDynamic: lane(linear, 1), nativeDynamic: lane(native, 1) } },
  });
  const page = await npmPage({
    packages: [both(0.5, 60), both(2, 3), { perf: { lanes: { nativeDynamic: lane(9, 1) } } }],
  });
  page.press("Warm speed");
  expect(page.names()).toEqual(["pkg-1", "pkg-0", "pkg-2"]);
});

it("shows every build of a package, or the one of the website's target (#11021)", async () => {
  const error = { status: "compile-error", diagnostic: "" };
  const lanes = { standaloneDynamic: error, linearDynamic: lane(0.5, 1), nativeDynamic: lane(2, 1) };
  for (const view of ["page", "summary"]) {
    const packages = [{ tests: own, perf: { lanes } }];
    const { root } = await npmPage({ packages }, { attributes: { view, limit: "8" } });
    const builds = () => [...root.querySelectorAll("tbody .build")].map((build) => build.textContent);
    expect(builds()).toEqual(["WasmGC", "Linear memory", "Native"]);
    expect(root.querySelector(".problem")?.textContent).toBe("Benchmark did not compile");
    const { chooseTarget } = (globalThis as any).t262ViewState;
    chooseTarget("linear");
    expect(builds()).toEqual(["Linear memory"]);
    chooseTarget("all");
    expect(builds()).toHaveLength(3);
  }
});

it("shows the packages without their parents and their history", async () => {
  expect((await npmPage({ packages })).names()).toEqual(["ansi", "zod", "react"]);
});

it("lists popular packages with their own tests on the homepage", async () => {
  const { root } = await npmPage({ packages }, { parents, attributes: { view: "summary", limit: "8" } });
  expect([...root.querySelectorAll("tbody th")].map((name) => name.textContent)).toEqual(["react"]);
  expect(root.querySelector(".choice, tbody button")).toBeNull();
  const html = readFileSync(join(import.meta.dirname, "../website/index.html"), "utf8");
  expect(html).toContain('<section class="section-pad" id="npm-compatibility">');
});

it("knows React as a package of its own and its helpers as others'", () => {
  const known = read("website/public/npm-package-parents.json");
  for (const name of ["react", "react-dom", "lodash", "typescript"]) expect(known).not.toHaveProperty(name);
  for (const name of ["semver", "ansi-styles", "ms", "tslib"]) expect(known).toHaveProperty(name);
});
