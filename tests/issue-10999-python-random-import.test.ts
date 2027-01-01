// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs obtained from the CPython 3.14.6 WASI guest. */
import { PYTHON_IMPORTS, runPythonInstance } from "../src/runtime/python-run.js";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("CPython random imports on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("initializes the raw generator positionally without calling an overridden seed method", async () => {
    await check(
      String.raw`import _random
try:
    left = _random.Random()
    right = _random.Random(8675309)
finally:
    print("ready")
left.seed(8675309)
print(left.getrandbits(32), right.getrandbits(32))
class Custom(_random.Random):
    def seed(self, value=None):
        raise AssertionError("override")
print(Custom(8675309).getrandbits(32))
for operation in (_random.Random, left.seed):
    try:
        operation(seed=1)
    except TypeError:
        print("positional only")
`,
      `ready
1727637555 1727637555
1727637555
positional only
positional only
`,
    );
  });
  it("imports the original module inside finally and constructs an unseeded generator in try", async () => {
    await check(
      String.raw`try:
    import random
finally:
    print("cleanup")
random.seed(42)
print(random.getrandbits(30))
try:
    from random import Random
    r = Random()
except Exception:
    print("failed")
else:
    r.seed(123)
    print(r.getrandbits(15))
finally:
    print("done")
`,
      `cleanup
686579303
1715
done
`,
    );
  });
  it("propagates an unrelated exception through finally after construction", async () => {
    await check(
      String.raw`import random
def new_state():
    raise LookupError("original")
try:
    try:
        r = random.Random()
        new_state()
    finally:
        print("finally")
except LookupError as exc:
    print(str(exc))
r.seed(0)
print(r.getrandbits(32))
`,
      `finally
original
3626764237
`,
    );
  });
  it("preserves finally return and independent explicitly seeded streams", async () => {
    await check(
      String.raw`def load():
    try:
        import random
    finally:
        return random
random = load()
try:
    first = random.Random(31)
    second = random.Random(31)
finally:
    print("seeded")
print(first.getrandbits(25), second.getrandbits(25))
print(first.getrandbits(25), second.getrandbits(25))
`,
      `seeded
411989 411989
15756429 15756429
`,
    );
  });
  it("draws fresh entropy at execution, once per initialized generator", async () => {
    const binary = compileEvaluatedPython(
      {
        name: "main.py",
        text: `try:
    import random
    import random as again
    explicit = random.Random(37)
    other = random.Random()
finally:
    print("ready")
print(random.getrandbits(30), other.getrandbits(30), explicit.getrandbits(30))
`,
      },
      () => undefined,
      { backend },
    );
    const module = new WebAssembly.Module(binary as BufferSource);
    async function run(word: number) {
      let calls = 0;
      const env = {
        ...PYTHON_IMPORTS.env,
        __random_bits: () => {
          calls++;
          return word;
        },
      };
      const result = await runPythonInstance(new WebAssembly.Instance(module, { env }));
      expect(result.error).toBeUndefined();
      expect(calls).toBe(2 * 624);
      const [ready, values] = result.output.trim().split("\n");
      expect(ready).toBe("ready");
      const items = values!.split(" ");
      expect(items).toHaveLength(3);
      expect(items[0]).toBe(items[1]);
      return items;
    }
    const a = await run(1),
      b = await run(2);
    expect(a[0]).not.toBe(b[0]);
    expect(a[2]).toBe(b[2]);
  });

  it("keeps the residual exception check for calls with invalid bit counts", () => {
    expect(() =>
      compileEvaluatedPython(
        {
          name: "main.py",
          text: `try:
    import random
    random.getrandbits(-1)
except ValueError:
    print("caught")
`,
        },
        () => undefined,
        { backend },
      ),
    ).toThrow("a 'try' around code that can raise an exception only when it runs");
  });
  it("does not treat a previously exposed state as freshly allocated", () => {
    expect(() =>
      compileEvaluatedPython(
        {
          name: "main.py",
          text: `import random
r = random.Random(23)
alias = r._state
alias.pop()
try:
    r.seed(1)
except IndexError:
    print("short")
`,
        },
        () => undefined,
        { backend },
      ),
    ).toThrow("a 'try' around code that can raise an exception only when it runs");
  });
});
