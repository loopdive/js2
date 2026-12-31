// #9604 — the website's page /demos/edge/: the committed modules answer what the same programs answer as JavaScript.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { startBuild } from "../website/public/demos/edge/builds.js";

const DEMO = resolve(import.meta.dirname, "../website/public/demos/edge");
const { programs } = JSON.parse(readFileSync(resolve(DEMO, "index.json"), "utf8"));
const read = async (file: string) => readFileSync(resolve(DEMO, "builds", file));
const withoutDate = (answer: string) => answer.replace(/^Date: .*$/m, "Date: -");

describe("#9604 the page with servers and shop rules", () => {
  it.each(programs)("$title: answers as in JavaScript", async ({ id, inputs }) => {
    const [javascript, wasm] = await Promise.all(
      ["javascript", "wasm"].map((build) => startBuild(id, build, read, undefined)),
    );
    for (const { text } of inputs) {
      expect(withoutDate(wasm.answer(text))).toBe(withoutDate(javascript.answer(text)));
    }
  });

  it("the server sends its events one after the other", async () => {
    const parts: string[] = [];
    const server = await startBuild("server", "wasm", read, () => parts.push(server.take()));
    // As in Node, the head goes out with the first event.
    expect(server.answer("GET /events HTTP/1.1\nHost: a\n\n")).toBe("");
    await expect.poll(() => parts.join(""), { timeout: 5000 }).toContain("event 3");
    expect(parts.filter((part) => part.includes("data:")).length).toBe(3);
  });

  it("shows the sources of the examples as they are", () => {
    for (const { source, text } of programs) {
      expect(text).toBe(readFileSync(resolve(import.meta.dirname, "..", source), "utf8"));
    }
  });
});
