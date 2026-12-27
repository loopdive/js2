// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The kernels for the graphics processor, in WGSL. All tensors lie in one buffer, whose elements a kernel finds by
 * their numbers. It has 32 bit floats and integers under the same names, so every access says which it means. WGSL
 * promises nothing about infinities and NaN, so what depends on one looks at its bits.
 */
import { TRAINING_ELEMENTS, TRAINING_ROWS } from "./training.js";

export interface Shader {
  readonly name: string;
  /** The names of the first arguments, which are integers; `number(n)` reads the argument `n` as a float. */
  readonly takes: string;
  /** How many elements it writes, each in an invocation of its own that knows it as `index`. */
  readonly count: string;
  readonly body: string;
}

/** `step`: how far apart its rows lie. */
export type RowShader = Shader & { readonly step: string };

const COMMON = `
struct Arguments { words: array<vec4<u32>, 6> }
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
/** The same buffer, for kernels that take four floats at once. */
@group(0) @binding(0) var<storage, read_write> fours: array<vec4<f32>>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
var<workgroup> parts: array<f32, 64>;
var<workgroup> whole: f32;

const NEGATIVE_INFINITY = 0xff800000u;
/** The element that says that an index was outside of its tensor. */
const PROBLEM = 0u;

fn word(at: u32) -> u32 { return arguments.words[at / 4u][at % 4u]; }
fn number(at: u32) -> f32 { return bitcast<f32>(word(at)); }
fn load(at: u32) -> f32 { return bitcast<f32>(memory[at]); }
fn store(at: u32, value: f32) { memory[at] = bitcast<u32>(value); }

/** Where the element \`index\` of a tensor of the size \`shape\` is, with \`steps\` between its elements. */
fn place(index: u32, shape: vec4<u32>, steps: vec4<u32>) -> u32 {
  let l = index % shape.w;
  let k = index / shape.w % shape.z;
  let j = index / (shape.w * shape.z) % shape.y;
  let i = index / (shape.w * shape.z * shape.y);
  return dot(vec4(i, j, k, l), steps);
}

/** Numbers in the order of the floats with these bits, infinities included; both zeros are 0. */
fn ordered(bits: u32) -> i32 {
  let size = i32(bits & 0x7fffffffu);
  return select(size, -size, (bits >> 31u) == 1u);
}
fn is_nan(bits: u32) -> bool { return (bits & 0x7fffffffu) > 0x7f800000u; }

/** 1 - erf(x), with a relative error below 2e-7 (Press et al., Numerical Recipes). */
fn complementary_error(x: f32) -> f32 {
  let t = 1.0 / (1.0 + 0.5 * abs(x));
  let series = -1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807
    + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
  let tail = t * exp(-x * x + series);
  return select(tail, 2.0 - tail, x < 0.0);
}

/** What the invocations of a workgroup have together: the sum of their parts, or the greatest of them. */
fn total(local: u32, part: f32) -> f32 {
  parts[local] = part;
  workgroupBarrier();
  if (local == 0u) {
    var sum = 0.0;
    for (var i = 0u; i < 64u; i++) { sum += parts[i]; }
    whole = sum;
  }
  return workgroupUniformLoad(&whole);
}
fn greatest(local: u32, part: f32) -> f32 {
  parts[local] = part;
  workgroupBarrier();
  if (local == 0u) {
    var most = parts[0];
    for (var i = 1u; i < 64u; i++) { most = max(most, parts[i]); }
    whole = most;
  }
  return workgroupUniformLoad(&whole);
}
`;

/**
 * The rows of `a`, `leftStep` apart, with what lies in `b` at `columnStep` from one column to the next and `innerStep`
 * within one.
 */
const PRODUCTS = "to a b offsets count rows inner columns leftStep matrixStep columnStep innerStep";

/**
 * Four rows with four columns at once, several times faster than one by one. Whatever lies one behind the other has to
 * begin at a multiple of four elements.
 */
