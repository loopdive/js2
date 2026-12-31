// #10567: a scene that nobody sees asks its program for no frames and draws none.
import { afterEach, expect, it, vi } from "vitest";

let asked = 0;
vi.mock("../website/demos/python-scene/run-worker.js?worker", () => ({
  default: class {
    #answer: (event: unknown) => void = () => {};
    addEventListener(kind: string, listener: (event: unknown) => void) {
      if (kind === "message") this.#answer = listener;
    }
    postMessage({ id, question }: { id: number; question: Record<string, unknown> }) {
      if (question.frame) asked++;
      queueMicrotask(() => this.#answer({ data: { id, answer: { texts: [] } } }));
    }
    terminate() {}
  },
}));

afterEach(() => vi.unstubAllGlobals());

it("draws the first frame of a new version, and the next ones only while the view can be seen", async () => {
  let draw: (now: number) => void = () => {};
  vi.stubGlobal("requestAnimationFrame", (callback: typeof draw) => (draw = callback));
  // @ts-expect-error a script of the website
  const { ScenePlayer } = await import("../website/demos/python-scene/scene-player.js");
  const player = new ScenePlayer();
  const view = { clientWidth: 1, clientHeight: 1, isInView: false, pointerIn: () => [0, 0, 0, 0], show: vi.fn() };
  const clock: number[] = [];
  let now = performance.now();
  void player.play(
    view,
    () => false,
    (_frame: unknown, time: number) => clock.push(time),
  );
  const frames = async (count: number) => {
    for (let at = 0; at < count; at++) {
      draw((now += 10));
      await new Promise((resolve) => setTimeout(resolve));
    }
  };

  await player.replace({ module: undefined, kept: undefined });
  await frames(5);
  expect([asked, view.show.mock.calls.length]).toEqual([1, 1]);

  view.isInView = true;
  await frames(3);
  expect([asked, view.show.mock.calls.length]).toEqual([4, 4]);
  // The clock of the reports stood still meanwhile.
  expect(clock.at(-1)! - clock[0]!).toBeCloseTo(30);

  view.isInView = false;
  await frames(3);
  expect(asked).toBe(4);
  player.stop();
});
