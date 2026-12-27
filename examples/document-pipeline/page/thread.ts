// The thread in which modules run in the browser.
import type { Call } from "../host/modules.ts";
import { answerCalls } from "../host/program.ts";

const answer = answerCalls(async (file) => (await fetch(file)).arrayBuffer());
self.onmessage = async ({ data }: MessageEvent<Call>) => self.postMessage(await answer(data));
