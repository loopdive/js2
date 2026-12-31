// Prints the times of one build of a program of the page /demos/edge/ (#9604). A process of its own keeps it cold.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dirname, "../../website/public/demos/edge");
const { measureBuild } = await import(join(demo, "builds.js"));

const [build, id] = process.argv.slice(2);
const { programs } = JSON.parse(readFileSync(join(demo, "index.json"), "utf8"));
const { inputs } = programs.find((program) => program.id === id);
// A server says on the console that it listens.
console.log = () => {};
const times = await measureBuild(id, build, inputs[0].text, async (file) => readFileSync(join(demo, "builds", file)));
process.stdout.write(JSON.stringify(times));
process.exit();
