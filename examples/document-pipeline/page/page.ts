// The page's host: it runs the same modules through the same `run` as the folder watcher does in Node.
import samples from "../inbox-samples/answers.json";
import letter from "../inbox-samples/letter.txt";
import stadtwerke from "../inbox-samples/stadtwerke.txt";
import tampered from "../inbox-samples/tampered.txt";
import catalog from "../modules.json";
import pipeline from "../pipeline.json";
import shapes from "../shapes.json";
import { ModuleRunner, type Thread } from "../host/modules.ts";
import {
  missingFrom,
  type Pipeline,
  problemsOf,
  run,
  type Shapes,
  type StepRun,
  type Value,
} from "../host/pipeline.ts";
import { DocumentSource, type Sample } from "./document-source.ts";
import { PipelineEditor } from "./pipeline-editor.ts";
import { FilingCard, ValueTable } from "./views.ts";

customElements.define("document-source", DocumentSource);
customElements.define("pipeline-editor", PipelineEditor);
customElements.define("filing-card", FilingCard);
customElements.define("value-table", ValueTable);

/** The shape that each view needs; one without an entry takes any value. */
const VIEW_TAKES: Record<string, string> = { "filing-card": "filed" };

/** The whole application as data: what the editor changes, and what an agent would write. */
interface Application {
  pipeline: Pipeline;
  views: string[];
}

const TEXTS: Record<string, string> = { "stadtwerke.txt": stadtwerke, "tampered.txt": tampered, "letter.txt": letter };
const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const source = find<DocumentSource>("document-source");
const editor = find<PipelineEditor>("pipeline-editor");
const file = find<HTMLTextAreaElement>("#application");
const fileProblem = find<HTMLElement>("#application-problem");
const results = find<HTMLElement>("#results");

let application: Application = { pipeline, views: ["filing-card", "value-table"] };
let given: { document: Value; answer: string };

function startThread(): Thread {
  const worker = new Worker("page-thread.js", { type: "module" });
  return {
    ask: (call) =>
      new Promise((resolve) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = ({ message }) => resolve({ error: message });
        worker.postMessage(call);
      }),
    stop: () => worker.terminate(),
  };
}
const modules = new ModuleRunner(startThread, ".");

function showResult(value: Value): void {
  results.replaceChildren(
    ...application.views.map((name) => {
      const needed = VIEW_TAKES[name];
      const missing = needed && missingFrom(value, (shapes as Shapes)[needed]!);
      if (missing || !customElements.get(name))
        return note(missing ? `"${name}" needs a ${missing}.` : `No view "${name}".`);
      return Object.assign(document.createElement(name), { value });
    }),
  );
}

function note(text: string): HTMLElement {
  return Object.assign(document.createElement("p"), { textContent: text, className: "note" });
}

let latest = 0;
async function process(): Promise<void> {
  const turn = ++latest;
  const { pipeline } = application;
  const runs: StepRun[] = [];
  const show = () => (editor.value = { pipeline, catalog, runs });
  show();
  if (problemsOf(pipeline, catalog).length > 0) return results.replaceChildren(note("The pipeline does not fit yet."));
  try {
    const value = await run(pipeline, given.document, {
      catalog,
      shapes,
      call: (module, message) => modules.call(module, message),
      ask: async () => given.answer,
      onStep: (step) => runs.push(step),
    });
    if (turn === latest) showResult(value);
  } catch (error) {
    if (turn === latest) results.replaceChildren(note((error as Error).message));
  }
  if (turn === latest) show();
}

function setApplication(next: Application): void {
  application = next;
  void process();
}

editor.addEventListener("value", (event) => {
  setApplication({ ...application, pipeline: (event as CustomEvent<Pipeline>).detail });
  file.value = JSON.stringify(application, null, 2);
  fileProblem.textContent = "";
});
file.addEventListener("input", () => {
  try {
    const next = JSON.parse(file.value) as Application;
    if (!Array.isArray(next.pipeline?.steps) || !Array.isArray(next.views))
      throw new Error('needs "pipeline" and "views"');
    setApplication(next);
    fileProblem.textContent = "";
  } catch (error) {
    fileProblem.textContent = (error as Error).message;
  }
});
source.addEventListener("value", (event) => {
  given = (event as CustomEvent<typeof given>).detail;
  void process();
});

file.value = JSON.stringify(application, null, 2);
source.value = Object.entries(samples).map(
  ([name, answer]): Sample => ({ document: { name, text: TEXTS[name] }, answer: JSON.stringify(answer, null, 2) }),
);
