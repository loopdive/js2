// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8891, #8892) Programs of numbers over typed arrays: the IR of a loop, and what the program answers on both backends.
import { describe, expect, it } from "vitest";
import { annotateIr } from "../../scripts/annotate-ir.mts";
import { expected, runAll } from "./number-vector-programs.js";

/** The body of a function by what it shows. */
type Programs = Readonly<Record<string, string>>;

/** Functions of the module, which a function inside of another is not, and the body that calls them. */
export type ProgramWithFunctions = readonly [functions: string, body: string];

const MODULE = `const BYTES = new Uint8Array(64); const WORDS = new Uint32Array(16); const INTS = new Int32Array(16);
const K = [1116352408, 1899447441, 3049323471, 3921009573];
const ZEROS = [0, -0]; const DEBUG = 0;
let position = 0; let seed = 1; let ratio = 1;
export function fill() {
  for (let i = 0; i < 64; i++) BYTES[i] = i * 37;
  for (let i = 0; i < 16; i++) { WORDS[i] = i * 987654321; INTS[i] = i * 987654321; }
  position = 0; seed = 1; ratio = 1;
  return 0;
}
`;

/** The IR of the last loop in `run`, which is the last function of the program. Another one stores to an array too. */
export function loopOf(body: string, others = ""): string {
  const store = "export function store() { BYTES[3] = 5; return 0; }";
  const ir = annotateIr("main.js", `${MODULE}${store}${others}\nexport function run() { ${body} }`);
  const loop = ir.lastIndexOf("for.loop ");
  // The end of a loop inside it stands further in.
  const margin = ir.slice(ir.lastIndexOf("//|", loop), loop);
  return ir.slice(loop, ir.indexOf(`${margin}} condValue=`, loop));
}

/** Each program has one innermost loop, which is the last one. */
export function describeIntegerLoops(title: string, loops: Programs): void {
  describe(title, () => {
    it.each(Object.entries(loops))("needs no f64 in the loop of %s", (_, body) => {
      expect(loopOf(body)).toMatch(/(loop\.param name=|slot\.read \$)"?[ij]\b/);
      expect(loopOf(body)).not.toContain("f64");
    });
  });
}

/** The program in a module with others, where its functions get names of their own. */
function besideOthers(program: string | ProgramWithFunctions, i: number): string {
  const [functions, body] = typeof program === "string" ? ["", program] : program;
  const text = `${functions}\nexport function p${i}() { fill(); return part${i}(); }\nfunction part${i}() { ${body} }\n`;
  const own = [...functions.matchAll(/\bfunction (\w+)/g)].map(([, name]) => name);
  return own.reduce((renamed, name) => renamed.replace(new RegExp(`\\b${name}\\b`, "g"), `${name}${i}`), text);
}

/** Each program answers what the JS engine does, on both backends. */
export function describeNumberPrograms(
  title: string,
  programs: Readonly<Record<string, string | ProgramWithFunctions>>,
): void {
  const names = Object.keys(programs);
  const functions = Object.values(programs).map(besideOthers);
  const source = MODULE + functions.join("");
  const byName = (answers: readonly number[]) => Object.fromEntries(names.map((name, i) => [name, answers[i]]));
  const entries = names.map((_, i) => `p${i}`);
  it.each(["standalone", "linear"] as const)(`${title} on %s`, async (target) => {
    const { values } = await runAll(source, entries, target);
    expect(byName(values)).toEqual(byName(entries.map((entry) => expected(source, entry))));
  });
}
