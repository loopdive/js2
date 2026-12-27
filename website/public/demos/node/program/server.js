// A small JSON API: a list of tasks to read, add to and tick off.
import { createServer } from "node:http";

const tasks = [
  { id: 1, title: "Write the report", done: true },
  { id: 2, title: "Send it", done: false },
];

function sendJson(response, status, value) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(value) + "\n");
}

async function readJson(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

async function addTask(request, response) {
  let title;
  try {
    ({ title } = await readJson(request));
  } catch {
    return sendJson(response, 400, { error: "The body is not JSON" });
  }
  if (typeof title !== "string" || title === "") return sendJson(response, 422, { error: "A task needs a title" });
  const task = { id: tasks.length + 1, title, done: false };
  tasks.push(task);
  sendJson(response, 201, task);
}

function finishTask(id, response) {
  const task = tasks.find((task) => task.id === id);
  if (!task) return sendJson(response, 404, { error: `There is no task ${id}` });
  task.done = true;
  sendJson(response, 200, task);
}

const server = createServer((request, response) => {
  const { method, url } = request;
  const [, id] = /^\/tasks\/(\d+)$/.exec(url) ?? [];
  if (method === "GET" && url === "/tasks") sendJson(response, 200, tasks);
  else if (method === "POST" && url === "/tasks") addTask(request, response);
  else if (method === "PUT" && id) finishTask(Number(id), response);
  else sendJson(response, 404, { error: `Nothing at ${method} ${url}` });
});

const port = Number(process.env.PORT ?? 8080);
server.listen(port, () => console.log(`Listening on port ${port}`));
