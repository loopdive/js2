// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10203: the website is only published when the playground of the build draws its first example.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CHROME = ["google-chrome", "/opt/pw-browsers/chromium"].find((path) => !spawnSync(path, ["--version"]).error);

/** What the check says about a site whose playground runs `code`. */
function check(code: string): { readonly status: number | null; readonly output: string } {
  const site = mkdtempSync(join(tmpdir(), "built-playground-"));
  mkdirSync(join(site, "playground"));
  writeFileSync(join(site, "playground", "main.js"), code);
  writeFileSync(
    join(site, "playground", "index.html"),
    `<div id="preview-panel"></div><p id="timing"></p><script type="module" src="./main.js"></script>`,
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
  it("passes when its first example draws, also after a while", () => {
    expect(check(`setTimeout(() => { ${DRAW} }, 5000);`)).toEqual({
      status: 0,
      output: "The playground's first example runs: 12.0ms\n",
    });
  });

  it("fails with the browser's error when a module needs what only Node has", () => {
    const { status, output } = check(`Buffer.compare;\n${DRAW}`);
    expect(status).toBe(1);
    expect(output).toContain("ReferenceError: Buffer is not defined");
  });
});
