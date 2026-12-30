// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const path = "node-compatibility/history.json";
const file = new URL("../website/public/" + path, import.meta.url);
const runs = "https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/";

// Keep each JS² measurement once. Publishing a result for another runtime also
// changes generatedAt, but it does not change this engine's measuredAt.
export function measurement({ node, every, areas, engines }) {
  if (!engines?.js2) return;
  const { version, measuredAt, runUrl, areas: results } = engines.js2;
  if (!runUrl.startsWith(runs) || Object.keys(areas).length !== Object.keys(results).length) return;
  let passed = 0,
    total = 0;
  for (const [area, [, expected]] of Object.entries(areas)) {
    const [count, tried] = results[area] ?? [];
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(tried) ||
      tried !== expected ||
      count > tried
    )
      return;
    passed += count;
    total += tried;
  }
  return { node, every, measuredAt, version, run: runUrl.slice(runs.length), passed, total };
}

function valid(row) {
  return (
    row &&
    /^v\d+\.\d+\.\d+$/.test(row.node) &&
    /^[a-f0-9]{40}$/.test(row.version) &&
    /^\d+$/.test(row.run) &&
    Number.isSafeInteger(row.measuredAt) &&
    row.measuredAt > 0 &&
    Number.isFinite(new Date(row.measuredAt).getTime()) &&
    Number.isSafeInteger(row.every) &&
    row.every > 0 &&
    Number.isSafeInteger(row.passed) &&
    Number.isSafeInteger(row.total) &&
    row.total > 0 &&
    row.passed >= 0 &&
    row.passed <= row.total
  );
}

export function history(rows) {
  const byRun = new Map(rows.filter(valid).map((row) => [row.run, row]));
  return [...byRun.values()].sort((a, b) => a.measuredAt - b.measuredAt);
}

async function read(url, parse) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const rows = parse(await response.json());
    if (!Array.isArray(rows) || !rows.length || !rows.every(valid)) throw new Error("Incomplete Node.js measurement");
    return rows;
  } catch (error) {
    console.warn("Keeping saved Node.js results.", url, error.message);
    return [];
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const [published, newest] = await Promise.all([
    read("https://js2wasm.loopdive.com/" + path, (data) => data),
    read("https://runtimes.js.org/view/node.json", (data) => [measurement(data)]),
  ]);
  const rows = history([...published, ...saved, ...newest]);
  if (!rows.length) throw new Error("No Node.js measurements");
  writeFileSync(file, JSON.stringify(rows, null, 2) + "\n");
}
