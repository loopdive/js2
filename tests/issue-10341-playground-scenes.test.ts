// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { frame, keep, start } from "../website/demos/python-scene/scene-program.js";
import { compileProgram } from "../website/playground/compile-program.js";
import { EXAMPLE_GROUPS, exampleName, loadExample, sceneFor } from "../website/playground/examples.js";
import { applyChanges, changesTo, LiveEdits } from "../website/playground/live-build.js";
import { fileToAdd } from "../website/playground/new-file.js";
import { sceneSource } from "../website/playground/scene-source.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

const options = { target: "standalone", deferTopLevelInit: true, libraryLink: "static" } as const;

async function sceneAt(name: string) {
  const example = EXAMPLE_GROUPS.flatMap((group) => group.examples).find(({ entry }) => exampleName(entry) === name)!;
  const { entry } = example;
  const sources = await loadExample(example);
  const scene = sceneFor(entry)!;
  if (name.endsWith(".py")) expect(sources[entry]).toBe(scene.source);
  const input = sceneSource(sources, entry);
  const result = await compileProgram(input.sources, input.entry, options);
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const started = await start({ module: result.binary, kept: input.kept, state: undefined });
  expect(started).not.toHaveProperty("error");
  const texts = new Map<number, string>();
  let last;
  for (let i = 0; i < 60; i++) {
    last = frame({
      time: i / 60,
      step: 1 / 60,
      pointer: [0.5, 0.2, 0.1, 1],
      buffer: last?.buffer ?? new ArrayBuffer(0),
    });
    expect(last).not.toHaveProperty("error");
    for (const [place, text] of last.texts) texts.set(place, text);
  }
  if (!last || !("count" in last) || !("labels" in last)) throw new Error("The scene did not produce a frame.");
  return { ...last, box: started.box, middle: started.middle, texts, sources, entry };
}

describe("3D examples in Preview", () => {
  it.each([
    ["waves", 8100, 1],
    ["planets", 5609, 8],
    ["swarm", 9000, 3],
  ] as const)("%s draws the same scene in Python and JavaScript", async (name, count, labels) => {
    const python = await sceneAt(`python/3d/${name}.py`);
    const js = await sceneAt(`js/3d/${name}.js`);
    for (const scene of [python, js]) {
      expect(scene.count).toBe(count);
      expect(scene.box).toBe(name === "waves");
      expect(scene.middle).toBe(name === "planets");
      expect(scene.texts.size).toBe(labels);
      expect(scene.labels).toHaveLength(labels);
    }
    expect(js.texts).toEqual(python.texts);
    for (const place of [0, 1, 4321, count - 1]) {
      const expected = new Float32Array(python.buffer, place * 32, 7);
      const actual = new Float32Array(js.buffer, place * 32, 7);
      expect(actual[3]).toBeGreaterThan(0);
      expected.forEach((value, field) => expect(actual[field]).toBeCloseTo(value, 5));
    }
    if (name !== "swarm") return;
    const before = keep();
    const edited = { ...js.sources, [js.entry]: js.sources[js.entry]!.replace("9000", "60") };
    const next = sceneSource(edited, js.entry);
    const result = await compileProgram(next.sources, next.entry, options);
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(await start({ module: result.binary, kept: next.kept, state: before })).not.toHaveProperty("error");
    const after = keep();
    for (const field of ["x", "y", "z", "vx", "vy", "vz"]) expect(after[field]).toEqual(before[field].slice(0, 60));
  });

  it("reports an incomplete scene before handing it to the renderer", () => {
    expect(() => sceneSource({ "scene.py": "things = []" }, "scene.py")).toThrow("update");
  });
});

describe("editing a program", () => {
  afterEach(() => vi.useRealTimers());

  it("waits a second after the last edit and invalidates a superseded build immediately", () => {
    vi.useFakeTimers();
    const edits = new LiveEdits();
    const current = edits.begin();
    const compile = vi.fn();
    edits.schedule(compile);
    expect(current()).toBe(false);
    vi.advanceTimersByTime(900);
    edits.schedule(compile);
    vi.advanceTimersByTime(999);
    expect(compile).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(compile).toHaveBeenCalledOnce();
    edits.schedule(compile);
    const manual = edits.begin();
    vi.advanceTimersByTime(1000);
    expect(compile).toHaveBeenCalledOnce();
    expect(manual()).toBe(true);
    edits.schedule(compile);
    edits.cancel();
    vi.advanceTimersByTime(1000);
    expect(compile).toHaveBeenCalledOnce();
  });

  it("keeps new files beside the entry and rejects traversal and overwrites", () => {
    const program = { entry: "input/main.ts", has: (path: string) => path === "input/main.ts" };
    for (const name of ["util.ts", "data.js", "readings.py"])
      expect(fileToAdd(program, name)).toEqual({ path: "input/" + name });
    for (const name of ["", "../index.js", "main.ts", "bad.html", "/other.py"])
      expect(fileToAdd(program, name)).toHaveProperty("error");
  });

  it("sends only the changed dependency, rebuilds its importer and forgets removed files", async () => {
    const entry = "input/main.ts";
    const original = {
      [entry]: 'import { answer } from "./other"; console.log(answer());',
      "input/other.ts": "export function answer() { return 7; }",
    };
    const edited = { ...original, "input/other.ts": "export function answer() { return 42; }" };
    const change = changesTo({ sources: edited, entry, options }, original);
    expect(Object.keys(change.changed)).toEqual(["input/other.ts"]);
    const revised = applyChanges(change, original);
    for (const [sources, expected] of [
      [original, "7"],
      [revised, "42"],
    ] as const) {
      const result = await compileProgram(sources, entry, options);
      expect(result.success, JSON.stringify(result.errors)).toBe(true);
      const lines: string[] = [];
      const instance = await instantiateStandalone(result, { onStdout: (line) => lines.push(line) });
      instance.stop();
      expect(lines).toEqual([expected]);
    }
    const empty = { [entry]: "" };
    expect(applyChanges(changesTo({ sources: empty, entry, options }, revised), revised)).toEqual(empty);
  });
});
