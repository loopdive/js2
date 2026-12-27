// #9884 — the website's page /demos/node/: the committed modules print what Node printed.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { loadBuild, runProgram } from "../website/public/demos/node/builds.js";

const DEMO = resolve(import.meta.dirname, "../website/public/demos/node");
const { programs } = JSON.parse(readFileSync(resolve(DEMO, "index.json"), "utf8"));
const read = async (file: string) => new Response(readFileSync(resolve(DEMO, "builds", file)));
const programOf = (id: string) => programs.find((program: { id: string }) => program.id === id);
const start = async (id: string, files: Record<string, string> = programOf(id).files) =>
  runProgram(await loadBuild(programOf(id), read), programOf(id), files);
const withoutDates = (text: string) => text.replaceAll(/^Date: .*$/gm, "Date: -");

describe("#9884 the page with programs for Node", () => {
  it.each(["server", "report"])("%s: prints what it prints in Node", async (id) => {
    expect(withoutDates((await start(id)).text)).toBe(withoutDates(programOf(id).nodeOutput));
  });

  it("pack: writes a file that Node unpacks, with the checksum that Node calculates", async () => {
    const { text, written } = await start("pack");
    const [[path, bytes]] = written as [[string, Uint8Array]];
    expect(path).toBe("access.log.gz");
    expect(gunzipSync(bytes).toString()).toBe(programOf("pack").files["access.log"]);
    // Node has a zlib of its own, so that the packed files differ.
    expect(text.split("\n")[0]).toBe(programOf("pack").nodeOutput.split("\n")[0]);
    expect(text).toContain("unpacks to the same");
  });

  it("takes what a visitor changes", async () => {
    const { text } = await start("report", { "src/deep/a.txt": "one\ntwo // TODO: é\n" });
    expect(text).toContain("src/deep/a.txt:2  é");
    expect((await start("server", { requests: "DELETE /tasks/1" })).text).toContain("HTTP/1.1 404 Not Found");
  });
});
