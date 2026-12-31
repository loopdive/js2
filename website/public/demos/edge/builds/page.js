// examples/edge-workloads/workers/page.js
var ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
var escape = (text) => String(text).replace(/[&<>"']/g, (character) => ESCAPES[character]);
var Markup = class {
  constructor(text) {
    this.text = text;
  }
};
var textOf = (value) =>
  Array.isArray(value) ? value.map(textOf).join("") : value instanceof Markup ? value.text : escape(value ?? "");
var html = (strings, ...values) =>
  new Markup(strings.reduce((text, part, index) => text + textOf(values[index - 1]) + part));
var price = (cents) => `\u20AC${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
var card = ({ slug, name, cents, oldCents, tags }) => html`
  <li class="card">
    <a href="/products/${slug}"><h2>${name}</h2></a>
    <p>
      ${price(cents)}${oldCents > cents
        ? html`
            <s>${price(oldCents)}</s>
          `
        : ""}
    </p>
    <ul>
      ${tags.map(
        (tag) => html`
          <li>${tag}</li>
        `,
      )}
    </ul>
  </li>
`;
var page = ({ title, products }) => html`
  <!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>${title}</title>
    </head>
    <body>
      <h1>${title}</h1>
      <ul>
        ${products.map(card)}
      </ul>
    </body>
  </html>
`;
function handle(request) {
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: page(JSON.parse(request.body)).text,
  };
}

// scripts/edge-demo/http-text.js
var HOST = "https://shop.example";
var answerOf = (handle2) => (text) => {
  const end = text.indexOf("\n\n");
  const [first, ...lines] = (end < 0 ? text.trimEnd() : text.slice(0, end)).split("\n");
  const [method, path] = first.split(" ");
  const headers = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  const answer2 = handle2({ method, url: HOST + path, headers, body: end < 0 ? "" : text.slice(end + 2) });
  const head = Object.entries(answer2.headers).map(
    ([name, value]) => `${name}: ${value}
`,
  );
  return `HTTP/1.1 ${answer2.status}
${head.join("")}
${answer2.body}`;
};

// <stdin>
var answer = answerOf(handle);
export { answer };
