// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10024 — a program that may print objects is analysed again beside the console library. What the object flow gave up
// on before, it does not try again.
import { beforeEach, expect, it, vi } from "vitest";
import * as knownTypes from "../src/ir/analysis/object-flow/known-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { type BuildPreference, buildLimits } from "../src/shared/contracts/build-preference.js";
import { laneOptions } from "./helpers/backend-parity.js";

vi.mock("../src/ir/analysis/object-flow/known-types.js", { spy: true });
beforeEach(() => void vi.resetAllMocks());

const POINTS = `export function Point(x) { this.x = x; }
export function show(text) { console.log(JSON.parse(text)); return new Point(text.length).x; }`;
const TWO_FILES = {
  "points.js": POINTS,
  "main.ts": `import { show } from "./points.js"; export function run(): number { return show("[1]"); }`,
};
const ONE_FILE = { "main.js": `${POINTS}\nexport function run() { return show("[1]"); }` };

/** Compiles the program and answers which files each analysis was asked about. */
async function analysed(
  files: Record<string, string>,
  entry: string,
  prefer?: BuildPreference,
): Promise<Record<string, string[]>> {
  const result = await compileMulti(files, entry, {
    ...laneOptions("wasmgc"),
    allowJs: true,
    prefer,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors).toEqual([]);
  expect(WebAssembly.validate(result.binary as BufferSource)).toBe(true);
  const nameOf = (path: string) => path.split("/").at(-1)!;
  return {
    whole: vi.mocked(knownTypes.knownTypesWhile).mock.calls.map(([, { fileName }]) => nameOf(fileName)),
    alone: vi.mocked(knownTypes.knownTypesInTime).mock.calls.map(([{ fileName }]) => nameOf(fileName)),
  };
}

const LIBRARY = "<realm-library:00:console>.js";

it("analyses the program again where there was an answer", async () => {
  expect(await analysed(TWO_FILES, "main.ts")).toEqual({ whole: ["main.ts", "main.ts"], alone: [LIBRARY] });
});

// The search for layouts asks about the whole of a one-file program by itself, without the record.
it.each([
  ["two files", TWO_FILES, "main.ts", ["main.ts"], ["points.js", "main.ts", LIBRARY]],
  ["one file", ONE_FILE, "main.js", ["main.js", "main.js"], ["main.js", LIBRARY]],
])(
  "asks the questions about %s no second time where the analysis gives up",
  async (_name, files, entry, whole, alone) => {
    vi.mocked(knownTypes.knownTypesWhile).mockReturnValue(undefined);
    vi.mocked(knownTypes.knownTypesInTime).mockReturnValue(undefined);
    expect(await analysed(files, entry)).toEqual({ whole, alone });
  },
);

it.each(["two files", "one file"])("(#10686) follows fewer calls in a quick build of %s", async (name) => {
  const [files, entry] = name === "one file" ? [ONE_FILE, "main.js"] : [TWO_FILES, "main.ts"];
  const limits = () => [
    ...vi.mocked(knownTypes.knownTypesWhile).mock.calls.map(([, , , assumptions]) => assumptions?.mostCalls),
    ...vi.mocked(knownTypes.knownTypesInTime).mock.calls.map(([, , assumptions]) => assumptions.mostCalls),
  ];
  await analysed(files, entry, "quick-build");
  expect(new Set(limits())).toEqual(new Set([buildLimits("quick-build").analyzedCalls]));
  vi.clearAllMocks();
  await analysed(files, entry);
  expect(new Set(limits())).toEqual(new Set([buildLimits(undefined).analyzedCalls]));
});
