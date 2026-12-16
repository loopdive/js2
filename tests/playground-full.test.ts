import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { compile, compileMulti, type CompileResult } from "../src/index.js";
import { instantiateStandalone, type DomCapabilityRoot } from "../website/playground/standalone-embedder.js";

// (#8059) The playground compiles and runs every example on the standalone
// target through its browser capability embedder. This file covers the
// console examples (stdout sink, timers@1), the dom@1 builtins example and the
// benchmarks example. The default calendar example is covered by
// tests/playground-example.test.ts.
const EXAMPLES = new URL("../website/playground/examples/", import.meta.url);
const HELPERS_SOURCE = readFileSync(new URL("benchmarks/helpers.ts", EXAMPLES), "utf8");
const KERNEL_RESULTS: Readonly<Record<string, number>> = {
  bench_fib: 832040,
  bench_loop: 499999500000,
  bench_string: 5000,
  bench_array: 49995000,
};

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly style = { cssText: "" };
  textContent = "";
  innerHTML = "";
  parent: FakeElement | undefined;

  constructor(readonly tagName: string) {}

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  contains(candidate: unknown): boolean {
    for (let node = candidate; node instanceof FakeElement; node = node.parent) if (node === this) return true;
    return false;
  }
}

function fakeRoot(): { readonly body: FakeElement; readonly root: DomCapabilityRoot } {
  const body = new FakeElement("body");
  return {
    body,
    root: { body, contains: (node) => body.contains(node), createElement: (tag) => new FakeElement(tag) },
  };
}

async function compileExample(file: string): Promise<CompileResult> {
  const url = new URL(file, EXAMPLES);
  const result = await compile(readFileSync(url, "utf8"), { fileName: url.pathname, target: "standalone" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result;
}

describe("playground benchmarks example on the standalone target", () => {
  // Compiled exactly as the playground's Benchmark button does: the entry plus
  // its helpers module.
  async function compileBenchmarks(): Promise<CompileResult> {
    const result = await compileMulti(
      {
        "examples/benchmarks.ts": readFileSync(new URL("benchmarks.ts", EXAMPLES), "utf8"),
        "examples/benchmarks/helpers.ts": HELPERS_SOURCE,
      },
      "examples/benchmarks.ts",
      { target: "standalone" },
    );
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    return result;
  }

  it("runs the numeric and string kernels with no imports", async () => {
    const result = await compileBenchmarks();
    expect(result.imports).toEqual([]);
    const { exports } = await instantiateStandalone(result);
    for (const [name, expected] of Object.entries(KERNEL_RESULTS)) {
      expect((exports[name] as () => number)(), name).toBe(expected);
    }
  });

  // The dom@1 capability certifies the DOM calls of one source file, and the
  // card UI lives in helpers.ts; dom-interaction@1 is certified for the
  // Calendar shape only. Until the capability generalizes (#8061), the DOM
  // parts of this example fail closed with a native ReferenceError.
  it("fails closed on the cross-file DOM parts instead of reaching for a host import", async () => {
    const result = await compileBenchmarks();
    const program = await instantiateStandalone(result);
    for (const name of ["main", "bench_dom", "bench_style"]) {
      let thrown: unknown;
      try {
        (program.exports[name] as () => unknown)();
      } catch (error) {
        thrown = error;
      }
      expect(program.describeError(thrown), name).toBe("ReferenceError: document is not defined");
    }
  });
});

async function runForStdout(file: string): Promise<string[]> {
  const result = await compileExample(file);
  const lines: string[] = [];
  const timers = { setTimeout, clearTimeout, setInterval, clearInterval };
  const { exports, flushStdout } = await instantiateStandalone(result, {
    timers,
    onStdout: (line) => lines.push(line),
  });
  await (exports.main as () => unknown)();
  // async.ts settles through five 30ms timers twice; leave ample slack.
  for (let waited = 0; waited < 2000 && !lines.includes("done"); waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    flushStdout();
  }
  flushStdout();
  return lines;
}

describe("playground console examples on the standalone target", () => {
  it("algorithms.ts prints through the in-module stdout sink with no imports", async () => {
    const lines = await runForStdout("js/algorithms.ts");
    expect(lines).toContain("fib(30) iter = 832040");
    expect(lines).toContain("after  = [0,1,2,3,4,5,6,7,8,9]");
  });

  it("classes.ts prints its accessor and dispatch results", async () => {
    const lines = await runForStdout("js/classes.ts");
    expect(lines).toContain("renamed: Rex Jr.");
    expect(lines).toContain("rex instanceof Animal = true");
  });

  it("async.ts resolves its timer-backed promises through timers@1", async () => {
    const lines = await runForStdout("js/async.ts");
    expect(lines[0]).toBe("async/await demo");
    expect(lines.some((line) => line.startsWith("sequential sum = 150"))).toBe(true);
    expect(lines.some((line) => line.startsWith("parallel  sum = 150"))).toBe(true);
    expect(lines.at(-1)).toBe("done");
  });

  it("builtins.ts renders its four cards through dom@1", async () => {
    const result = await compileExample("js/builtins.ts");
    const { body, root } = fakeRoot();
    const { exports } = await instantiateStandalone(result, { dom: root });
    (exports.main as () => void)();
    expect(body.children[0]!.children.map((card) => card.children[0]!.textContent)).toEqual([
      "Math",
      "Strings",
      "Arrays",
      "Bitwise",
    ]);
  });

  it("refuses a program that needs an import no embedder capability owns", async () => {
    const result = await compile(
      `declare function hostOnly(): number;\nexport function main(): number { return hostOnly(); }`,
      {
        fileName: "host-only.ts",
        target: "standalone",
      },
    );
    await expect(instantiateStandalone(result)).rejects.toThrow(/does not provide: env::hostOnly/);
  });
});
