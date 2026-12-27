// #10159: at Node's default heap limit of 4 GB `vite build` runs out of memory and the website is not published.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

it("the website build starts Vite with more memory than it needs", () => {
  const { scripts } = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
  const [command, memory, vite] = scripts["build:playground"].split(" ");
  expect(command).toBe("node");
  expect(existsSync(resolve(ROOT, vite))).toBe(true);

  const limit = execFileSync(process.execPath, [
    memory,
    "-p",
    "require('node:v8').getHeapStatistics().heap_size_limit / 2 ** 30",
  ]);
  expect(Number(limit)).toBeGreaterThan(7);
});
