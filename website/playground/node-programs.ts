// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9884) The programs for Node of the page /demos/node/ as examples. Their modules are ready-made: compiling Node's
 * library with a program takes minutes. A visitor can change what a program gets, but not yet the program.
 */
import { askWorker } from "../public/shared/measure.js";
import type { Example } from "./examples.js";

const FOLDER = "programs/node/";
const demoFile = (path: string): string => new URL(`../demos/node/${path}`, document.baseURI).href;

interface NodeProgram {
  readonly id: string;
  readonly args: readonly string[];
  readonly requestFile?: string;
  /** What it gets, by path. */
  readonly files: Readonly<Record<string, string>>;
}

export const isNodeProgram = (entry: string): boolean => entry.startsWith(FOLDER);

export const nodeExample = (id: string, ...files: string[]): Example => ({
  entry: `${FOLDER}${id}.js`,
  files: files.map((path) => `${FOLDER}${id}/${path}`),
});

const idOf = (entry: string): string => entry.slice(FOLDER.length, -".js".length);

async function load(file: string): Promise<Response> {
  const response = await fetch(demoFile(file));
  if (!response.ok) throw new Error(`${file} failed to load: HTTP ${response.status}`);
  return response;
}

const sourceOf = async (entry: string): Promise<string> => (await load(`program/${idOf(entry)}.js`)).text();

async function programOf(entry: string): Promise<NodeProgram> {
  const { programs } = (await (await load("index.json")).json()) as { programs: NodeProgram[] };
  return programs.find(({ id }) => id === idOf(entry))!;
}

/** The text of each file, by path. */
export async function loadNodeProgram(entry: string): Promise<Record<string, string>> {
  const [source, { files }] = await Promise.all([sourceOf(entry), programOf(entry)]);
  const given = Object.entries(files).map(([path, text]) => [`${FOLDER}${idOf(entry)}/${path}`, text]);
  return { [entry]: source, ...Object.fromEntries(given) };
}

/** Runs the module of the program with the files of the editor, and answers what there is to read. */
export async function runNodeProgram(entry: string, sources: Readonly<Record<string, string>>): Promise<string> {
  const { [entry]: source, ...given } = sources;
  if (source !== (await sourceOf(entry)))
    throw new Error(
      "The playground cannot compile a program with Node's library yet: that takes minutes. It has a ready-made module " +
        "of this example, whose other files you can change. To compile your own version: js2wasm program.js --target wasi",
    );
  const start = `${FOLDER}${idOf(entry)}/`;
  const files = Object.fromEntries(Object.entries(given).map(([path, text]) => [path.slice(start.length), text]));
  const { text, written, time } = await askWorker({ program: await programOf(entry), files }, demoFile("worker.js"));
  const wrote = (written as [string, Uint8Array][]).map(([path, { length }]) => `Wrote ${path}, ${length} bytes\n`);
  return `${text}\n${wrote.join("")}Ran the ready-made WasmGC module in ${Math.round(time)} ms`;
}
