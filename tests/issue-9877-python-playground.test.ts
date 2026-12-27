// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9877) A Python file starts a program, and the playground's Python examples run. */
import { describe, expect, it } from "vitest";
import { type CompileResult, compileMulti } from "../src/index.js";
import { EXAMPLE_GROUPS, loadExample } from "../website/playground/examples.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

const AREA = `def area(r: float) -> float:
    return r * r

print(area(2.0), __name__)
if __name__ == "__main__":
    print("starts")
`;

/** What Python 3.13 prints for the programs in Python alone; the other has no counterpart. */
const OUTPUT: Readonly<Record<string, string>> = {
  "programs/python/primes.py": `Primes below 50: [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47]
Primes below 10,000
  count ........ 1229
  largest ...... 9973
  mean ......... 4667.53132628153
  root ......... 99.86490875177326`,
  "programs/python/orders.py": `ada        21.00  2 tea, 4 cake
grace      10.25  1 coffee, 1 cake
linus       4.50  1 tea
Largest: Order(customer='ada', item='cake', price=3.0, count=4)`,
  "programs/python/queue.py": `line 3: report has no urgency
line 4: Expecting ',' delimiter: line 1 column 31 (char 30)
0 alarm
1 mail
5 backup`,
  "programs/python/dice.py": `careful: 6.22 points in a turn
bold: 7.74 points in a turn
 2 ########
 3 ###############
 4 ########################
 5 ############################
 6 #############################
 7 ########################################
 8 ##################################
 9 ###########################
10 #######################
11 ############
12 #######
Ada > Grace > Guido > Linus
Lottery: [7, 14, 17, 29, 34, 48]
Pi is about 3.14728`,
  "programs/python/readings/main.ts": `8 readings from 18.9 to 25.3
Spread 6.4, mean 22.19
Standard deviation 1.98
Smoothed: 21.5, 21.8, 21.1, 22.0, 22.3, 23.3, 21.6, 22.3
ValueError: no readings`,
};

describe.each(["standalone", "linear"] as const)("Python in the playground on %s", (target) => {
  const compile = (files: Record<string, string>, entry: string): Promise<CompileResult> =>
    compileMulti(files, entry, { target, ir: true, deferTopLevelInit: true });

  /** What the program printed, and the error that ended it. */
  async function run(files: Record<string, string>, entry = "main.py"): Promise<string[]> {
    const result = await compile(files, entry);
    expect(result.errors).toEqual([]);
    const lines: string[] = [];
    const onStdout = (line: string): void => void lines.push(line);
    try {
      const { exports } = await instantiateStandalone(result, { onStdout });
      if (result.hasMain) (exports.main as () => void)();
    } catch (error) {
      lines.push(String(error));
    }
    return lines;
  }

  it.each(Object.keys(OUTPUT))("runs %s", async (entry) => {
    const example = EXAMPLE_GROUPS.flatMap(({ examples }) => examples).find((each) => each.entry === entry)!;
    expect((await run(await loadExample(example), entry)).join("\n")).toBe(OUTPUT[entry]);
  });

  it("calls the starting file __main__ and an imported one by its name", async () => {
    expect(await run({ "main.py": AREA })).toEqual(["4.0 __main__", "starts"]);
    const main = `import { area } from "./parts/shapes.py"; console.log(area(3));`;
    expect(await run({ "main.ts": main, "parts/shapes.py": AREA }, "main.ts")).toEqual(["4.0 shapes", "9"]);
  });

  it("runs a program that ends in an exception", async () => {
    const lines = await run({ "main.py": `${AREA}raise ValueError("bad")\n` });
    expect(lines).toEqual(["4.0 __main__", "starts", "ValueError: bad"]);
  });

  it("starts with a Python file that imports TypeScript", async () => {
    const helpers = "export function shout(text: string): string { return text.toUpperCase(); }";
    const main = `from helpers import shout\nprint(shout("hi"))\n`;
    expect(await run({ "main.py": main, "helpers.ts": helpers })).toEqual(["HI"]);
  });

  it("leaves main() to Python", async () => {
    expect(await run({ "main.py": `def main() -> None:\n    print("once")\n\nmain()\nvalues = [1]\n` })).toEqual([
      "once",
    ]);
  });

  it("refuses what it does not support at its place", async () => {
    const { success, errors } = await compile({ "main.py": "x = 1\nd = open(x)\n" }, "main.py");
    expect(success).toBe(false);
    expect(errors).toMatchObject([
      { file: "main.py", line: 2, column: 5, message: "'open' is not supported here", severity: "error" },
    ]);
  });
});
