// #9919 — the website's page /demos/python-scene/: the scenes and the edits it offers compile, and show what CPython
// calculates.
import { describe, expect, it } from "vitest";

import { compilePython } from "../src/compiler/python-program.js";
import { withReader } from "../website/demos/python-scene/reader.js";
import { frame, keep, start } from "../website/demos/python-scene/scene-program.js";
import { SCENES } from "../website/demos/python-scene/scenes.js";

const POINTER = [0.5, 0.2, 0.1, 1];
/** After 60 frames in CPython 3.13: how many things there are, one of them, and the texts. */
const IN_CPYTHON: Record<string, { count: number; place: number; thing: number[]; texts: string[] }> = {
  swarm: {
    count: 9000,
    place: 4321,
    thing: [-1.8515596242009416, -1.824430781551073, -1.644161611979758, 0.05, 1.44, 0.4, 0],
    texts: ["Swarm 1: 4.8 m/s", "Swarm 2: 5.0 m/s", "Swarm 3: 4.9 m/s"],
  },
  planets: {
    count: 5609,
    place: 4321,
    thing: [4.225854755346812, 0.021185715426578947, 5.3149864631745185, 0.016, 0.75, 0.68, 0.5],
    texts: ["Mercury", "Venus", "Earth", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune"].map((of) => `${of}, year 1`),
  },
  waves: {
    count: 8100,
    place: 4321,
    thing: [-6.16, 0.8989412656248876, 0.42, 0.062, 0.4958131005035621, 0.5250577190490162, 0.6360230876196065],
    texts: ["Highest: 1.0 m"],
  },
};

async function begin(python: string, state?: object) {
  const { source, kept } = withReader(python);
  return start({ module: compilePython(source, { backend: "wasmgc" }), kept, state });
}

/** The last of `count` frames, with the newest text of each label. */
function play(count: number) {
  const texts = new Map<number, string>();
  let last;
  for (let index = 0; index < count; index++) {
    last = frame({ time: index / 60, step: 1 / 60, pointer: POINTER, buffer: last?.buffer ?? new ArrayBuffer(0) });
    expect(last.error).toBeUndefined();
    for (const [place, text] of last.texts) texts.set(place, text);
  }
  return { ...last, texts: [...texts.values()] };
}

const swarm = SCENES[0].source;

describe("#9919 the scenes in Python", () => {
  it.each(SCENES)("$title: is where CPython has it", async ({ id, source }) => {
    const expected = IN_CPYTHON[id];
    await begin(source);
    const { count, buffer, texts } = play(60);
    expect(count).toBe(expected.count);
    expect(texts).toEqual(expected.texts);
    const thing = new Float32Array(buffer, expected.place * 32, 7);
    expected.thing.forEach((value, field) => expect(thing[field]).toBeCloseTo(value, 5));
  });

  it.each(SCENES.flatMap(({ title: scene, source, edits }) => edits.map((edit) => ({ ...edit, scene, source }))))(
    "$scene, $title: runs",
    async ({ source, from, to }) => {
      expect(source.split(from)).toHaveLength(2);
      expect((await begin(source.replace(from, to))).error).toBeUndefined();
      expect(play(2).count).toBeGreaterThan(0);
    },
  );

  it("a new version goes on where the old one was, also with fewer things", async () => {
    await begin(swarm);
    play(3);
    const before = keep();
    expect(Object.keys(before)).toEqual(["x", "y", "z", "vx", "vy", "vz"]);
    await begin(swarm.replace("COUNT = 9000", "COUNT = 60"), before);
    const after = keep();
    for (const field of Object.keys(before)) expect(after[field]).toEqual(before[field].slice(0, 60));
  });

  it("says which exception stopped it, and still knows where the things are", async () => {
    await begin(
      swarm.replace("    lead(time)\n", "    lead(time)\n    if time > 0.0:\n        things[COUNT].x = 1.0\n"),
    );
    const buffer = play(1).buffer;
    expect(frame({ time: 1, step: 0.01, pointer: POINTER, buffer }).error).toBe("IndexError: list index out of range");
    expect(keep().x).toHaveLength(9000);
  });

  it("asks for the list and the function that the page needs", () => {
    expect(withReader("def update(time: float, step: float) -> None:\n    pass\n").error?.message).toContain(
      "`things`",
    );
    expect(withReader("things: list[int] = []\n").error?.message).toContain("update(time, step)");
  });
});
