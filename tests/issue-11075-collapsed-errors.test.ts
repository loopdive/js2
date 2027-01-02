// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11075) A benchmark that fails says so in a few words; its error message opens on demand.
import { expect, it } from "vitest";
import { speedTable } from "../website/components/benchmark-rows.js";
import { SERIES } from "../website/components/benchmark-speed-data.js";
import { mount } from "./helpers/npm-page.js";

const error = "clang failed:\nStack dump: …";
const failed = { name: "zlib", target: "linear", error };

/** What a closed failure shows, and what it hides. */
function failure(root: ParentNode) {
  const note = root.querySelector<HTMLDetailsElement>("details.failure")!;
  return { open: note.open, says: note.firstChild!.textContent, hides: note.lastChild!.textContent };
}
const closed = { open: false, says: "Does not run yet", hides: error };

it("keeps the message closed in the tables of the benchmark page", () => {
  const lanes = SERIES.octane.rows({ programs: [failed] });
  const table = speedTable({ title: "", programs: [{ name: "zlib", lanes }] }, { columns: ["speed"] });
  expect(failure(table)).toEqual(closed);
});

it("keeps it closed in the charts of the homepage", async () => {
  const files = { "octane.json": { programs: [failed] } };
  expect(failure(await mount("benchmark-speeds", files, { series: "octane", results: "" }))).toEqual(closed);
});

it("keeps it closed in the list of sample calls", async () => {
  const packages = [{ name: "a", version: "1.0.0", matched: 0, total: 1, outcome: "refused", error }];
  const files = { calls: { packages, generatedAt: "2027-01-02", commit: "abc", node: "24" } };
  const root = await mount("npm-sample-calls", files, { src: "calls" });
  expect(failure(root)).toEqual({ ...closed, says: "Does not compile" });
});

it("shows a reason without a message as it is", () => {
  const programs = [{ name: "loop", lanes: [{ build: "", warm: null, problem: "No loop is left to time" }] }];
  const table = speedTable({ title: "", programs }, { columns: ["speed"] });
  expect(table.querySelector(".problem")?.innerHTML).toBe("No loop is left to time");
});
