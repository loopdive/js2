// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { wasiFormat } from "../src/shared/contracts/wasi-version.js";

const read = (file: string) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const homepage = read("website/index.html");
const section = homepage.split('id="wasi-compatibility">')[1]?.split("</section>")[0] ?? "";
const [header, ...lines] = read("website/public/wasi-compatibility.csv").trim().split("\n");
const results = lines.map((line) => line.split(","));
const official = results.filter(([suite]) => suite !== "typescript");
const commands = results.filter(([suite]) => suite === "typescript");

it("links the homepage to the measured cases, runner instructions and pinned upstream suite", () => {
  expect(homepage).toContain('href="#wasi-compatibility"');
  expect(section).toContain('href="./wasi-compatibility.csv" download');
  expect(section).toContain("docs/wasi-compatibility.md");
  const revision = read("scripts/wasi-compat.mjs").match(/const revision = "([a-f0-9]{40})"/)?.[1];
  expect(revision).toBeTruthy();
  for (const text of [section, read("docs/wasi-compatibility.md")]) {
    expect(text).toContain("WebAssembly/wasi-testsuite/tree/" + revision);
  }
});

it("keeps all official cases, including rejected imports, separate from the TypeScript checks", () => {
  expect(header).toBe(`suite,case,0.1,0.2,${wasiFormat("0.3")},0.3.1,0.3.2,${wasiFormat("latest")}`);
  expect(new Set(results.map(([suite, name]) => suite + "/" + name)).size).toBe(results.length);
  for (const [suite, count] of Object.entries({ assemblyscript: 12, c: 14, rust: 46, typescript: 3 })) {
    expect(results.filter(([language]) => language === suite)).toHaveLength(count);
  }
  expect(official).toHaveLength(72);
  for (const [, name, ...values] of commands) {
    expect(section).toContain(`<code>${name}</code>`);
    expect(values).toEqual(Array(6).fill("pass"));
  }
});

it("shows the host baseline and both adapters with the same denominator on every patch", () => {
  for (const [, , baseline, p2, ...patches] of official) {
    expect(baseline).toBe("pass");
    expect(["pass", "fail"]).toContain(p2);
    expect(patches).toEqual(Array(4).fill(patches[0]));
    expect(patches[0]).toMatch(/^(pass|unsupported \w+|duplicate fd_write)$/);
  }
  const cards = section.split('<article class="feature-card">').slice(1);
  expect(cards).toHaveLength(3);
  cards.forEach((card, index) => {
    const passed = official.filter((row) => row[index + 2] === "pass").length;
    expect(card).toContain(`WASI 0.${index + 1}`);
    expect(card).toContain(`value="${passed}" max="${official.length}"`);
    expect(card).toContain(`<strong>${passed} / ${official.length}</strong>`);
    if (index === 1) expect(card).toContain(`${official.length - passed} failed at runtime`);
    if (index === 2) expect(card).toContain(`${official.length - passed} could not be linked`);
  });
  const unsupported = official.filter((row) => row[4]?.startsWith("unsupported")).length;
  expect(section).toContain(`${unsupported} programs needed unsupported imports`);
});
