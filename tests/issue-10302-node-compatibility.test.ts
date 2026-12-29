import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

const page = (file: string) =>
  new JSDOM(readFileSync(new URL("../website/" + file, import.meta.url), "utf8")).window.document;
const overview = page("index.html").querySelector("#node-compatibility")!;
const report = page("public/node-compatibility/index.html");

it("opens the compatibility report in the browser and identifies the scope of the run", () => {
  expect(overview.querySelector('a[href="./node-compatibility/"]:not([download])')).toBeTruthy();
  expect(overview.querySelector("[download]")).toBeNull();
  const note = overview.querySelector(".intro p")!.textContent!.trim();
  expect(note).toContain("work in progress");
  expect(report.querySelector("header p")?.textContent?.trim()).toBe(note);
  expect(report.querySelector("time")?.dateTime).toBe(overview.querySelector("time")?.dateTime);
  expect(report.querySelector('a[href="#path"]')?.textContent).toContain("Node.js v24.24.0");
});

function rows(id: string, count: number) {
  const files = Array.from(report.querySelectorAll<HTMLTableRowElement>(`#${id} tbody tr`));
  const links = files.map((row) => row.querySelector("th a")!.getAttribute("href"));
  expect(files).toHaveLength(count);
  expect(new Set(links).size).toBe(count);
  return files;
}

function checkTotals(id: string, passed: number, total: number) {
  const figure = `${passed} / ${total}`;
  expect(report.querySelector(`a[href="#${id}"] strong`)?.textContent).toBe(figure);
  expect(overview.textContent).toContain(figure);
  expect(overview.querySelector(`progress[value="${passed}"][max="${total}"]`)).toBeTruthy();
}

it("counts individual js2 unit tests across 36 suites", () => {
  const counts = rows("port", 36).map((row) => row.cells[1]!.textContent!.trim().split(" / ").map(Number));
  checkTotals(
    "port",
    counts.reduce((sum, pair) => sum + pair[0]!, 0),
    counts.reduce((sum, pair) => sum + pair[1]!, 0),
  );
});

it("lists all 16 files but counts only the 15 applicable to Linux", () => {
  const files = rows("path", 16);
  const skipped = files.filter((row) => row.cells[1]!.textContent === "Skipped");
  expect(skipped).toHaveLength(1);
  expect(skipped[0]!.id).toBe("windows-only");
  expect(skipped[0]!.textContent).toContain("test-path-win32-normalize-device-names.js");
  expect(report.querySelector("#path p")?.textContent).toContain("Linux");
  expect(overview.querySelector('progress[value="15"]')?.getAttribute("aria-label")).toContain("Linux");
  const passed = files.filter((row) => row.cells[1]!.textContent === "Passed");
  expect(passed).toHaveLength(15);
  checkTotals("path", passed.length, files.length - skipped.length);
});
