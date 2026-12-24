// Proven, inferred, annotated and open types side by side.
export function area(width: number, height: number) {
  const size = width * height;
  return size;
}

function pad(text, width) {
  let out = text;
  while (out.length < width) out = " " + out;
  return out;
}

function parse(value) {
  if (value === "-") return "none";
  return 0;
}

function limitOf(options: any, scale) {
  const limit = options.limit;
  const id = scale + "#";
  return limit ? limit : id;
}

let total = 0;
for (let i = 0; i < 3; i++) total += area(i, 2);
const cell = parse("-");
const twice = (n) => n * 2;
console.log(pad("a", 3), cell, twice(4), limitOf({ limit: 1 }, 2), total);
