// Where answers come from. A model is a function from a question to JSON text, so another provider is another function.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { Question } from "../pipeline.ts";

export type Model = (question: Question) => Promise<string>;

/** Any server with the chat completions interface, such as Ollama or llama.cpp on this machine. */
export function chatModel(url: string, name: string, key?: string): Model {
  return async ({ task, document, fields }) => {
    const response = await fetch(`${url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model: name,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `${task} Answer with a JSON object with the texts ${fields.join(", ")}.` },
          { role: "user", content: document },
        ],
      }),
    });
    if (!response.ok) throw new Error(`the model answered ${response.status}`);
    const { choices } = (await response.json()) as { choices: { message: { content: string } }[] };
    return choices[0]!.message.content;
  };
}

/** Keeps every answer in `file`, so the same question is asked once and a run can be repeated without a model. */
export function remembered(file: string, model?: Model): Model {
  const answers = new Map<string, string>();
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      const { question, answer } = JSON.parse(line);
      answers.set(question, answer);
    }
  }
  return async (question) => {
    const id = createHash("sha256").update(JSON.stringify(question)).digest("hex");
    const known = answers.get(id);
    if (known !== undefined) return known;
    if (!model) throw new Error("no model is set, and this question has no kept answer");
    const answer = await model(question);
    answers.set(id, answer);
    appendFileSync(file, `${JSON.stringify({ question: id, answer })}\n`);
    return answer;
  };
}
