// Lets a function that answers request objects answer the text of an HTTP request.
const HOST = "https://shop.example";

export const answerOf = (handle) => (text) => {
  const end = text.indexOf("\n\n");
  const [first, ...lines] = (end < 0 ? text.trimEnd() : text.slice(0, end)).split("\n");
  const [method, path] = first.split(" ");
  const headers = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  const answer = handle({ method, url: HOST + path, headers, body: end < 0 ? "" : text.slice(end + 2) });
  const head = Object.entries(answer.headers).map(([name, value]) => `${name}: ${value}\n`);
  return `HTTP/1.1 ${answer.status}\n${head.join("")}\n${answer.body}`;
};
