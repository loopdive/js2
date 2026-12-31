// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5375 — a constant whose getter returns the constant itself (`get root() { return ROOT_INDENT; }`, from
// prettier's `indent.js`), kept in the records of a command stack. Moving it around must not read the getter:
// that once ran without end.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileProject, instantiateWithRuntime } from "./equivalence/standalone-helpers.js";

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

/** prettier's `indent.js`, reduced. After 64 reads the getter throws, so a loop ends the test. */
const INDENT_MODULE = `
/**
@typedef {{
  readonly value: '',
  readonly length: 0,
  readonly queue: readonly [],
  readonly root: RootIndent,
}} RootIndent
*/

let rootReads = 0;

/** @type {RootIndent} */
const ROOT_INDENT = {
  value: "",
  length: 0,
  queue: [],
  get root() {
    if (++rootReads > 64) throw new RangeError("root getter re-entered 64 times");
    return ROOT_INDENT;
  },
};

/** @type {RootIndent} */
const ROOT_NO_GETTER = {
  value: "",
  length: 0,
  queue: [],
};

function rootGetterReads() {
  return rootReads;
}

export { ROOT_INDENT, ROOT_NO_GETTER, rootGetterReads };
`;

/** prettier's `printDocToString`, reduced to texts and arrays, with the constant in the first record. */
const PRINTER_MODULE = `
import { ROOT_INDENT, ROOT_NO_GETTER, rootGetterReads } from "./indent.js";

const MODE_BREAK = Symbol("MODE_BREAK");

function getDocType(doc) {
  if (typeof doc === "string") return "string";
  if (Array.isArray(doc)) return "array";
  return null;
}

function print(doc) {
  const commands = [{ indent: ROOT_INDENT, mode: MODE_BREAK, doc }];
  let output = "";
  while (commands.length > 0) {
    const { indent, mode, doc } = commands.pop();
    switch (getDocType(doc)) {
      case "string":
        output += doc;
        break;
      case "array":
        for (let index = doc.length - 1; index >= 0; index--) {
          commands.push({ indent, mode, doc: doc[index] });
        }
        break;
      default:
        throw new Error("invalid doc");
    }
  }
  return output;
}

function printPlain(doc) {
  const commands = [{ indent: ROOT_NO_GETTER, mode: MODE_BREAK, doc }];
  let output = "";
  while (commands.length > 0) {
    const { indent, mode, doc } = commands.pop();
    switch (getDocType(doc)) {
      case "string":
        output += doc;
        break;
      case "array":
        for (let index = doc.length - 1; index >= 0; index--) {
          commands.push({ indent, mode, doc: doc[index] });
        }
        break;
      default:
        throw new Error("invalid doc");
    }
  }
  return output;
}

function printHoisted(doc) {
  const commands = [{ indent: ROOT_INDENT, mode: MODE_BREAK, doc }];
  let output = "";
  while (commands.length > 0) {
    const { indent, mode, doc } = commands.pop();
    switch (getDocType(doc)) {
      case "string":
        output += doc;
        break;
      case "array":
        for (let index = doc.length - 1; index >= 0; index--) {
          const command = { indent, mode, doc: doc[index] };
          commands.push(command);
        }
        break;
      default:
        throw new Error("invalid doc");
    }
  }
  return output;
}

export function printA() {
  return print(["a"]);
}

export function printAB() {
  return print(["a", "b"]);
}

export function printABHoisted() {
  return printHoisted(["a", "b"]);
}

export function rootReadsForA() {
  print(["a"]);
  return rootGetterReads();
}

export function printABWithoutGetter() {
  return printPlain(["a", "b"]);
}
`;

/** The getter runs once, and its error reaches the `catch`. */
const THROWING_GETTER_MODULE = `
let boomReads = 0;

const boomy = {
  get boom() {
    boomReads++;
    throw new RangeError("boom");
  },
};

export function readBoom() {
  try {
    return "value:" + String(boomy.boom);
  } catch (e) {
    return (e instanceof RangeError ? "range:" : "other:") + boomReads;
  }
}
`;

