// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9344) A program that joins the name of a built-in method from pieces of text holds the method.
import { describe, it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

describe("#9344 — names of built-in methods joined from texts", () => {
  it.concurrent.each([
    `function set(date, utc, unit, value) { date["set" + (utc ? "UTC" : "") + unit](value); return date; }
     console.log(String(+set(new Date(5), true, "Month", 3)), String(+set(new Date(5), true, "Hours", 7)));`,
    `const names = (prefix) => ({ day: prefix + "Date", year: prefix + "FullYear" });
     const date = new Date(5); date[names("set" + "UTC").year](2001); console.log(String(+date));`,
    "const get = (date, unit) => date[`getUTC${unit}`](); console.log(typeof get(new Date(5), 'Day'));",
    "const pick = (list, end) => list[`find${end}`]((x) => x > 1); console.log(String(pick([1, 2, 3], 'Last')));",
    `const pad = (text, side) => text["pad" + side](3, "-"); console.log(pad("a", "Start") + pad("b", "End"));`,
  ])(
    "%s",
    async (source) => {
      await modulesPrintAsNode({ "entry.mjs": source });
    },
    240_000,
  );
});
