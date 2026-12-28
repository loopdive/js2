// The shapes that pieces draw, made here from formulas: nothing is loaded. Each is a list of triangles with normals.
import { SHAPES } from "./kit.js";

const { sin, cos, abs, sign, pow, PI, hypot, min, max, floor } = Math;
const clamp = (v, low, high) => min(high, max(low, v));

class Mesh {
  points = [];
  normals = [];
  index = [];

  /** Adds the surface `at(u, v)` for u and v from 0 to 1. Its normals come from its own slope, or from `normal`. */
  patch(at, nu, nv, { normal, isFlipped = false } = {}) {
    const first = this.points.length / 3;
    const e = 1e-3;
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) {
        const [u, v] = [i / nu, j / nv];
        const p = at(u, v);
        this.points.push(...p);
        if (normal) {
          this.normals.push(...normal(u, v, p));
          continue;
        }
        const [u1, u2, v1, v2] = [
          at(max(0, u - e), v),
          at(min(1, u + e), v),
          at(u, max(0, v - e)),
          at(u, min(1, v + e)),
        ];
        const [a, b] = [u2.map((q, k) => q - u1[k]), v2.map((q, k) => q - v1[k])];
        let n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const size = hypot(...n);
        n = size > 1e-12 ? n.map((q) => ((isFlipped ? -1 : 1) * q) / size) : [0, sign(p[1]) || 1, 0];
        this.normals.push(...n);
      }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const [a, b, c, d] = [
          first + j * (nu + 1) + i,
          first + j * (nu + 1) + i + 1,
          first + (j + 1) * (nu + 1) + i,
          first + (j + 1) * (nu + 1) + i + 1,
        ];
        this.index.push(a, b, c, b, d, c);
      }
    return this;
  }

  /** The six sides of a cube, each a grid of points that `to` moves. */
  cube(n, to, options) {
    for (const [axis, side] of [
      [0, 1],
      [0, -1],
      [1, 1],
      [1, -1],
      [2, 1],
      [2, -1],
    ])
      this.patch(
        (u, v) => {
          const p = [0, 0, 0];
          p[axis] = side * 0.5;
          p[(axis + 1) % 3] = (side > 0 ? u : 1 - u) - 0.5;
          p[(axis + 2) % 3] = v - 0.5;
          return to(p);
        },
        n,
        n,
        options,
      );
    return this;
  }
}

/** Turned on a lathe: `radius(v, angle)` over the height -0.5 to 0.5, closed by lids. */
function lathe(mesh, radius, around, up, { top = () => 0.5 } = {}) {
  const wall = (u, v) => {
    const a = -u * 2 * PI;
    const r = radius(v, a);
    return [cos(a) * r, -0.5 + v * (top(a) + 0.5), sin(a) * r];
  };
  mesh.patch(wall, around, up);
  // A broken top is rough stone, not a flat cut.
  const lid = (v, isTop) => (u, w) => {
    const [x, y, z] = wall(isTop ? u : 1 - u, v);
    const [px, pz] = [x * (1 - w), z * (1 - w)];
    const middle = top(0) === 0.5 ? 0.5 : 0.4 + 0.12 * noise(px * 7 + 3, pz * 7 + 3, 1) * sin(PI * w);
    return [px, isTop ? y + (middle - y) * w : y, pz];
  };
  mesh.patch(lid(1, true), around, 7);
  mesh.patch(lid(0, false), around, 1);
  return mesh;
}

/** Rounded box: points near an edge lie on a small ball. */
const rounded = (r) => (p) => {
  const inner = p.map((q) => clamp(q, -0.5 + r, 0.5 - r));
  const out = p.map((q, i) => q - inner[i]);
  const size = hypot(...out) || 1;
  return inner.map((q, i) => q + (out[i] / size) * r);
};

const hash = (x, y, z) => {
  const v = sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return v - floor(v);
};
function noise(x, y, z) {
  const [i, j, k] = [floor(x), floor(y), floor(z)];
  const f = [x - i, y - j, z - k].map((t) => t * t * t * (t * (t * 6 - 15) + 10));
  let sum = 0;
  for (let c = 0; c < 8; c++) {
    const o = [c & 1, (c >> 1) & 1, c >> 2];
    sum += hash(i + o[0], j + o[1], k + o[2]) * o.reduce((w, q, n) => w * (q ? f[n] : 1 - f[n]), 1);
  }
  return sum;
}
const ridges = (p, scale) => {
  let [sum, size] = [0, 0.5];
  for (let o = 0; o < 5; o++) {
    sum += (1 - abs(noise(p[0] * scale + 7 * o, p[1] * scale, p[2] * scale + 3 * o) * 2 - 1)) * size;
    scale *= 2.1;
    size *= 0.48;
  }
  return sum;
};
const unit = (p) => {
  const size = hypot(...p) || 1;
  return p.map((q) => q / size);
};

