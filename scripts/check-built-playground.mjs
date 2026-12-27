#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10203) Opens the playground of a finished website build in Chrome, where its first example has to compile and draw.
// Vitest runs the playground's modules in Node, so only this sees that a browser lacks something they ask for.
//
//   node scripts/check-built-playground.mjs [dist/pages]
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { JSDOM } from "jsdom";

const SITE = resolve(process.argv[2] ?? "dist/pages");
const CHROME = process.env.CHROME ?? "google-chrome";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };

const server = createServer(async ({ url }, response) => {
  const { pathname } = new URL(url, "http://localhost");
  const path = join(SITE, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
  const content = await readFile(path).catch(() => undefined);
  response.writeHead(content ? 200 : 404, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
  response.end(content);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

// The page's clock stands still while it works, so a slow machine has as long as it needs, up to the time limit.
const { stdout, stderr } = await promisify(execFile)(
  CHROME,
  [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--enable-logging=stderr",
    "--virtual-time-budget=60000",
    "--dump-dom",
    `http://127.0.0.1:${server.address().port}/playground/`,
  ],
  { maxBuffer: 2 ** 28, timeout: 180_000 },
).finally(() => server.close());

const { document } = new JSDOM(stdout).window;
if (!document.querySelector("#preview-panel")?.childElementCount) {
  const said = stderr.split("\n").filter((line) => line.includes("CONSOLE"));
  console.error(["The playground's first example draws nothing. Its console says:", ...said].join("\n"));
  process.exit(1);
}
console.log(`The playground's first example runs: ${document.querySelector("#timing").textContent}`);