/** Shows that a wrong answer would be seen. */
const CONTROL_MODULE = `
export function control() {
  return 3 + 4;
}
`;

function entryFor(module: string, names: readonly { name: string; type: "string" | "number" }[]): string {
  const imports = `import { ${names
    .map((n) => n.name)
    .sort()
    .join(", ")} } from "./${module}";`;
  const wrappers = names.map(({ name, type }) => `export function via_${name}(): ${type} { return ${name}(); }`);
  return `${imports}\n${wrappers.join("\n")}\n`;
}

async function instantiate(
  files: Readonly<Record<string, string>>,
  entryModule: string,
  names: readonly { name: string; type: "string" | "number" }[],
): Promise<WebAssembly.Exports> {
  const root = mkdtempSync(join(tmpdir(), "js2-5375-"));
  roots.push(root);
  mkdirSync(root, { recursive: true });
  for (const [name, source] of Object.entries(files)) writeFileSync(join(root, name), source);
  writeFileSync(join(root, "entry.ts"), entryFor(entryModule, names));
  // The dogfood worker's options (`upstream-suite-compile-worker.mjs`), which
  // is the lane the hang was measured in.
  const result = await compileProject(join(root, "entry.ts"), {
    allowJs: true,
    skipSemanticDiagnostics: true,
    platform: "web",
    deferTopLevelInit: true,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const instance = await instantiateWithRuntime(result);
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return instance.exports;
}

const call = (exports: WebAssembly.Exports, name: string): unknown => (exports[`via_${name}`] as () => unknown)();

const PRINTER_PROJECT = { "indent.js": INDENT_MODULE, "printer.js": PRINTER_MODULE };
const PRINTER_NAMES = [
  { name: "printA", type: "string" },
  { name: "printAB", type: "string" },
  { name: "printABHoisted", type: "string" },
  { name: "rootReadsForA", type: "number" },
  { name: "printABWithoutGetter", type: "string" },
] as const;

describe("#5375 a constant whose getter returns the constant", () => {
  it("prints a one-element array doc whose indent is a self-referencing constant", async () => {
    const exports = await instantiate(PRINTER_PROJECT, "printer.js", PRINTER_NAMES);
    expect(call(exports, "printA")).toBe("a");
  });

  it("does not run the `root` getter for that doc", async () => {
    const exports = await instantiate(PRINTER_PROJECT, "printer.js", PRINTER_NAMES);
    expect(call(exports, "rootReadsForA")).toBe(0);
  });

  it("prints a two-element doc through the inline-literal push", async () => {
    const exports = await instantiate(PRINTER_PROJECT, "printer.js", PRINTER_NAMES);
    expect(call(exports, "printAB")).toBe("ab");
  });

  it("prints it through the hoisted-literal push as well", async () => {
    const exports = await instantiate(PRINTER_PROJECT, "printer.js", PRINTER_NAMES);
    expect(call(exports, "printABHoisted")).toBe("ab");
  });

  it("control: a getter-less indent with the same typedef prints", async () => {
    const exports = await instantiate(PRINTER_PROJECT, "printer.js", PRINTER_NAMES);
    expect(call(exports, "printABWithoutGetter")).toBe("ab");
  });

  it("a RangeError thrown by a host-object getter runs the getter once and reaches the catch", async () => {
    const exports = await instantiate({ "boom.js": THROWING_GETTER_MODULE }, "boom.js", [
      { name: "readBoom", type: "string" },
    ]);
    expect(call(exports, "readBoom")).toBe("range:1");
  });

  it("control: the harness reports a wrong answer rather than passing blank", async () => {
    const exports = await instantiate({ "control.js": CONTROL_MODULE }, "control.js", [
      { name: "control", type: "number" },
    ]);
    expect(call(exports, "control")).toBe(7);
  });
});
