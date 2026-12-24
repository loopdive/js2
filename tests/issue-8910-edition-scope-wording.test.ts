// #8910 — an edition's score on the site adds up every edition up to it. The
// page has to say so, and has to show what the edition scores on its own.

import { describe, expect, it } from "vitest";
import {
  t262ConformanceCaptionMain,
  t262EditionScopeCopy,
  // @ts-expect-error — plain JS web-component module, no .d.ts
} from "../website/components/t262-charts.js";

describe("#8910 edition scope wording", () => {
  it.each([
    ["ES2026", "All editions up to ES2026"],
    ["ES5", "All editions up to ES5"],
    ["≤ ES3", "All editions up to ES3"],
    ["ES1", "ECMAScript 1"],
    ["", "ECMAScript"],
  ])("captions the score of %j as %j", (edition, caption) => {
    expect(t262ConformanceCaptionMain(edition)).toBe(caption);
  });

  it("names the edition's own result next to the sum", () => {
    expect(t262EditionScopeCopy("ES2026", { pass: 215, total: 4921 })).toBe(
      "This score adds up every edition up to ES2026. ES2026 on its own passes 215 of 4,921 tests (4.4%).",
    );
  });

  it("leaves the edition's own result out when there is none", () => {
    expect(t262EditionScopeCopy("ES2", undefined)).toBe("This score adds up every edition up to ES2.");
  });
});
