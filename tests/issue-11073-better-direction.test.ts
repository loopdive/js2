// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11073) Every figure of a speed, a time or a size says whether higher or lower is better.
import { expect, it } from "vitest";
import { speedTable } from "../website/components/benchmark-rows.js";
import { figuresTable } from "../website/public/shared/demo.js";

const headings = (table: Element) =>
  [...table.querySelectorAll("thead th")].map((cell) => /(higher|lower) is better/.exec(cell.textContent)?.[1] ?? null);

it("says it in each column of a benchmark table, beside the note of the column", () => {
  const table = speedTable(
    { title: "", programs: [{ name: "a", lanes: [{ build: "WasmGC", warm: 1, cold: 1, bytes: { own: 1 } }] }] },
    { columns: ["speed", "compile", "size", "trend"], notes: { compile: "at run time" } },
  );
  expect(headings(table).filter(Boolean)).toEqual(["higher", "lower", "lower", "higher"]);
  expect(table.textContent).toContain("at run time · lower is better");
});

it("says it for the times and the size of a demo, not for the number of files", () => {
  const builds = [{ id: "js2", title: "js2", name: "js2" }];
  const measured = { times: { js2: { cold: 1, warm: 1 } }, engine: "", processor: "", samples: 1, date: "" };
  const { node } = figuresTable(builds, { builds: {}, measured }, builds[0]);
  expect(headings(node)).toEqual([null, "lower", "lower", "lower", null]);
});
