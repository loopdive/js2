// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9877) The playground's example programs. Paths are those below this folder: in `examples/` are the TypeScript files
 * that the compiler's checks also compile, each on its own; in `programs/` all that needs other files or languages.
 */

import { isNodeProgram, loadNodeProgram, nodeExample } from "./node-programs.js";

export interface Example {
  /** The file that starts the program. */
  readonly entry: string;
  /** The files it imports, in its folder or below. A bar above the editor offers them too. */
  readonly files?: readonly string[];
}

export interface ExampleGroup {
  /** The folder below `examples/` or `programs/`, which the sidebar shows. */
  readonly folder: string;
  readonly examples: readonly Example[];
}

export const EXAMPLE_GROUPS: readonly ExampleGroup[] = [
  { folder: "dom", examples: [{ entry: "examples/dom/calendar.ts" }] },
  {
    folder: "js",
    examples: [
      { entry: "examples/js/algorithms.ts" },
      { entry: "examples/js/async.ts" },
      { entry: "examples/js/builtins.ts" },
      { entry: "examples/js/classes.ts" },
      { entry: "examples/js/decorators.ts" },
    ],
  },
  {
    folder: "python",
    examples: [
      { entry: "programs/python/primes.py" },
      { entry: "programs/python/orders.py" },
      { entry: "programs/python/numpy-temperatures.py" },
      {
        entry: "programs/python/torch-webgpu/generate.py",
        files: ["programs/python/torch-webgpu/model.py"],
      },
      { entry: "programs/python/queue.py" },
      { entry: "programs/python/dice.py" },
      { entry: "programs/python/readings/main.ts", files: ["programs/python/readings/readings.py"] },
    ],
  },
  {
    folder: "node",
    examples: [
      nodeExample("server", "requests.txt"),
      nodeExample("report", "README.md", "src/cart.js", "src/format.js"),
      nodeExample("pack", "access.log"),
    ],
  },
];

/** The benchmarks share the file that shows their results. */
export const benchmarkExample = (entry: string): Example => ({ entry, files: ["examples/benchmarks/helpers.ts"] });

/** The name of an example in `?example=`. */
export const exampleName = (path: string): string => path.slice(path.indexOf("/") + 1);

/** What the sidebar calls a file of the group. */
export const nameInGroup = ({ folder }: ExampleGroup, path: string): string =>
  exampleName(path).slice(`${folder}/`.length);

const texts = import.meta.glob<string>(["./examples/**/*.ts", "./programs/**/*.{ts,js,py}"], {
  query: "?raw",
  import: "default",
});

/** The text of each file, by path. */
export async function loadExample({ entry, files = [] }: Example): Promise<Record<string, string>> {
  if (isNodeProgram(entry)) return loadNodeProgram(entry);
  const loaded = [entry, ...files].map(async (path) => [path, await texts[`./${path}`]!()] as const);
  return Object.fromEntries(await Promise.all(loaded));
}
