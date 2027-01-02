// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11072) Texts of the kind that npm packages get. `n` is 0 to 2 and varies names and numbers, never the size by much.
const repeat = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("\n");

export const markdown = (n) =>
  repeat(
    6,
    (i) => `## Chapter ${i + n}

Some *emphasis*, **strong words**, \`code ${i}\` and a [link](https://example.com/${n}/${i} "Title ${i}").
A second line with <b>HTML</b> & an entity.

1. first
2. second
   - nested ${i}
   - [x] done

| Name | Value |
|------|------:|
| a    | ${i * n}  |
| b    | ~~2~~ |

> A quote
> over two lines

\`\`\`js
const x = ${i} < ${n};
\`\`\`
`,
  );

/** Plain JavaScript that every parser here reads, with an unused variable and a `==` for a linter to find. */
export const javascript = (n) =>
  `// Orders of shop ${n}\n"use strict";\n` +
  repeat(
    5,
    (i) => `
function total${i}(orders, rate) {
  var unused${n} = /[a-z]+\\d{${i + 1}}/g;
  let sum = ${i * n}.5;
  for (const { price, count = 1 } of orders) {
    if (price == null || count < 0) continue;
    sum += price * count * (rate ? 1 + rate / 100 : 1);
  }
  return { sum, text: \`Total: \${sum.toFixed(2)}\`, ok: sum !== 0 };
}
const names${i} = ["a", 'b'].map((name, at) => name + at).filter(Boolean);
`,
  );

export const typescript = (n) =>
  repeat(
    4,
    (i) => `
export interface Shape${i} { readonly kind: "circle" | "square"; size: number; label?: string }
export class Store${i}<T extends Shape${i}> {
  private items: T[] = [];
  constructor(public name: string = "store ${n}") {}
  add(item: T): this { this.items.push(item); return this; }
  sizes(): number[] { return this.items.filter((x) => x.kind === "circle").map((x) => x.size * ${i + n}); }
}
export const update${i} = <T extends Shape${i}>(shape: T, change: Partial<T>): T => ({ ...shape, ...change });
export enum Level${i} { Low = ${i}, High }`,
  );

export const css = (n) =>
  repeat(
    10,
    (i) => `/* rule ${i} */
.card-${n} > .item-${i}:hover, a[href^="https"]::before {
  color: #${i}${n}f;
  margin: 0 auto ${i}px;
  background: url("img/${i}.png") no-repeat, linear-gradient(to right, red ${n}%, blue);
}
@media (min-width: ${i * 100}px) { .item-${i} { display: flex } }`,
  );

export const html = (n) =>
  `<!doctype html><html><head><title>Shop ${n}</title></head><body><main id="main">` +
  repeat(
    12,
    (i) =>
      `<article class="product ${i % 3 ? "sale" : "new"}" data-id="${i + n}"><h2>Product ${i} &amp; more</h2>` +
      `<p>Costs <b>${i * 7 + n}</b> euros.<br></p><a href="/products/${i}?a=1&amp;b=2">Details</a></article>`,
  ) +
  "</main></body></html>";

/** Lines as a build tool prints them, with colors, symbols and wide characters. */
export const coloredLog = (n) =>
  repeat(
    12,
    (i) =>
      `\x1b[90m12:0${i % 10}:3${n}\x1b[39m \x1b[1m\x1b[32m✔\x1b[39m\x1b[22m compiled \x1b[4msrc/component-${i}.ts\x1b[24m ` +
      `in \x1b[38;5;${30 + i}m${i * 17 + n} ms\x1b[39m 🎉 古典 and café`,
  );

/** Files of a project, one path per line. */
export const paths = (n) =>
  repeat(40, (i) => {
    const folder = ["src", "src/util", "test", "dist", "node_modules/left-pad", ".github"][(i + n) % 6];
    return `${folder}/file-${i}${i % 5 ? "" : ".test"}.${["js", "ts", "json", "log"][i % 4]}`;
  });
