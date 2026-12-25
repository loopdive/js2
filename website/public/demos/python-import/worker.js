// Measures one build in a worker of its own, or cold is not cold.
import { load } from "../../shared/demo.js";
import { measureBuild } from "./builds.js";

const read = async (file) => (await load(`./builds/${file}`)).arrayBuffer();

addEventListener("message", async ({ data: { build, index } }) => {
  try {
    postMessage({ value: await measureBuild(build, index, read) });
  } catch (error) {
    postMessage({ error: String(error) });
  }
});
