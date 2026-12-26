// Prints the times of one loop of accessors/reader.js on the page /demos/module-sandbox/ (#9591), as JavaScript or merged.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dirname, "../../website/public/demos/module-sandbox");
const { timesOf } = await import(join(demo, "builds.js"));
const [build, loop] = process.argv.slice(2);
const binary = readFileSync(join(demo, "builds/accessors.wasm"));
const START = {
  javascript: () => import(join(demo, "accessors/reader.js")),
  merged: async () => (await WebAssembly.instantiate(binary)).instance.exports,
};
const start = async () => {
  const functions = await START[build]();
  return (name, rounds) => functions[name](rounds);
};
console.log(JSON.stringify(await timesOf(start, loop)));
