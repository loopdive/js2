// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10018) CPython's own `random.py`, and programs that work on random values. The expected texts are CPython 3.13's. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

const PROGRAMS = readFileSync(new URL("fixtures/python/random/programs.txt", import.meta.url), "utf8")
  .split("\n====\n")
  .slice(0, -1)
  .map((each) => each.split("\n-->\n") as [string, string]);

describe.each(["standalone", "linear"] as const)("Python's random on %s", (target) => {
  const compile = (text: string) =>
    compileMulti({ "main.py": text }, "main.py", { target, ir: true, deferTopLevelInit: true });

  async function run(text: string): Promise<string> {
    const result = await compile(text);
    expect(result.errors).toEqual([]);
    const lines: string[] = [];
    await instantiateStandalone(result, { onStdout: (line) => lines.push(line) }).catch((error) =>
      lines.push(String(error)),
    );
    return lines.join("\n");
  }

  it.each(PROGRAMS)("prints what CPython prints: %j", async (program, expected) => {
    expect(await run(program)).toBe(expected);
  });

  it("starts anywhere without a seed", async () => {
    const program = "import random\nprint(random.random())";
    expect(await run(program)).not.toBe(await run(program));
  });

  it("ends with an error where an int has too many bits", async () => {
    expect(await run("import random\nprint(1)\nrandom.getrandbits(100)")).toMatch(/^1\nOverflowError: /);
  });

  it.each([
    ["random.seed('text')", "a text as the seed of random numbers is not supported"],
    ["random.seed(1.5)", "a float as the seed of random numbers is not supported"],
    ["random.getstate()", "the state of random numbers as an object is not supported"],
    ["counts = {}\ncounts[random.randint(1, 6)] = 1", "a new key of a dict known only at run time is not supported"],
    [
      "a = [x for x in range(9) if random.random() > 2]\ntry: max(a)\nexcept ValueError: pass",
      "a 'try' around code that can raise an exception only when it runs is not supported",
    ],
    ["random.shuffle([(1, 2), (3, 4)])", "a list that changes at run time needs items of one type: numbers or texts"],
  ])("refuses what it cannot do: %s", async (program, message) => {
    const { success, errors } = await compile(`import random\n${program}`);
    expect(success).toBe(false);
    expect(errors).toMatchObject([{ file: "main.py", message }]);
  });
});