/** A stone ring's part from angle 0 to `angle`, with a radius of 1 outside. */
function arc(mesh, angle, inner, deep, steps, caps = true) {
  const bevel = 0.022;
  // Its cut: a rectangle without corners, with a groove on both faces.
  const cut = [
    [1, -deep + bevel],
    [1, deep - bevel],
    [1 - bevel, deep],
    [0.955, deep],
    [0.945, deep - 0.012],
    [inner + 0.055, deep - 0.012],
    [inner + 0.045, deep],
    [inner + bevel, deep],
    [inner, deep - bevel],
    [inner, -deep + bevel],
    [inner + bevel, -deep],
    [inner + 0.045, -deep],
    [inner + 0.055, -deep + 0.012],
    [0.945, -deep + 0.012],
    [0.955, -deep],
    [1 - bevel, -deep],
  ];
  for (let c = 0; c < cut.length; c++) {
    const [a, b] = [cut[c], cut[(c + 1) % cut.length]];
    mesh.patch(
      (u, v) => {
        const [r, z] = [a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v];
        return [cos(u * angle) * r, sin(u * angle) * r, z];
      },
      steps,
      1,
      { isFlipped: true },
    );
  }
  if (!caps) return mesh;
  for (const [end, isFlipped] of [
    [0, false],
    [angle, true],
  ])
    mesh.patch(
      (u, v) => {
        const r = inner + (1 - inner) * u;
        return [cos(end) * r, sin(end) * r, (v * 2 - 1) * deep];
      },
      1,
      1,
      { isFlipped: !isFlipped },
    );
  return mesh;
}

const fluted = (v, a) => {
  const flute = pow(abs(sin(a * 9)), 0.7);
  return (0.5 - 0.075 * pow(v, 1.6)) * (0.93 + 0.07 * flute);
};

const MADE = {
  BOX: (m) => m.cube(7, rounded(0.035)),
  BALL: (m) => m.cube(10, (p) => unit(p).map((q) => q / 2), { normal: (u, v, p) => unit(p) }),
  CYLINDER: (m) => lathe(m, (v) => 0.5 - 0.05 * pow(abs(v * 2 - 1), 8), 32, 8),
  CONE: (m) => lathe(m, (v) => 0.5 * (1 - v) + 0.001, 32, 4),
  COLUMN: (m) => lathe(m, fluted, 108, 10, {}),
  STUMP: (m) =>
    lathe(m, fluted, 108, 12, {
      top: (a) => 0.42 + 0.05 * sin(a + 1) + 0.045 * sin(a * 2.3) + 0.03 * noise(cos(a) * 5 + 9, sin(a) * 5 + 9, 2),
    }),
  ROCK: (m) =>
    m.cube(22, (p) => {
      const d = unit(p);
      const r = 0.3 + 0.42 * pow(ridges(d, 1.7), 1.5) + 0.05 * noise(d[0] * 9 + 20, d[1] * 9 + 20, d[2] * 9 + 20);
      // Layers of stone, as if the sea had cut steps.
      const y = d[1] * r;
      return [d[0] * r, y + 0.012 * sin(y * 55), d[2] * r];
    }),
  ARC: (m) => arc(m, PI / 6 - 0.03, 0.8, 0.09, 14),
  ARCH: (m) => arc(m, PI, 0.76, 0.1, 40).scale(0.5),
  RING: (m) => arc(m, 2 * PI, 0.72, 0.5, 40, false).scale(0.5),
  CRYSTAL: (m) => {
    for (let side = 0; side < 6; side++)
      for (const end of [-0.5, 0.5]) {
        const [a, b] = [(side * PI) / 3, ((side + 1) * PI) / 3];
        const edge = (t) => [
          (cos(a) + (cos(b) - cos(a)) * t) * 0.5,
          end * 0.24,
          (sin(a) + (sin(b) - sin(a)) * t) * 0.5,
        ];
        m.patch((u, v) => edge(u).map((q, k) => q * (1 - v) + (k === 1 ? end * v : 0)), 1, 1, { isFlipped: end < 0 });
      }
    return m;
  },
  // Points to -z, thickest behind the middle.
  HULL: (m) =>
    m.patch(
      (u, v) => {
        const body = pow(sin(PI * pow(clamp(v, 0.0001, 0.9999), 1.5)), 0.72) * (0.9 + 0.1 * v);
        const a = -u * 2 * PI;
        const [c, s] = [cos(a), sin(a)];
        return [
          sign(c) * pow(abs(c), 0.8) * body * 0.5,
          sign(s) * pow(abs(s), 1.15) * body * 0.5 * (s < 0 ? 0.75 : 1),
          v - 0.5,
        ];
      },
      36,
      28,
      { isFlipped: true },
    ),
  // Grows from x = 0 to x = 1, thinner and swept back.
  BLADE: (m) => {
    const wing = (u, v) => {
      const chord = 1 - 0.68 * u;
      const a = v * 2 * PI;
      return [
        u,
        sin(a) * 0.5 * (1 - 0.75 * u) * (0.35 + 0.65 * pow(max(0, sin((a + PI) / 2 - PI / 2) ** 2), 0.5)),
        cos(a) * 0.5 * chord + 0.42 * u,
      ];
    };
    m.patch(wing, 8, 28);
    return m.patch(
      (u, v) => {
        return wing(1, u).map((q, k) => q + ([1, 0, 0.42][k] - q) * v);
      },
      28,
      1,
    );
  },
};
Mesh.prototype.scale = function (by) {
  this.points = this.points.map((p) => p * by);
  return this;
};

/** All shapes in one buffer, and where each of them starts in it. */
export function allShapes() {
  const [points, normals, index, ranges] = [[], [], [], []];
  for (const name of SHAPES) {
    const mesh = MADE[name](new Mesh());
    const first = points.length / 3;
    ranges.push({ start: index.length, count: mesh.index.length });
    for (const p of mesh.points) points.push(p);
    for (const n of mesh.normals) normals.push(n);
    for (const i of mesh.index) index.push(i + first);
  }
  return {
    points: new Float32Array(points),
    normals: new Float32Array(normals),
    index: new Uint32Array(index),
    ranges,
  };
}
