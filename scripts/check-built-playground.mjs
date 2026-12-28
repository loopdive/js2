#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10203) Open the finished site in the runner's Chrome before publishing it.
//   node scripts/check-built-playground.mjs [dist/pages]
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

// Chrome's virtual clock can run out while the compiler worker is still building the first example.
async function firstDraw(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const result = await page.waitForFunction(
    () => {
      const error = document.querySelector("#errors-panel")?.textContent.trim();
      if (error) return { error };
      if (document.querySelector("#preview-panel > *"))
        return { timing: document.querySelector("#timing")?.textContent };
    },
    null,
    { timeout: 150_000 },
  );
  const { error, timing } = await result.jsonValue();
  if (error) throw new Error(error);
  console.log(`The playground's first example runs: ${timing}`);
}

const server = await preview({
  configFile: false,
  appType: "mpa",
  build: { outDir: resolve(process.argv[2] ?? "dist/pages") },
  preview: { host: "127.0.0.1", port: 0 },
});

let browser;
try {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  const page = await browser.newPage();
  const startupError = new Promise((_, reject) => page.once("pageerror", reject));
  await Promise.race([startupError, firstDraw(page, `${server.resolvedUrls.local[0]}playground/`)]);
} catch (error) {
  console.error(`The playground's first example draws nothing. ${error}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
