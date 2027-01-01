// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createRequire } from "node:module";
import { expect, vi } from "vitest";
import { answerOf } from "./child-compile.js";

/** Function bodies by what they show. */
type Cases = Record<string, string>;

/** A program that answers every case, once `start` ran and all promises are settled. */
const program = (cases: Cases): string => `
let answers = "";
let isDone = false;
const errorOf = async (run) => { try { await run(); return "no error"; } catch (error) { return error.name; } };
async function all() {
  ${Object.entries(cases)
    .map(
      ([name, body]) => `try {
    answers += ${JSON.stringify(name)} + ": " + JSON.stringify(await (async () => { ${body} })()) + "\\n";
  } catch (error) { answers += ${JSON.stringify(name)} + " throws " + error.name + "\\n"; }`,
    )
    .join("\n  ")}
  isDone = true;
}
export function start() { all(); return 0; }
export function answer() { return isDone ? answers : ""; }
`;

async function inNode(source: string): Promise<string> {
  const { start, answer } = new Function("require", `${source.replace(/^export /gm, "")}; return { start, answer };`)(
    createRequire(import.meta.url),
  );
  start();
  return vi.waitUntil(answer as () => string, { timeout: 20_000, interval: 5 });
}

/** Runs `cases` in Node and compiled on the IR path, behind `setUp` for Node: both must answer the same. */
export async function answersAsNode(cases: Cases, setUp?: string): Promise<void> {
  const source = `${setUp ?? ""}${program(cases)}`;
  const expected = await inNode(source);
  expect(expected).not.toContain(" throws ");
  expect((await answerOf(source, setUp === undefined ? undefined : "node")).split("\n")).toEqual(expected.split("\n"));
}
