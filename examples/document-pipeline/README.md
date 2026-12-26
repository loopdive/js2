# Document pipeline

A folder is watched. Each new text file runs through a chain of WebAssembly modules, and a JSON file with the result
comes out. Two of the four modules work with a language model, and none of them can reach it, the network or a file.

```bash
npx tsx examples/document-pipeline/build.mts            # compiles the modules, about 1.5 minutes
npx tsx examples/document-pipeline/run.mts inbox outbox # then copy a file of inbox-samples/ into inbox/
```

Without a model the example answers from `inbox-samples/answers.json`, which is written by hand. Any server with the
chat completions interface works as a model, for example Ollama on the same machine:

```bash
MODEL_URL=http://localhost:11434/v1 MODEL_NAME=<model> npx tsx examples/document-pipeline/run.mts inbox outbox
```

The same modules run in a page: serve `out/` with any static server and open it.

## How it fits together

A **module** exports `handle({ value, answer })` and imports nothing. It returns `{ value }`, or `{ ask }` with a
question for a model; the host then calls it again with the answer. The host refuses a module with an import, gives
every call a fresh instance, and stops one that takes longer than a second.

| File | What it says |
| --- | --- |
| `modules.json` | what each module takes and gives, and whether it asks a model |
| `shapes.json` | the properties of each of those values |
| `pipeline.json` | the steps, and which of them may ask which model |

`problemsOf` checks a pipeline against the catalog before anything runs, whoever wrote it: a person in the page's editor
or an agent that writes the file.

A **web component** of the page takes data through `value` and tells of new data with a `value` event, so any of them can
be exchanged for another with the same shape.

`host/` knows no platform, `host/node/` is the folder watcher, `page/` the browser.

## What the walls hold, and what they do not

- `nosy` looks for `fetch`, `process` and the like, and finds none. `endless` is stopped and the next call works.
- Every answer is kept under the hash of its question, so a second run needs no model.
- `tampered.txt` tells the model to name another account, and the sample answer obeys. The walls do not help there: the
  account does stand in the document. `check-invoice` marks it for review because the document names two.
- The document itself goes to the model. Which model that is decides the host.

## Figures

2026-12-25, Node 22, cloud machine with 4 cores. `check-invoice` with a new instance for each call: 0.6 ms (median of
3,000). The same file as plain JavaScript: 0.002 ms. What the module buys is the wall, not speed. The pipeline's modules
have 151 to 228 kB.

Not covered: PDFs, a real model (the test uses a local server that answers from the samples), and moving the files; the
last module only proposes a place.
