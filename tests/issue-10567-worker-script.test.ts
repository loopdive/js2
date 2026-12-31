// #10567: Safari loads a worker's script a second time when a chunk imports it, so no chunk may.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Rollup } from "vite";
import { afterAll, expect, it } from "vitest";
import { workerScriptAlone } from "../website/playground/vite-plugin-worker-script-alone.js";

const folder = mkdtempSync(join(tmpdir(), "worker-script-"));
afterAll(() => rmSync(folder, { recursive: true }));

const FILES = {
  "shared.js": "export class Refusal extends Error {}",
  "later.js": 'import { Refusal } from "./shared.js"; export const refuse = () => { throw new Refusal("no"); };',
  "worker.js": `import { Refusal } from "./shared.js";
    self.onmessage = async () => (await import("./later.js")).refuse() instanceof Refusal;`,
  "small.js": 'import { Refusal } from "./shared.js"; self.onmessage = () => new Refusal();',
};
for (const [name, text] of Object.entries(FILES)) writeFileSync(join(folder, name), text);

async function chunksOf(entry: string): Promise<Rollup.OutputChunk[]> {
  const { output } = (await build({
    root: folder,
    configFile: false,
    logLevel: "silent",
    plugins: [workerScriptAlone()],
    build: { write: false, modulePreload: false, rollupOptions: { input: join(folder, entry) } },
  })) as Rollup.RollupOutput;
  return output.filter((each) => each.type === "chunk");
}

it("no chunk imports the script of a worker that loads more later", async () => {
  const chunks = await chunksOf("worker.js");
  const script = chunks.find(({ isEntry }) => isEntry)!;
  expect(chunks.length).toBeGreaterThan(2);
  expect(chunks.filter(({ imports }) => imports.includes(script.fileName))).toEqual([]);
});

it("a worker that loads nothing later stays one script", async () => {
  expect(await chunksOf("small.js")).toHaveLength(1);
});
