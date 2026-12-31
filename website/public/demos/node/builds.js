// Runs the programs of this page. scripts/node-demo/build.mts compiles them and lists them in index.json.
import { runCommand } from "../../shared/system.js";

/** `read` gives a file of the folder `builds` as a response. */
export async function loadBuild({ id }, read) {
  const { body } = await read(`${id}.wasm.gz`);
  const bytes = await new Response(body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  return WebAssembly.compile(bytes);
}

/** The requests in `text`, one in each line: method, path and body. */
export const requestsIn = (text) =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [, method, path = "/", body] = /^\s*(\S+)(?:\s+(\S+))?\s*(.*)$/.exec(line);
      const { length } = new TextEncoder().encode(body);
      const head = [
        `${method} ${path} HTTP/1.1`,
        "Host: localhost:8080",
        "Connection: close",
        ...(body ? ["Content-Type: application/json", `Content-Length: ${length}`] : []),
      ];
      return { title: `${method} ${path}`, text: `${head.join("\r\n")}\r\n\r\n${body}` };
    });

/** What the server printed and answered, as one text. */
export const conversation = (printed, requests, answers) =>
  [printed, ...requests.map(({ title }, index) => `> ${title}\n${answers[index].replaceAll("\r\n", "\n")}`)].join("\n");

/** Runs `program` with the texts `files`. Answers what there is to read, and the files that it wrote. */
export function runProgram(module, { args, requestFile }, files) {
  const requests = requestFile ? requestsIn(files[requestFile]) : [];
  const given = requestFile ? {} : files;
  const encode = (text) => new TextEncoder().encode(text);
  const { output, answers, ...result } = runCommand(module, {
    args,
    files: Object.fromEntries(Object.entries(given).map(([path, text]) => [path, encode(text)])),
    requests: requests.map(({ text }) => encode(text)),
  });
  const [printed, ...texts] = [output, ...answers].map((bytes) => new TextDecoder().decode(bytes));
  const written = Object.entries(result.files).filter(([path]) => !(path in given));
  return { text: requestFile ? conversation(printed, requests, texts) : printed, written };
}
