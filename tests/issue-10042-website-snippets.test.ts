// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) The website's editable snippets run, and print what their comments say. */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { linkedProgram, programLink } from "../website/playground/program-link.js";
import { instantiateStandalone, mainAnswer } from "../website/playground/standalone-embedder.js";

// The visitor's compiler; other tests start on the old path.
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterAll(() => void vi.unstubAllEnvs());

interface Shown {
  readonly name: string;
  readonly text: string;
}

function snippetsOf(page: string): Shown[] {
  const { document } = new JSDOM(readFileSync(new URL(`../website/${page}`, import.meta.url), "utf-8")).window;
  return [...document.querySelectorAll("pre[data-snippet]")].map((code) => ({
    name: code.closest(".feat-row")?.querySelector(".feat-name")?.textContent ?? code.getAttribute("data-snippet")!,
    text: code.textContent!.trim(),
  }));
}

/** What the program printed, compiled with the options of the snippets and the playground. */
async function run(source: string | Record<string, string>): Promise<string[]> {
  const options = { target: "standalone", deferTopLevelInit: true } as const;
  const result = await (typeof source === "string"
    ? compile(source, options)
    : compileMulti(source, Object.keys(source)[0]!, options));
  // Errors in the types alone don't stop a program.
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const lines: string[] = [];
  const program = await instantiateStandalone(result, { onStdout: (line) => lines.push(line), dateNow: Date.now });
  const answer = result.hasMain ? await mainAnswer(program) : undefined;
  if (answer !== undefined) lines.push(answer);
  await new Promise((done) => setTimeout(done, 50)); // Promises print later.
  program.stop();
  return lines;
}

/** The lines that the comments behind `console.log` promise. */
const promisedLines = (text: string): string[] =>
  [...text.matchAll(/console\.log\(.*\/\/ (.*)$/gm)].map(([, output]) => output!);

function expectPromised(text: string, lines: readonly string[]): void {
  expect(lines.length).toBeGreaterThan(0);
  const promised = promisedLines(text);
  expect(lines.filter((line) => promised.includes(line))).toEqual(promised);
}

/** The compiler asks the engine that it runs in whether a pattern is valid. Node.js 22 doesn't know this one. */
const DUPLICATE_GROUPS = "(?<v>a)|(?<v>b)";
const isKnownToEngine = ({ name }: Shown): boolean => {
  if (name !== "RegExp duplicate named groups") return true;
  try {
    return !!new RegExp(DUPLICATE_GROUPS);
  } catch {
    return false;
  }
};

const ALONE = [
  // These need sloppy code, and modules are strict.
  "with statement",
  "arguments.callee",
  "Octal literals (0777)",
  "Function.prototype.caller",
  // In a program of several files an error in the types counts, such as a method that the type library doesn't know.
  "Promise.withResolvers",
  "RegExp v flag",
  "RegExp duplicate named groups",
  "Array.fromAsync",
  // It answers from `main`.
  "app.js",
];

/** So many snippets make one program: that is five times as fast as a program for each, and all in one take too much memory. */
const GROUP_SIZE = 10;

describe("#10042: the snippets of the homepage", () => {
  const snippets = snippetsOf("index.html")
    .filter(isKnownToEngine)
    // Its library alone compiles for more than a minute here, and Temporal has tests of its own.
    .filter(({ name }) => name !== "Temporal");
  const together = snippets.filter(({ name }) => !ALONE.includes(name));
  const groups = Array.from({ length: Math.ceil(together.length / GROUP_SIZE) }, (_, at) =>
    together.slice(at * GROUP_SIZE, (at + 1) * GROUP_SIZE),
  );

  it("are nearly all of its examples", () => {
    expect(snippets.length).toBeGreaterThan(80);
  });

  it.each(groups)("print what they promise: $name and those after it", { timeout: 120_000 }, async (...group) => {
    const files = group.map(({ text }, at) => [
      `snippet-${at}.ts`,
      `${text.replaceAll("console.log(", `console.log("${at}:", `)}\nexport {};`,
    ]);
    const main = group.map((_, at) => `import "./snippet-${at}";`).join("\n");
    const lines = await run({ "main.ts": main, ...Object.fromEntries(files) });
    group.forEach(({ text }, at) => {
      const prefix = `${at}: `;
      const own = lines.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
      expectPromised(text, own);
    });
  });

  it.each(snippets.filter(({ name }) => ALONE.includes(name)))("$name", { timeout: 120_000 }, async ({ text }) =>
    expectPromised(text, await run(text)),
  );
});

it("#10042: the getting-started guide's programs compile, and the complete one prints", async () => {
  const [add, hello, greet] = snippetsOf("getting-started/index.html");
  expect(await run(add!.text)).toEqual([]);
  expect(await run(hello!.text)).toEqual(["Hello, Ada", "Hello, Grace"]);
  expect(await run(greet!.text)).toEqual([]);
});

describe("#10042: a link with a program", () => {
  const opened = (link: string) => linkedProgram(new URL(link).hash);
  const playground = "https://js2.test/playground/";

  it("keeps the files as they are", () => {
    const program = { "a.ts": 'import { s } from "./b.py";\n\tconsole.log(s);\n', "b.py": 's = "# & + % ü 😀"\n' };
    expect(Object.entries(opened(programLink(playground, program))!)).toEqual(Object.entries(program));
  });

  it("takes only a plain file name", () => {
    expect(opened(`${playground}#code=1&file=../../<b>.js`)).toEqual({ "program.ts": "1" });
  });

  it("is no other link", () => {
    expect(opened(`${playground}#section`)).toBeUndefined();
    expect(opened(playground)).toBeUndefined();
  });
});
