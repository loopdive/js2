// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10203: the website is only published when the playground of the build draws its first example.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CHROME = [
  process.env.CHROME,
  "google-chrome",
  "/opt/pw-browsers/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]
  .map((path) => path && spawnSync("which", [path], { encoding: "utf8" }).stdout?.trim())
  .find(Boolean);

/** What the check says about a site whose playground runs `code`. */
function check(code: string): { readonly status: number | null; readonly output: string } {
  const site = mkdtempSync(join(tmpdir(), "built-playground-"));
  mkdirSync(join(site, "playground"));
  writeFileSync(join(site, "playground", "main.js"), code);
  writeFileSync(
    join(site, "playground", "index.html"),
    `<div id="preview-panel"></div><pre id="errors-panel"></pre><p id="timing"></p><script type="module" src="./main.js"></script>`,
  );
  const script = resolve(import.meta.dirname, "../scripts/check-built-playground.mjs");
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, site], {
    encoding: "utf8",
    env: { ...process.env, CHROME },
  });
  return { status, output: stdout + stderr };
}

const DRAW = `document.querySelector("#preview-panel").append(document.createElement("canvas"));
document.querySelector("#timing").textContent = "12.0ms";`;

describe.skipIf(!CHROME)("the playground of a website build", () => {
  it("waits for the worker and the animation frame that draws the first example", () => {
    const code = `
      const source = new Blob(["setTimeout(() => postMessage('built'), 500)"], { type: "text/javascript" });
      const worker = new Worker(URL.createObjectURL(source));
      worker.onmessage = () => requestAnimationFrame(() => { ${DRAW} });
    `;
    expect(check(code)).toEqual({
      status: 0,
      output: "The playground's first example runs: 12.0ms\n",
    });
  });

  it("reports a compile failure even if the page handled it", () => {
    const { status, output } = check(`document.querySelector("#errors-panel").textContent = "Cannot compile example";`);
    expect(status).toBe(1);
    expect(output).toContain("Cannot compile example");
  });

  it("fails with the browser's error when a module needs what only Node has", () => {
    const { status, output } = check(`Buffer.compare;\n${DRAW}`);
    expect(status).toBe(1);
    expect(output).toContain("ReferenceError: Buffer is not defined");
  });
});
