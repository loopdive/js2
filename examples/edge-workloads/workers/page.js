// Renders a page of a shop on the server: templates, escaping, prices.
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text) => String(text).replace(/[&<>"']/g, (character) => ESCAPES[character]);

/** A tagged template: what is put in is escaped, unless it is markup from here. */
class Markup {
  constructor(text) {
    this.text = text;
  }
}
const textOf = (value) =>
  Array.isArray(value) ? value.map(textOf).join("") : value instanceof Markup ? value.text : escape(value ?? "");
const html = (strings, ...values) =>
  new Markup(strings.reduce((text, part, index) => text + textOf(values[index - 1]) + part));

const price = (cents) => `€${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const card = ({ slug, name, cents, oldCents, tags }) => html`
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

const page = ({ title, products }) => html`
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

/** The body of the request is what a database would have answered. */
export function handle(request) {
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: page(JSON.parse(request.body)).text,
  };
}
