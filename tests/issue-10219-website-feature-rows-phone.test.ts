// #10219: an opened feature row made the homepage wider than a phone's screen.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "../website/index.html"), "utf8");

it("a feature row's middle column can get narrower than its code", () => {
  const columns = /\.feat-row \{[^}]*grid-template-columns: ([^;]+);/.exec(css)?.[1];
  expect(columns).toBe("30px minmax(0, 1fr) 24px");
});

it("code on small screens is never wider than its column", () => {
  const rule = /\.feat-row details pre,\s*\.how-code \{([^}]*)\}/.exec(css)?.[1];
  expect(rule).toContain("max-width: min(40ch, 100%);");
});
