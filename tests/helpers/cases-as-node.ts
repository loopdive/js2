// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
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
  const { start, answer } = new Function(`${source.replace(/^export /gm, "")}; return { start, answer };`)();
  start();
  return vi.waitUntil(answer as () => string, { timeout: 20_000, interval: 5 });
}

/** Runs `cases` in Node and compiled on the IR path: both must answer the same. */
export async function answersAsNode(cases: Cases): Promise<void> {
  const source = program(cases);
  const expected = await inNode(source);
  expect(expected).not.toContain(" throws ");
  expect((await answerOf(source)).split("\n")).toEqual(expected.split("\n"));
}
