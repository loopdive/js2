// Runs one version of the scene. A new version gets a worker of its own, so that an endless loop cannot stop the page.
import * as program from "./scene-program.js";

addEventListener("message", async ({ data: { id, question } }) => {
  const [[kind, details]] = Object.entries(question);
  try {
    const answer = await program[kind](details);
    postMessage({ id, answer }, answer.buffer ? [answer.buffer] : []);
  } catch (thrown) {
    postMessage({ id, answer: { error: String(thrown) } });
  }
});
