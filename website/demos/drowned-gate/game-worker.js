import { Game } from "./game.js";

const game = new Game();
const does = {
  swap: (question) => game.swap(question),
  frame: ({ dt, input }) => game.frame(dt, input),
  states: () => game.states(),
};
addEventListener("message", ({ data: { id, call, question } }) => {
  try {
    const answer = does[call](question);
    const { scene } = answer;
    postMessage(
      { id, answer },
      scene ? [scene.things, scene.sparks, scene.beams, scene.lights, scene.ripples].map(({ buffer }) => buffer) : [],
    );
  } catch (error) {
    postMessage({ id, answer: { error: String(error?.message ?? error) } });
  }
});
