import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { compile, compileMulti, type CompileResult } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

// The playground names no compiler path, so these tests take the default of a user.

// (#8059, #9261) Every example of the playground, compiled and run as the playground does it, on both backends. The
// default example, the calendar, is in tests/playground-example.test.ts.
const EXAMPLES = new URL("../website/playground/examples/", import.meta.url);
const read = (file: string): string => readFileSync(new URL(file, EXAMPLES), "utf8");

function newPage(): HTMLElement {
  return new JSDOM("<main></main>").window.document.querySelector("main")!;
}

async function printed(result: CompileResult): Promise<string[]> {
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const lines: string[] = [];
  const { exports } = await instantiateStandalone(result, {
    dateNow: () => Date.now(),
    onStdout: (line) => lines.push(line),
  });
  await (exports.main as () => unknown)();
  return lines;
}

describe.each(["standalone", "linear"] as const)("playground examples on %s", (target) => {
  const options = { target, deferTopLevelInit: true };

  it("algorithms.ts prints its results and needs no imports", async () => {
    const result = await compile(read("js/algorithms.ts"), options);
    expect(result.imports).toEqual([]);
    const lines = await printed(result);
    expect(lines).toContain("fib(30) iter = 832040");
    expect(lines).toContain("after  = [0,1,2,3,4,5,6,7,8,9]");
  });

  it("classes.ts prints its accessor and dispatch results", async () => {
    const lines = await printed(await compile(read("js/classes.ts"), options));
    expect(lines).toContain("renamed: Rex Jr.");
    expect(lines).toContain("rex instanceof Animal = true");
  });

  it("decorators.ts prints what its decorators change", async () => {
    const lines = await printed(await compile(read("js/decorators.ts"), options));
    expect(lines).toEqual([
      "plain(20) = 6765 in 21891 calls",
      "fast(20)  = 6765 in 21 calls",
      "  computing…",
      "→ square(12) = 144",
      "→ square(12) = 144",
      "volume = 11",
      "watts  = 40",
      "registered: Fibonacci, Speaker",
    ]);
  });

  it("builtins.ts renders its four cards", async () => {
    const result = await compile(read("js/builtins.ts"), options);
    const page = newPage();
    const { exports } = await instantiateStandalone(result, { page });
    (exports.main as () => void)();
    const titles = Array.from(page.children[0]!.children, (card) => card.children[0]!.textContent);
    expect(titles).toEqual(["Math", "Strings", "Arrays", "Bitwise"]);
  });

  it("benchmarks.ts renders its cards and runs every benchmark", async () => {
    const result = await compileMulti(
      {
        "examples/benchmarks.ts": read("benchmarks.ts"),
        "examples/benchmarks/helpers.ts": read("benchmarks/helpers.ts"),
      },
      "examples/benchmarks.ts",
      options,
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const page = newPage();
    const { exports } = await instantiateStandalone(result, { page, dateNow: () => Date.now() });
    (exports.main as () => void)();
    const card = [...page.querySelectorAll("div")].find(({ children }) => children[2]?.textContent === "tap to run")!;
    card.click();
    expect(card.children[2]!.textContent).toMatch(/^832040 in \d+ms$/);

    const numbers = { bench_fib: 832040, bench_loop: 499999500000, bench_string: 5000, bench_array: 49995000 };
    for (const [name, expected] of Object.entries(numbers)) {
      expect((exports[name] as () => number)(), name).toBe(expected);
    }
    for (const name of ["bench_dom", "bench_style"]) expect(exports[name], name).not.toThrow();
  });

  it("async.ts resolves its promises", async () => {
    const lines = await printed(await compile(read("js/async.ts"), options));
    expect(lines[0]).toBe("async/await demo");
    const took = (sum: string): number =>
      Number(lines.join("\n").match(new RegExp(`${sum} sum = 150 \\(took ~(\\d+)ms`))![1]);
    // Five requests of 30 ms, one after the other and then together. A timer may fire a millisecond early.
    expect(took("sequential")).toBeGreaterThanOrEqual(145);
    expect(took("parallel ")).toBeGreaterThanOrEqual(29);
    expect(lines.at(-1)).toBe("done");
  });
});

it("stops a program's timers", async () => {
  const source = `export function main(): void { setInterval(() => { console.log("tick"); }, 5); }`;
  const lines: string[] = [];
  const program = await instantiateStandalone(await compile(source, { target: "standalone" }), {
    onStdout: (line) => lines.push(line),
  });
  (program.exports.main as () => void)();
  await vi.waitFor(() => expect(lines.length).toBeGreaterThan(1));
  program.stop();
  const ticks = lines.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lines.length).toBe(ticks);
});

it.each(["standalone", "linear"] as const)("shows what top-level code printed and threw on %s", async (target) => {
  const source = `console.log("first"); if (Date.now() > 5) throw new RangeError("too far");`;
  const result = await compile(source, { target, deferTopLevelInit: true });
  const lines: string[] = [];
  const run = instantiateStandalone(result, { dateNow: () => 7, onStdout: (line) => lines.push(line) });
  await expect(run).rejects.toThrow(RangeError);
  expect(lines).toEqual(["first"]);
});

it("refuses a program that needs an import no embedder capability owns", async () => {
  const result = await compile("export function f(): number { return 1; }", { target: "standalone" });
  const imports = [{ module: "env", name: "hostOnly", kind: "func", intent: { type: "date_now" } } as const];
  await expect(instantiateStandalone({ ...result, imports })).rejects.toThrow(/does not provide: env::hostOnly/);
});
