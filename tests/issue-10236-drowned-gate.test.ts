// #10236 — the website's page /demos/drowned-gate/: a game whose pieces are exchanged while it runs.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it } from "vitest";

import { digestOf } from "../scripts/drowned-gate/digest.mjs";
import { readAnswer } from "../website/demos/drowned-gate/assistant.js";
import { compilePiece } from "../website/demos/drowned-gate/compile.js";
import { Game } from "../website/demos/drowned-gate/game.js";

const DEMO = resolve(import.meta.dirname, "../website/demos/drowned-gate");
const PIECES = ["weather", "ruins", "gate", "lights", "ship", "camera"];
/** Each change that the page offers, and the piece whose place it takes. */
const CHANGES = {
  dinosaur: "dinosaur",
  storm: "weather",
  leviathan: "leviathan",
  hunters: "hunters",
  weightless: "ruins",
  manta: "ship",
  lagoon: "weather",
};
const INPUT = { steer: 0, thrust: 1, boost: 0, fire: 1, look: 0, lift: 0, hands: 1 };

const textOf = (file: string): string => readFileSync(join(DEMO, file), "utf8");
const storedModule = (id: string): WebAssembly.Module =>
  new WebAssembly.Module(readFileSync(join(DEMO, "builds", `${id}.wasm`)));

async function compiled(piece: string): Promise<WebAssembly.Module> {
  const result = await compilePiece(piece);
  if ("errors" in result) throw new Error(JSON.stringify(result.errors));
  return new WebAssembly.Module(result.binary as BufferSource);
}

function play(game: Game, frames: number) {
  let last = game.frame(1 / 60, INPUT);
  for (let i = 1; i < frames; i++) last = game.frame(1 / 60, INPUT);
  return last;
}

describe("#10236 the game that changes while it runs", () => {
  let game: Game;
  beforeEach(async () => {
    // A compile blocks this worker; between two of them Vitest hears from it.
    await setImmediate();
    game = new Game();
    for (const id of PIECES) game.swap({ id, module: storedModule(id), order: PIECES });
  });

  it("starts with modules that belong to the pieces shown (else run scripts/drowned-gate/build.mts)", () => {
    const digests = Object.fromEntries(PIECES.map((id) => [id, digestOf(textOf(`pieces/${id}.ts`))]));
    expect(JSON.parse(textOf("builds/digests.json"))).toEqual(digests);
  });

  it.each(Object.entries(CHANGES))(
    "%s: compiles without an import and goes on in the running game",
    async (file, id) => {
      play(game, 30);
      const before = game.states();
      const module = await compiled(textOf(`changes/${file}.ts`));
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const { kept } = game.swap({ id, module, order: [...new Set([...PIECES, id])] });
      const after = game.states();
      for (const name of kept) expect(after[id][name]).toEqual(before[id][name]);
      for (const other of PIECES) if (other !== id) expect(after[other]).toEqual(before[other]);
      const { failed, scene } = play(game, 120);
      expect(failed).toEqual([]);
      expect(scene.things.every(Number.isFinite)).toBe(true);
    },
  );

  it("names the line of a mistake as the reader sees it", async () => {
    const wrong = textOf("changes/lagoon.ts").replace("state.sun", "state.moon");
    const line = wrong.split("\n").findIndex((text) => text.includes("state.moon")) + 1;
    expect(await compilePiece(wrong)).toMatchObject({ errors: [{ line }] });
  });

  it("reads an assistant's answer, also inside a code block", () => {
    const answer = "SAY A ring burns.\n```\n=== fire\n// Fire\nlet state = {};\n=== remove hunters\n```\n";
    expect(readAnswer(answer)).toEqual({
      say: "A ring burns.",
      pieces: { fire: "// Fire\nlet state = {};", hunters: null },
    });
  });
});
