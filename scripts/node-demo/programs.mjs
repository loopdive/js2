// The programs of the page /demos/node/, with what they get and what of them is measured. The keys of `files` are paths
// below their folder.

const cart = `import { formatPrice } from "./format.js";

export function total(items) {
  // TODO: apply discounts
  return items.reduce((sum, { cents, count }) => sum + cents * count, 0);
}

export const receipt = (items) => items.map(({ name, cents }) => name + " " + formatPrice(cents)).join("\\n");
`;
const format = `// TODO: other currencies than euros
export const formatPrice = (cents) => (cents / 100).toFixed(2) + " €";
`;
const readme = `# Shop

A small shop. TODO: describe how to install it.
`;

const PATHS = ["/", "/products", "/products/17", "/cart", "/checkout"];
/** 200 lines as a web server writes them, always the same. */
const accessLog = Array.from({ length: 200 }, (_, index) => {
  const path = PATHS[(index * 7 + (index >> 3)) % PATHS.length];
  const time = new Date(Date.UTC(2026, 11, 26, 9, 0, index * 13)).toISOString();
  return `${time} 192.0.2.${(index * 31) % 97} "GET ${path} HTTP/1.1" ${index % 23 === 5 ? 404 : 200} ${412 + ((index * 53) % 800)}\n`;
}).join("");

export const PROGRAMS = [
  {
    id: "server",
    title: "HTTP server",
    modules: ["node:http"],
    engine: "in Wasmtime 46, translated to machine code beforehand",
    measures: [
      { title: "First answer", about: "from the start of the process" },
      { title: "One request", about: "GET /tasks on an open connection" },
    ],
    about: "A JSON API that keeps a list of tasks. Each line is a request that a client sends to it.",
    args: [],
    requestFile: "requests.txt",
    files: {
      "requests.txt": `GET /tasks
POST /tasks {"title":"Buy stamps"}
PUT /tasks/2
POST /tasks oops
GET /tasks
`,
    },
  },
  {
    id: "report",
    title: "Command line tool",
    modules: ["node:fs", "node:path"],
    engine: "in Node's own engine, V8",
    measures: [
      { title: "3 files", about: "the ones above" },
      { title: "The source of js2", about: "4,000 files, 1.2 million lines" },
    ],
    about: "Goes through a folder, counts files and lines, and lists the open TODO comments.",
    args: ["."],
    files: { "README.md": readme, "src/cart.js": cart, "src/format.js": format },
  },
  {
    id: "pack",
    title: "Compress and hash",
    modules: ["node:zlib", "node:crypto", "node:stream", "node:fs"],
    engine: "in Node's own engine, V8",
    measures: [
      { title: "14 kB", about: "the file above" },
      { title: "1 MB", about: "the same lines, repeated" },
    ],
    about: "Streams a file through gzip and SHA-256, unpacks it again and compares.",
    args: ["access.log"],
    files: { "access.log": accessLog },
  },
];
