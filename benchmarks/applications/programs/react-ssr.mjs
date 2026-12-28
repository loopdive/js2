import { createElement as h } from "react";
import { renderToString } from "react-dom/server";

function List({ id }) {
  const items = [];
  for (let k = 0; k < 3 + (id % 6); k++) {
    items.push(h("li", { key: k, title: 'A & "B"' }, "Item <" + (id + k) + ">"));
  }
  return h("article", null, h("h2", null, "Order #" + id), h("ul", null, items));
}
export function operation(i) {
  return renderToString(h(List, { id: i }));
}
