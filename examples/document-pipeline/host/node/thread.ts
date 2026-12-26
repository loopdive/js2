// The thread in which modules run in Node, so that the host can stop one that does not come back.
import { readFile } from "node:fs/promises";
import { parentPort } from "node:worker_threads";
import type { Call } from "../modules.ts";
import { answerCalls } from "../program.ts";

const answer = answerCalls(readFile);
parentPort!.on("message", async (call: Call) => parentPort!.postMessage(await answer(call)));