const productsByFour = (name: string, fourOfRight: (j: number) => string, product: string): Shader => ({
  name,
  takes: PRODUCTS,
  count: "count * ((rows + 3u) / 4u) * (columns / 4u)",
  body: `let blocks = (rows + 3u) / 4u;
  let column = index % (columns / 4u) * 4u;
  let block = index / (columns / 4u);
  let matrix = block / blocks;
  let right = b + matrix * matrixStep;
  // The last row again where there are no four.
  let lines = matrix * rows + min(vec4(block % blocks * 4u) + vec4(0u, 1u, 2u, 3u), vec4(rows - 1u));
  let left = (a + lines * leftStep) / 4u;
  var sums = mat4x4<f32>();
  for (var i = 0u; i < inner; i += 4u) {
    let part = mat4x4<f32>(${[0, 1, 2, 3].map((j) => `fours[(${fourOfRight(j)}) / 4u]`).join(", ")});
    for (var j = 0u; j < 4u; j++) {
      let row = fours[left[j] + i / 4u];
      sums[j] += ${product};
    }
  }
  var more = vec4<f32>();
  if (offsets != 0u) { more = fours[(offsets + column) / 4u]; }
  for (var j = 0u; j < 4u; j++) { fours[(to + lines[j] * columns + column) / 4u] = sums[j] * number(12) + more; }`,
});

const ELEMENTS: readonly Shader[] = [
  productsByFour("products_with_rows", (j) => `right + (column + ${j}u) * columnStep + i`, "row * part"),
  // The last row of `b` stands for those behind it, whose factors in `a` are 0.
  productsByFour(
    "products_with_columns",
    (j) => `right + column + min(i + ${j}u, inner - 1u) * innerStep`,
    "part * row",
  ),
  {
    name: "copy",
    takes: "to source count _",
    count: "count",
    body: `memory[to + place(index, arguments.words[1], arguments.words[2])] =
    memory[source + place(index, arguments.words[1], arguments.words[3])];`,
  },
  {
    name: "fill",
    takes: "to value count _",
    count: "count",
    body: "memory[to + place(index, arguments.words[1], arguments.words[2])] = value;",
  },
  {
    name: "fill_where",
    takes: "to value count mask",
    count: "count",
    body: `if (memory[mask + place(index, arguments.words[1], arguments.words[3])] != 0u) {
    memory[to + place(index, arguments.words[1], arguments.words[2])] = value;
  }`,
  },
  {
    // The operators have the numbers that tensors.ts gives them.
    name: "combine",
    takes: "to one two count",
    count: "count",
    body: `let kind = word(16);
  let a = memory[one + place(index, arguments.words[1], arguments.words[2])];
  let b = memory[two + place(index, arguments.words[1], arguments.words[3])];
  let x = bitcast<f32>(a);
  let y = bitcast<f32>(b);
  let areInts = kind >= 16u;
  let left = select(ordered(a), bitcast<i32>(a), areInts);
  let right = select(ordered(b), bitcast<i32>(b), areInts);
  let compares = areInts || !(is_nan(a) || is_nan(b));
  var result: u32;
  switch (kind) {
    case 0u: { result = bitcast<u32>(x + y); }
    case 1u: { result = bitcast<u32>(x - y); }
    case 2u: { result = bitcast<u32>(x * y); }
    case 3u: { result = bitcast<u32>(x / y); }
    case 16u: { result = a + b; }
    case 17u: { result = a - b; }
    case 18u: { result = a * b; }
    case 4u, 20u: { result = u32(compares && left < right); }
    case 5u, 21u: { result = u32(compares && left <= right); }
    case 6u, 22u: { result = u32(compares && left > right); }
    case 7u, 23u: { result = u32(compares && left >= right); }
    case 8u, 24u: { result = u32(compares && left == right); }
    default: { result = u32(!compares || left != right); }
  }
  memory[to + index] = result;`,
  },
  { name: "count_up", takes: "to start count", count: "count", body: "memory[to + index] = start + index;" },
  {
    name: "lower_triangle",
    takes: "at rows columns",
    count: "rows * columns",
    body: "if (index % columns > index / columns) { memory[at + index] = 0u; }",
  },
  {
    name: "products",
    takes: PRODUCTS,
    count: "count * rows * columns",
    body: `let column = index % columns;
  let row = index / columns;
  let left = a + row * leftStep;
  let right = b + row / rows * matrixStep + column * columnStep;
  var sum = 0.0;
  for (var i = 0u; i < inner; i++) { sum += load(left + i) * load(right + i * innerStep); }
  sum *= number(12);
  if (offsets != 0u) { sum += load(offsets + column); }
  store(to + index, sum);`,
  },
  {
    name: "embedding",
    takes: "to indices weight count vocabulary size",
    count: "count * size",
    body: `let row = memory[indices + index / size];
  if (row >= vocabulary) { memory[PROBLEM] = 1u; return; }
  memory[to + index] = memory[weight + row * size + index % size];`,
  },
  {
    name: "apply",
    takes: "to source count kind",
    count: "count",
    body: `let x = load(source + index);
  var y: f32;
  switch (kind) {
    case 0u: { y = 0.5 * x * complementary_error(-0.70710678 * x); }
    // Some processors have no tanh of large numbers.
    case 1u: { y = 0.5 * x * (1.0 + tanh(clamp(0.7978846 * (x + 0.044715 * x * x * x), -20.0, 20.0))); }
    case 2u: { y = max(x, 0.0); }
    default: { y = exp(x); }
  }
  store(to + index, y);`,
  },
];

