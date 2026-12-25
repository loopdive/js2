// Watches a folder and runs each new document through the pipeline:
// `npx tsx examples/document-pipeline/run.mts <inbox> <outbox>`. How to set a model: README.md.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, HERE, OUT, pipeline, shapes } from "./build.mts";
import { ModuleRunner } from "./host/modules.ts";
import { chatModel, remembered, type Model } from "./host/node/models.ts";
import { startThread } from "./host/node/start-thread.ts";
import { watchFolder } from "./host/node/watch.ts";
import { problemsOf, run } from "./host/pipeline.ts";

/** Answers for the sample documents, written by hand, so that the example runs without a model. */
export const sampleModel: Model = async ({ document, fields }) => {
  const samples = join(HERE, "inbox-samples");
  const answers: Record<string, Record<string, string>> = JSON.parse(
    readFileSync(join(samples, "answers.json"), "utf8"),
  );
  const name = Object.keys(answers).find((file) => readFileSync(join(samples, file), "utf8") === document);
  if (!name) throw new Error("no model is set, and this is none of the sample documents");
  return JSON.stringify(Object.fromEntries(fields.map((field) => [field, answers[name]![field]])));
};

export interface Outcome {
  name: string;
  hash: string;
  result?: Record<string, unknown>;
  error?: string;
  steps: { module: string; milliseconds: number }[];
}

/** Processes `inbox` into `outbox`: a JSON file for each document and a line in `log.jsonl` for each run. */
export function startPipeline(inbox: string, outbox: string, model: Model, onOutcome: (outcome: Outcome) => void) {
  const problems = problemsOf(pipeline, catalog);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  mkdirSync(outbox, { recursive: true });
  const log = join(outbox, "log.jsonl");
  const isDone = new Set(
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Outcome)
          .filter(({ error }) => error === undefined)
          .map(({ hash }) => hash)
      : [],
  );
  const modules = new ModuleRunner(() => startThread(join(OUT, "thread.mjs")), OUT);
  const models: Record<string, Model> = { reader: remembered(join(outbox, "answers.jsonl"), model) };

  const watcher = watchFolder(inbox, async (name) => {
    const text = readFileSync(join(inbox, name), "utf8");
    const hash = createHash("sha256").update(text).digest("hex");
    if (isDone.has(hash)) return;
    isDone.add(hash);
    const outcome: Outcome = { name, hash, steps: [] };
    try {
      outcome.result = await run(
        pipeline,
        { name, text },
        {
          catalog,
          shapes,
          call: (module, message) => modules.call(module, message),
          ask: (name, question) => models[name]!(question),
          onStep: ({ step: { module }, milliseconds }) => outcome.steps.push({ module, milliseconds }),
        },
      );
      writeFileSync(join(outbox, `${name}.json`), `${JSON.stringify(outcome.result, null, 2)}\n`);
    } catch (error) {
      outcome.error = (error as Error).message;
      isDone.delete(hash);
    }
    appendFileSync(log, `${JSON.stringify(outcome)}\n`);
    onOutcome(outcome);
  });
  return {
    close() {
      watcher.close();
      modules.close();
    },
  };
}

if (process.argv[1] === join(HERE, "run.mts")) {
  const [inbox, outbox] = process.argv.slice(2);
  if (!inbox || !outbox) throw new Error("usage: run.mts <inbox> <outbox>");
  const { MODEL_URL, MODEL_NAME = "", MODEL_KEY } = process.env;
  const model = MODEL_URL ? chatModel(MODEL_URL, MODEL_NAME, MODEL_KEY) : sampleModel;
  startPipeline(inbox, outbox, model, ({ name, result, error, steps }) => {
    const time = steps.map(({ module, milliseconds }) => `${module} ${milliseconds.toFixed(1)} ms`).join(", ");
    console.log(`${name}: ${error ?? result!.target ?? result!.kind} (${time})`);
  });
  console.log(`watching ${inbox}`);
}
