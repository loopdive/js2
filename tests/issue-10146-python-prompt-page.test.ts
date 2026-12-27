// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) The Python tab of the playground: its worker, what is typed, and what is shown. */
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { compilingSession } from "../src/compiler/python-session.js";
import type { Answer, Command } from "../website/playground/python-prompt-worker.js";

class FakeWorker {
  static last: FakeWorker;
  onmessage: ((event: { data: Answer }) => void) | undefined;
  readonly commands: Command[] = [];
  isOver = false;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(command: Command): void {
    this.commands.push(command);
  }
  terminate(): void {
    this.isOver = true;
  }
  answer(data: Answer): void {
    this.onmessage!({ data });
  }
}

vi.mock("../website/playground/python-prompt.css", () => ({}));
vi.mock("../website/playground/python-prompt-worker.js?worker", () => ({ default: FakeWorker }));

const { window } = new JSDOM();
const files = { "programs/python/main.py": "", "programs/python/shapes.py": "def area(r): return r * r\n" };
const entry = "programs/python/main.py";

afterAll(() => void vi.unstubAllGlobals());

describe("the worker of the Python tab", () => {
  const answers: Answer[] = [];
  /** How often a command that runs may ask before the page takes its permit back. */
  let asksLeft = Infinity;
  let send: (event: { data: Command }) => void;

  const enter = (text: string): string => {
    answers.length = 0;
    send({ data: { text, files, entry, permit: "blob:permit" } });
    expect(answers.at(-1)!.outcome).toBeDefined();
    return answers.map(({ text = "", outcome }) => text + (outcome?.error ? `!${outcome.error}` : "")).join("");
  };

  beforeAll(async () => {
    vi.stubGlobal("self", {
      postMessage: (answer: Answer) => answers.push(answer),
      addEventListener: (_: string, listener: typeof send) => (send = listener),
    });
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        open(): void {}
        send(): void {
          if (asksLeft-- <= 0) throw new Error("the object is gone");
        }
      },
    );
    await import("../website/playground/python-prompt-worker.js");
  });

  beforeEach(() => {
    asksLeft = Infinity;
  });

  it("says when it is there, and keeps what commands leave", () => {
    expect(answers).toEqual([{}]);
    expect(enter("x = 20")).toBe("");
    expect(enter("print(x)\nx + 1")).toBe("20\n21\n");
  });

  it("imports the files beside the start of the program", () => {
    expect(enter("import shapes\nshapes.area(3)")).toBe("9\n");
    expect(enter("import missing")).toContain("!js2: ");
  });

  it("stops a command when its permit is gone, once, and keeps the state", () => {
    asksLeft = 1;
    expect(enter("n = 0\nwhile True: n += 1")).toBe("!KeyboardInterrupt");
    expect(enter("n > 0")).toBe("True\n");
    asksLeft = 0;
    expect(enter("try:\n    while True: pass\nexcept KeyboardInterrupt:\n    print('caught')\n")).toBe("caught\n");
  });

  it("sends what a long command prints before its end, in few messages", () => {
    asksLeft = 2;
    enter("while True: print('x')");
    expect(answers.length).toBeGreaterThan(2);
    expect(answers.length).toBeLessThan(20);
  });
});

it("compiles a function when the stack gets short for the interpreter", () => {
  const compiled: string[] = [];
  let output = "";
  const session = compilingSession({
    safeDepth: 50,
    print: (text) => (output += text),
    find: () => undefined,
    note: (code, reason) => compiled.push(reason ?? code.kind),
  });
  session.enter("def deep(n):\n    return 0 if n == 0 else deep(n - 1) + 1\n");
  session.enter("deep(40)");
  expect(compiled).toEqual([]);
  session.enter("deep(990)");
  expect(compiled).toHaveLength(1);
  expect(output).toBe("40\n990\n");
  expect(session.enter("deep(1100)")).toEqual({ error: "RecursionError: maximum recursion depth exceeded" });
});

describe("the Python tab", () => {
  async function opened() {
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("getSelection", () => window.getSelection());
    const { PythonPrompt } = await import("../website/playground/python-prompt.js");
    const prompt = new PythonPrompt(() => ({ files, entry }));
    prompt.load();
    const { element } = prompt;
    const input = element.querySelector("textarea")!;
    const press = (key: string, shiftKey = false): void => {
      const event = new window.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
      const isTyped = input.dispatchEvent(event);
      if (isTyped && key.length === 1) input.setRangeText(key, input.selectionStart, input.selectionEnd, "end");
    };
    const type = (text: string): void => [...text].forEach((key) => press(key === "\n" ? "Enter" : key));
    const click = (name: string): void =>
      [...element.querySelectorAll("button")].find(({ textContent }) => textContent === name)!.click();
    const shown = (): string => element.querySelector("pre")!.textContent!.split("\n").slice(1).join("\n");
    const status = (): string => element.querySelector("[role=status]")!.textContent!;
    FakeWorker.last.answer({});
    return { prompt, input, press, type, click, shown, status };
  }

  it("goes on with another line until a command is whole, and indents it", async () => {
    const { input, press, type, shown } = await opened();
    type("def f(n):\nif n:\nreturn 1\n");
    expect(input.value).toBe("def f(n):\n    if n:\n        return 1\n        ");
    press("Backspace");
    type("return 2");
    press("Enter");
    expect(FakeWorker.last.commands).toEqual([]);
    press("Enter");
    const [command] = FakeWorker.last.commands;
    expect(command).toMatchObject({ files, entry });
    expect(command!.text.trimEnd()).toBe("def f(n):\n    if n:\n        return 1\n    return 2");
    expect(input.value).toBe("");
    expect(shown()).toBe(">>> def f(n):\n...     if n:\n...         return 1\n...     return 2\n");
  });

  it("runs one command at a time, and stops it", async () => {
    const { input, type, click, shown, status } = await opened();
    const revoked = vi.spyOn(URL, "revokeObjectURL");
    type("1\n");
    type("2\n");
    expect(FakeWorker.last.commands.map(({ text }) => text)).toEqual(["1"]);
    expect([input.value, status()]).toEqual(["2", "Running …"]);
    expect(revoked).not.toHaveBeenCalled();
    click("Stop");
    expect(revoked).toHaveBeenCalledWith(FakeWorker.last.commands[0]!.permit);
    FakeWorker.last.answer({ text: "half" });
    FakeWorker.last.answer({ outcome: { error: "KeyboardInterrupt" } });
    expect(shown()).toBe(">>> 1\nhalf\nKeyboardInterrupt\n");
    type("\n");
    expect(FakeWorker.last.commands).toHaveLength(2);
  });

  it("shows earlier commands again", async () => {
    const { input, press, type } = await opened();
    for (const command of ["a", "b"]) {
      type(`${command}\n`);
      FakeWorker.last.answer({ outcome: {} });
    }
    type("c");
    const seen = ["ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown"].map((key) => {
      input.setSelectionRange(0, 0);
      press(key);
      return input.value;
    });
    expect(seen).toEqual(["b", "a", "a", "b", "c", "c"]);
  });

  it("starts another session after exit() and on demand, and none for a tab that is shown again", async () => {
    const { prompt, type, click, shown } = await opened();
    const first = FakeWorker.last;
    type("exit()\n");
    first.answer({ outcome: { exitCode: 0 } });
    prompt.load();
    expect([first.isOver, FakeWorker.last === first]).toEqual([true, true]);
    type("1\n");
    const second = FakeWorker.last;
    expect(second.commands).toHaveLength(1);
    click("Start over");
    expect([second.isOver, FakeWorker.last === second, shown()]).toEqual([true, false, ""]);
  });
});