/** These have a workgroup for each row of \`n\` elements, whose invocations share the work on it. */
const ROWS: readonly RowShader[] = [
  {
    name: "layer_norm",
    takes: "firstTo firstSource scales offsets rows n",
    step: "n",
    count: "rows",
    body: `var sum = 0.0;
  for (var i = local; i < n; i += 64u) { sum += load(source + i); }
  let mean = total(local, sum) / f32(n);
  var squares = 0.0;
  for (var i = local; i < n; i += 64u) { let away = load(source + i) - mean; squares += away * away; }
  let factor = inverseSqrt(total(local, squares) / f32(n) + number(6));
  for (var i = local; i < n; i += 64u) {
    var value = (load(source + i) - mean) * factor;
    if (scales != 0u) { value *= load(scales + i); }
    if (offsets != 0u) { value += load(offsets + i); }
    store(to + i, value);
  }`,
  },
  {
    // With \`causal\` rows to a matrix, each sees one element more than the one before it. Zeros fill it up to \`step\`.
    name: "softmax",
    takes: "firstTo firstSource causal step rows n",
    step: "step",
    count: "rows",
    body: `let seen = select(n, min(row % max(causal, 1u) + 1u, n), causal != 0u);
  var most = -3.4028234e38;
  for (var i = local; i < seen; i += 64u) {
    if (memory[source + i] != NEGATIVE_INFINITY) { most = max(most, load(source + i)); }
  }
  most = greatest(local, most);
  var sum = 0.0;
  for (var i = local; i < step; i += 64u) {
    var weight = 0.0;
    if (i < seen && memory[source + i] != NEGATIVE_INFINITY) { weight = exp(load(source + i) - most); }
    store(to + i, weight);
    sum += weight;
  }
  let all = total(local, sum);
  for (var i = local; i < n; i += 64u) { store(to + i, load(to + i) / all); }`,
  },
];

/** `start` says which element or row the invocation has; the workgroups come in rows, because each side is limited. */
function entryPoint({ name, takes, count, body }: Shader, start: string): string {
  const names = takes.split(" ").flatMap((each, at) => (each === "_" ? [] : [`  let ${each} = word(${at}u);\n`]));
  return `
@compute @workgroup_size(64)
fn ${name}(@builtin(workgroup_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let group = id.y * groups.x + id.x;
${names.join("")}  ${start}
  if (${start.split(" ")[1]} >= ${count}) { return; }
  ${body}
}
`;
}

export const SHADERS = [
  COMMON,
  ...[...ELEMENTS, ...TRAINING_ELEMENTS].map((shader) => entryPoint(shader, "let index = group * 64u + local;")),
  ...[...ROWS, ...TRAINING_ROWS].map((shader) => {
    const row = `row * ${shader.step}`;
    return entryPoint(shader, `let row = group;\n  let to = firstTo + ${row};\n  let source = firstSource + ${row};`);
  }),
].join("");
