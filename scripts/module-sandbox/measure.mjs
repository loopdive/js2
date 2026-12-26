// Prints the times of one build of the page /demos/module-sandbox/ (#9505). A process of its own keeps it cold.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dirname, "../../website/public/demos/module-sandbox");
const { measureBuild } = await import(join(demo, "builds.js"));
const index = JSON.parse(readFileSync(join(demo, "index.json"), "utf8"));
const read = async (file) => readFileSync(join(demo, "builds", file));
console.log(JSON.stringify(await measureBuild(process.argv[2], index, read)));
