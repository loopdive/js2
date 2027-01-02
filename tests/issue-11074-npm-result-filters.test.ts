// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11074) The npm page lists only the packages with a chosen result.
import { beforeEach, expect, it } from "vitest";
import { npmPage } from "./helpers/npm-page.js";

const own = (passed: number) => ({ kind: "upstream-suite", passed, total: 2 });
const samples = (passed: number) => ({ kind: "api-workload", passed, total: 2 });
const packages = [
  { name: "own-good", tests: own(2) },
  { name: "own-bad", tests: own(1) },
  { name: "same", tests: samples(2) },
  { name: "differs", tests: samples(1), compile: { success: false } },
  { name: "blocked", tests: { ...samples(0), status: "blocked" } },
  { name: "types", shape: "declarations" },
];

beforeEach(() => history.replaceState(null, "", "?"));

it.each([
  ["Yes", ["blocked", "own-bad", "own-good", "same"], "?compile=yes"],
  ["No", ["differs"], "?compile=no"],
  ["Own tests pass", ["own-good"], "?tests=own-pass"],
  ["Own tests fail", ["own-bad"], "?tests=own-fail"],
  ["Samples match Node", ["same"], "?tests=node-same"],
  ["Samples differ", ["differs"], "?tests=node-differs"],
  ["No result", ["blocked"], "?tests=none"],
])("lists the packages for %s, and keeps the choice in the address", async (label, names, address) => {
  const page = await npmPage({ packages });
  const totals = page.totals();
  page.press(label);
  expect(page.names()).toEqual(names);
  expect(location.search).toBe(address);
  expect(page.totals()).toEqual(totals);
  expect((await npmPage({ packages })).names()).toEqual(names);
});

it("combines the choices, and says when nothing fits", async () => {
  const page = await npmPage({ packages });
  page.press("No");
  page.press("Samples differ");
  expect(page.names()).toEqual(["differs"]);
  page.press("Own tests pass");
  expect(page.names()).toEqual([]);
  expect(page.root.textContent).toContain("No tested package fits this choice.");
  page.press("All");
  expect(location.search).toBe("?tests=own-pass");
});
