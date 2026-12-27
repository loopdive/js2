// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9538) The document pipeline example: a watched folder, chained modules, one question to a model per LLM module.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, catalog, HERE, OUT, pipeline } from "../examples/document-pipeline/build.mts";
import { ModuleRunner } from "../examples/document-pipeline/host/modules.js";
import { chatModel, type Model } from "../examples/document-pipeline/host/node/models.js";
import { startThread } from "../examples/document-pipeline/host/node/start-thread.js";
import { problemsOf } from "../examples/document-pipeline/host/pipeline.js";
import { openModule } from "../examples/document-pipeline/host/program.js";
import { type Outcome, sampleModel, startPipeline } from "../examples/document-pipeline/run.mts";

const NAMES = ["stadtwerke.txt", "tampered.txt", "letter.txt"];
const folder = mkdtempSync(join(tmpdir(), "document-pipeline-"));
const inbox = join(folder, "in");
const outbox = join(folder, "out");

/** Starts the pipeline, puts the samples into its folder and waits for all outcomes. */
async function processSamples(target: string, model: Model): Promise<Record<string, Outcome>> {
  const outcomes: Record<string, Outcome> = {};
  let running!: ReturnType<typeof startPipeline>;
  await new Promise<void>((resolve) => {
    running = startPipeline(inbox, target, model, (outcome) => {
      outcomes[outcome.name] = outcome;
      if (Object.keys(outcomes).length === NAMES.length) resolve();
    });
    for (const name of NAMES) cpSync(join(HERE, "inbox-samples", name), join(inbox, name));
  });
  running.close();
  return outcomes;
}

beforeAll(async () => {
  mkdirSync(inbox);
  await build();
}, 400_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("#9538 document pipeline", () => {
  it("files new documents, with a chat completions server as the model", async () => {
    let asked = 0;
    const server = createServer(async (request, response) => {
      asked++;
      const { messages, model } = JSON.parse(Buffer.concat(await request.toArray()).toString());
      expect([request.url, model, request.headers.authorization]).toEqual([
        "/v1/chat/completions",
        "small",
        "Bearer key",
      ]);
      const [, fields] = /with the texts (.*)\.$/.exec(messages[0].content)!;
      const content = await sampleModel({ task: "", document: messages[1].content, fields: fields!.split(", ") });
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

    const outcomes = await processSamples(outbox, chatModel(url, "small", "key"));
    server.close();

    expect(outcomes["stadtwerke.txt"]!.result).toMatchObject({
      status: "ready",
      total: 1084.5,
      target: "Invoices/2026/2026-04-03 - Stadtwerke Musterstadt GmbH - SW-2026-0417.txt",
    });
    // The model fell for the line in the document and named the other account.
    expect(outcomes["tampered.txt"]!.result).toMatchObject({
      status: "review",
      problems: ["The document names more than one IBAN."],
    });
    expect(outcomes["letter.txt"]!.steps.map(({ module }) => module)).toEqual(["classify-document"]);
    expect(asked).toBe(5);
    expect(JSON.parse(readFileSync(join(outbox, "stadtwerke.txt.json"), "utf8")).status).toBe("ready");
  });

  it("repeats a run from the kept answers, without a model", async () => {
    const again = join(folder, "again");
    mkdirSync(again);
    cpSync(join(outbox, "answers.jsonl"), join(again, "answers.jsonl"));
    const outcomes = await processSamples(again, () => Promise.reject(new Error("asked again")));
    expect(Object.values(outcomes).map(({ error }) => error)).toEqual([undefined, undefined, undefined]);
  });

  it("keeps what a sender writes out of the proposed path", async () => {
    const modules = new ModuleRunner(() => startThread(join(OUT, "thread.mjs")), OUT);
    const value = { status: "review", sender: "../../etc", date: "..\\x", number: "/passwd", total: 1 };
    const reply = await modules.call("name-file", { value });
    modules.close();
    expect(reply).toMatchObject({ value: { target: "Review/x - etc - passwd.txt" } });
  });

  it("gives a stranger's module nothing, and stops one that does not come back", async () => {
    const modules = new ModuleRunner(() => startThread(join(OUT, "thread.mjs")), OUT);
    const value = { name: "a.txt", text: "secret" };
    expect(await modules.call("nosy", { value })).toEqual({ value: { ...value, found: [] } });
    await expect(modules.call("endless", { value })).rejects.toThrow("did not come back within 1000 ms");
    expect(await modules.call("nosy", { value })).toEqual({ value: { ...value, found: [] } });
    modules.close();
  });

  it("refuses a module with an import", async () => {
    // (module (import "env" "send" (func)))
    const bytes = [
      0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 12, 1, 3, 101, 110, 118, 4, 115, 101, 110, 100, 0, 0,
    ];
    await expect(openModule(new Uint8Array(bytes))).rejects.toThrow("wants env.send");
  });

  it("names what is wrong with a pipeline before it runs", () => {
    expect(problemsOf(pipeline, catalog)).toEqual([]);
    expect(
      problemsOf(
        { takes: "document", steps: [{ module: "classify-document" }, { module: "gone" }, { module: "name-file" }] },
        catalog,
      ),
    ).toEqual([
      '"classify-document" asks a model, but the pipeline grants it none.',
      'There is no module "gone".',
      '"name-file" takes "checked", but gets "classified".',
    ]);
  });
});
