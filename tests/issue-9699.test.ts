// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9699) A program that asks its window for a global that it does not hold, as the browser part of `debug` does, starts.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { run } from "./helpers/web-page.js";

const PROGRAM = `
const stored = (() => { try { return localStorage; } catch { return undefined; } })();
/** @returns {string} */
export function process() { return typeof window !== "undefined" && window.process ? "process" : "none"; }
/** @returns {boolean} */
export function firebug() { return Boolean(window.console.firebug); }
/** @returns {number} */
export function math() { return window.Math.max(1, 2) + (stored ? 10 : 0); }
`;

it.each(["standalone", "linear"] as const)(
  "#9699 asks the window for process and console on %s",
  async (target) => {
    const result = await compile(PROGRAM, { fileName: "main.js", allowJs: true, ir: true, target });
    expect(result.success).toBe(true);
    const { api } = run(result, { localStorage: {} });
    expect(api.process!()).toBe("none");
    expect(api.math!()).toBe(12);
  },
  120_000,
);

it("#9699 asks for localStorage with a try, and so runs without a page", async () => {
  const source = `const stored = () => { try { return localStorage; } catch (error) { return error.name; } };
/** @returns {string} */
export function answer() { return stored(); }`;
  const result = await compile(source, { fileName: "main.js", allowJs: true, ir: true, target: "standalone" });
  expect(result.errors.map(({ message }) => message)).toEqual([expect.stringContaining("asks for 'localStorage'")]);
  expect(run(result).api.answer!()).toBe("ReferenceError");
}, 120_000);
