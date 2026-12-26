// Runs one build in a worker of its own: an attack cannot reach the page, and the page can stop it.
import { measureBuild, startBuild } from "./builds.js";

const read = async (file) => {
  const response = await fetch(`./builds/${file}`);
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  return response.arrayBuffer();
};

addEventListener("message", async ({ data: { build, index, call } }) => {
  try {
    if (!call) return postMessage({ value: await measureBuild(build, index, read) });
    const run = await startBuild(build, index, read);
    // The page counts the time from here, so that a slow connection is no endless loop.
    postMessage({ started: true });
    postMessage({ value: run(call) });
  } catch (error) {
    postMessage({ error: String(error) });
  }
});
