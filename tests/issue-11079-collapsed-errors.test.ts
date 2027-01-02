// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11079) A benchmark that failed says so in a few words, which open to the whole message.
import { expect, it } from "vitest";
import { mount } from "./helpers/npm-page.js";

const MESSAGE = "optimizer: NativeBuildError: clang failed:\nfatal error: error in backend";
const programs = [
  { name: "Crypto", target: "linear", error: MESSAGE },
  { name: "Richards", target: "linear", wasmUs: 2, jsUs: 1, coldWasmUs: 2, coldJsUs: 1 },
];

/** What the cells of failed programs show, and what they hold back. */
const failures = (root: ParentNode) =>
  [...root.querySelectorAll(".problem")].map((cell) => ({
    open: cell.querySelector("details")?.open,
    shown: cell.querySelector("summary")?.textContent,
    message: cell.querySelector("pre")?.textContent,
  }));

it.each([
  ["benchmark-speeds", "./benchmarks/results/", { series: "octane" }],
  ["benchmark-table", "./results/", { section: "octane" }],
])("<%s> collapses the message of a failed program", async (component, folder, attributes) => {
  const root = await mount(component, { [`${folder}octane.json`]: { programs, history: [] } }, attributes);
  expect(failures(root)).toEqual([{ open: false, shown: "Does not run yet", message: MESSAGE }]);
});

it("collapses the message of a failed application, not a short reason", async () => {
  const { renderApplications } = await import("../website/components/benchmark-applications.js" as string);
  const names = ["acorn", "hono-routing", "json", "stable-json", "zod", "api-in-memory", "react-ssr"];
  const rows = names.flatMap((name) => [
    { name, target: "node", status: "verified", passed: 1, digest: "a" },
    { name, target: "standalone", status: "failed", phase: "initialization", error: "WebAssembly exception" },
    { name, target: "linear", status: "timeout" },
  ]);
  const inputs = Object.fromEntries(names.map((name) => [name, { count: 1 }]));
  const report = { version: 1, verify: true, rows, inputs, node: "v24", at: "2027-01-02", sourceSha: "0123456789" };
  document.body.replaceChildren(...renderApplications(report));
  const failed = { open: false, shown: "Failed", message: "initialization: WebAssembly exception" };
  expect(failures(document).slice(0, 2)).toEqual([failed, {}]);
  expect(document.querySelectorAll(".problem")[1]!.textContent).toBe("Timed out, 15 min limit");
});
