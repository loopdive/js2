// Draws what the pieces of the game ask for. It knows nothing about the game: it gets lists of numbers and a few
// named values such as "sky.sun".
import * as glsl from "./shaders.js";
import { allShapes } from "./shapes.js";

const PER_THING = 20;
const POND = { size: 160, pixels: 512 };
const SHADOW_SIZE = 2048;
const [NEAR, FAR] = [0.25, 1600];
const DEGREE = Math.PI / 180;

const mul = (a, b) => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => {
  const l = Math.hypot(...a) || 1;
  return a.map((q) => q / l);
};
const mix = (a, b, t) => (Array.isArray(a) ? a.map((q, i) => mix(q, b[i], t)) : a + (b - a) * t);

function look(eye, at, roll = 0) {
  const z = unit(eye.map((q, i) => q - at[i]));
  const x0 = unit(cross([0, 1, 0], z));
  const y0 = cross(z, x0);
  const [c, s] = [Math.cos(roll), Math.sin(roll)];
  const x = x0.map((q, i) => q * c + y0[i] * s);
  const y = y0.map((q, i) => q * c - x0[i] * s);
  return new Float32Array([
    x[0],
    y[0],
    z[0],
    0,
    x[1],
    y[1],
    z[1],
    0,
    x[2],
    y[2],
    z[2],
    0,
    -dot(x, eye),
    -dot(y, eye),
    -dot(z, eye),
    1,
  ]);
}
function perspective(angle, aspect) {
  const f = 1 / Math.tan((angle * DEGREE) / 2);
  return new Float32Array([
    f / aspect,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (FAR + NEAR) / (NEAR - FAR),
    -1,
    0,
    0,
    (2 * FAR * NEAR) / (NEAR - FAR),
    0,
  ]);
}
function inverse(m) {
  const a = Array.from({ length: 4 }, (_, r) => [
    ...Array.from({ length: 4 }, (_, c) => m[c * 4 + r]),
    ...[0, 1, 2, 3].map((c) => +(c === r)),
  ]);
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let r = i; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    [a[i], a[p]] = [a[p], a[i]];
    const d = a[i][i];
    a[i] = a[i].map((q) => q / d);
    for (let r = 0; r < 4; r++)
      if (r !== i) {
        const f = a[r][i];
        a[r] = a[r].map((q, c) => q - f * a[i][c]);
      }
  }
  const o = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = a[r][c + 4];
  return o;
}

/** The colours of the sky by the height of the sun in degrees. */
const HOURS = [
  {
    at: -12,
    sun: [0.3, 0.42, 0.72],
    zenith: [0.012, 0.024, 0.055],
    horizon: [0.05, 0.1, 0.165],
    glow: [0.05, 0.08, 0.15],
    stars: 1.3,
  },
  {
    at: -5,
    sun: [0.3, 0.38, 0.6],
    zenith: [0.02, 0.04, 0.095],
    horizon: [0.1, 0.14, 0.21],
    glow: [0.22, 0.14, 0.14],
    stars: 0.7,
  },
  {
    at: 0,
    sun: [1.6, 0.5, 0.18],
    zenith: [0.045, 0.085, 0.2],
    horizon: [0.42, 0.24, 0.21],
    glow: [1.4, 0.5, 0.18],
    stars: 0.12,
  },
  {
    at: 7,
    sun: [9.5, 4.7, 1.95],
    zenith: [0.1, 0.2, 0.4],
    horizon: [0.62, 0.38, 0.27],
    glow: [2.2, 0.92, 0.32],
    stars: 0,
  },
  {
    at: 20,
    sun: [11.5, 8.7, 5.9],
    zenith: [0.13, 0.3, 0.66],
    horizon: [0.68, 0.72, 0.76],
    glow: [1.1, 0.85, 0.55],
    stars: 0,
  },
  {
    at: 60,
    sun: [12.5, 11.4, 9.8],
    zenith: [0.12, 0.31, 0.76],
    horizon: [0.55, 0.72, 0.9],
    glow: [0.6, 0.6, 0.55],
    stars: 0,
  },
];
function hour(height) {
  const i = Math.max(
    0,
    HOURS.findLastIndex(({ at }) => at <= height),
  );
  const [a, b] = [HOURS[i], HOURS[Math.min(i + 1, HOURS.length - 1)]];
  const t = a === b ? 0 : Math.min(1, Math.max(0, (height - a.at) / (b.at - a.at)));
  return Object.fromEntries(Object.keys(a).map((name) => [name, mix(a[name], b[name], t)]));
}

export class Engine {
  drops = [];
  pond = { x: 0, z: 0, at: 0, left: 0 };
  /** Share of the full number of pixels per side; falls when a frame takes too long. */
  scale = 1;
  /** How far the picture is moved up, in halves of its height. */
  lift = 0;

  constructor(canvas, { samples = 4 } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      depth: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("This browser has no WebGL 2, which the scene is drawn with.");
    if (!gl.getExtension("EXT_color_buffer_float"))
      throw new Error("This graphics card can't draw bright light (EXT_color_buffer_float).");
    gl.getExtension("OES_texture_float_linear");
    this.gl = gl;
    this.samples = Math.min(samples, gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)[0] ?? 0);
    this.buildPrograms();
    this.buildShapes();
    this.buildFixed();
  }

  program(vertex, fragment) {
    const { gl } = this;
    const made = gl.createProgram();
    const parts = [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ].map(([kind, text]) => {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, glsl.COMMON + text);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
      return shader;
    });
    gl.linkProgram(made);
    return { made, parts };
  }

  buildPrograms() {
    const { SKY, SHADOW, LIGHTING, FULL_VS: full } = glsl;
    const all = {
      noise: [full, glsl.NOISE],
      sky: [glsl.SKY_VS, SKY + glsl.SKY_FS],
      panorama: [full, SKY + glsl.PANORAMA_FS],
      depth: [glsl.THING_VS, glsl.DEPTH_FS],
      thing: [glsl.THING_VS, SKY + SHADOW + LIGHTING + glsl.THING_FS],
      water: [glsl.WATER_VS, SHADOW + LIGHTING + glsl.WATER_FS],
      pond: [full, glsl.POND_FS],
      drop: [glsl.DROP_VS, glsl.DROP_FS],
      spark: [glsl.SPARK_VS, glsl.SPARK_FS],
      beam: [glsl.BEAM_VS, glsl.BEAM_FS],
      rain: [glsl.RAIN_VS, glsl.RAIN_FS],
      corners: [full, glsl.CORNERS_FS],
      under: [full, glsl.UNDER_FS],
      rays: [
        full,
        `uniform sampler2D uStone; uniform vec4 uLightAt[16]; uniform vec4 uLightColor[16]; uniform int uLights;${SHADOW}${glsl.RAYS_FS}`,
      ],
      soften: [full, glsl.SOFTEN_FS],
      down: [full, glsl.DOWN_FS],
      up: [full, glsl.UP_FS],
      last: [full, glsl.LAST_FS],
      edges: [full, glsl.EDGES_FS],
    };
    const { gl } = this;
    // Start all of them first: the browser then builds them side by side.
    const started = Object.entries(all).map(([name, [v, f]]) => [name, this.program(v, f)]);
    this.programs = {};
    for (const [name, { made, parts }] of started) {
      if (!gl.getProgramParameter(made, gl.LINK_STATUS))
        throw new Error(`${name}: ${parts.map((s) => gl.getShaderInfoLog(s)).join("")}${gl.getProgramInfoLog(made)}`);
      const at = {};
      for (let i = 0; i < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i++) {
        const { name: uniform } = gl.getActiveUniform(made, i);
        at[uniform.replace("[0]", "")] = gl.getUniformLocation(made, uniform);
      }
      gl.uniformBlockBinding(
        made,
        gl.getUniformBlockIndex(made, "World") >>> 0 === gl.INVALID_INDEX ? 0 : gl.getUniformBlockIndex(made, "World"),
        0,
      );
      this.programs[name] = { made, at };
    }
  }

  buildShapes() {
    const { gl } = this;
    const { points, normals, index, ranges } = allShapes();
    this.ranges = ranges;
    const fill = (target, data) => {
      const b = gl.createBuffer();
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return b;
    };
    this.things = gl.createVertexArray();
    gl.bindVertexArray(this.things);
    for (const [slot, data] of [points, normals].entries()) {
      fill(gl.ARRAY_BUFFER, data);
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 0, 0);
    }
    fill(gl.ELEMENT_ARRAY_BUFFER, index);
    this.thingBuffer = gl.createBuffer();
    for (let slot = 2; slot < 7; slot++) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribDivisor(slot, 1);
    }

    // The sea: rings round the camera that get wider with the distance.
    const [rings, spokes] = [190, 200];
    const [grid, corners] = [[0, 0], []];
    for (let r = 0; r < rings; r++)
      for (let s = 0; s < spokes; s++) {
        const far = 0.35 * (r + 1) + 1500 * ((r + 1) / rings) ** 5;
        const a = ((s + (r % 2) * 0.5) / spokes) * 2 * Math.PI;
        grid.push(Math.cos(a) * far, Math.sin(a) * far);
      }
    for (let s = 0; s < spokes; s++) corners.push(0, 1 + s, 1 + ((s + 1) % spokes));
    for (let r = 0; r < rings - 1; r++)
      for (let s = 0; s < spokes; s++) {
        const [a, b] = [1 + r * spokes + s, 1 + r * spokes + ((s + 1) % spokes)];
        corners.push(a, a + spokes, b, b, a + spokes, b + spokes);
      }
    this.sea = gl.createVertexArray();
    gl.bindVertexArray(this.sea);
    fill(gl.ARRAY_BUFFER, new Float32Array(grid));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    fill(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(corners));
    this.seaCount = corners.length;

    const stream = (sizes) => {
      const vao = gl.createVertexArray();
      const buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const all = sizes.reduce((a, b) => a + b);
      let from = 0;
      sizes.forEach((size, slot) => {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, size, gl.FLOAT, false, all * 4, from * 4);
        gl.vertexAttribDivisor(slot, 1);
        from += size;
      });
      return { vao, buffer, all };
    };
    this.sparks = stream([4, 4]);
    this.beams = stream([4, 4, 2]);
    this.dropStream = stream([4]);
    this.none = gl.createVertexArray();
    gl.bindVertexArray(null);
  }

  texture(w, h, { format = this.gl.RGBA16F, levels = 1, wrap = this.gl.CLAMP_TO_EDGE, filter = this.gl.LINEAR } = {}) {
    const { gl } = this;
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return Object.assign(made, { w, h });
  }

  target(w, h, { depth, samples = 0, ...options } = {}) {
    const { gl } = this;
    const made = { w, h, fbo: gl.createFramebuffer() };
    gl.bindFramebuffer(gl.FRAMEBUFFER, made.fbo);
    if (samples > 0) {
      for (const [format, slot] of [
        [gl.RGBA16F, gl.COLOR_ATTACHMENT0],
        [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT],
      ]) {
        const b = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, b);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, slot, gl.RENDERBUFFER, b);
        (made.buffers ??= []).push(b);
      }
      return made;
    }
    made.color = this.texture(w, h, options);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.color, 0);
    if (depth) {
      made.depth = this.texture(w, h, { format: gl.DEPTH_COMPONENT24, filter: gl.NEAREST });
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, made.depth, 0);
    }
    return made;
  }

  drop(target) {
    const { gl } = this;
    gl.deleteFramebuffer(target.fbo);
    for (const t of [target.color, target.depth]) if (t) gl.deleteTexture(t);
    for (const b of target.buffers ?? []) gl.deleteRenderbuffer(b);
  }

  buildFixed() {
    const { gl } = this;
    this.world = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.world);
    gl.bufferData(gl.UNIFORM_BUFFER, 4 * (16 * 4 + 4 * 10), gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.world);
    const levels = 10;
    [this.stone, this.wave] = [0, 1].map((kind) => {
      const made = this.target(512, 512, { levels, wrap: gl.REPEAT });
      this.full("noise", made, { uKind: kind });
      gl.bindTexture(gl.TEXTURE_2D, made.color);
      gl.generateMipmap(gl.TEXTURE_2D);
      const more = gl.getExtension("EXT_texture_filter_anisotropic");
      if (more) gl.texParameteri(gl.TEXTURE_2D, more.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      return made.color;
    });
    this.shadow = {
      w: SHADOW_SIZE,
      h: SHADOW_SIZE,
      fbo: gl.createFramebuffer(),
      depth: this.texture(SHADOW_SIZE, SHADOW_SIZE, { format: gl.DEPTH_COMPONENT24 }),
    };
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadow.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadow.depth, 0);
    gl.drawBuffers([gl.NONE]);
    this.around = this.target(512, 256, { levels: 9 });
    this.ponds = [0, 1].map(() => this.target(POND.pixels, POND.pixels));
  }

  /** The pictures that depend on the size of the page. */
  resize(w, h) {
    if (this.main?.w === w && this.main?.h === h) return;
    for (const t of this.sized ?? []) this.drop(t);
    const { gl } = this;
    const half = [w >> 1, h >> 1].map((q) => Math.max(8, q));
    this.many = this.samples > 1 ? this.target(w, h, { samples: this.samples }) : undefined;
    this.main = this.target(w, h, { depth: true });
    this.second = this.target(w, h, { depth: true });
    this.mirror = this.target(...half, { depth: true, levels: 4 });
    this.corners = this.target(...half, { format: gl.RGBA16F });
    this.rays = [0, 1].map(() => this.target(...half));
    this.done = this.target(w, h, { format: gl.RGBA8 });
    this.bloom = [];
    for (let i = 1; i < 8 && Math.min(w, h) >> i > 3; i++)
      this.bloom.push(this.target(w >> i, h >> i, { format: gl.R11F_G11F_B10F }));
    this.bloomUp = this.bloom.slice(0, -1).map(({ w, h }) => this.target(w, h, { format: gl.R11F_G11F_B10F }));
    this.sized = [
      this.many,
      this.main,
      this.second,
      this.mirror,
      this.corners,
      ...this.rays,
      this.done,
      ...this.bloom,
      ...this.bloomUp,
    ].filter(Boolean);
  }

  use(name, values = {}) {
    const { gl } = this;
    const { made, at } = this.programs[name];
    gl.useProgram(made);
    let unit = 0;
    for (const [key, value] of Object.entries({ ...this.shared, ...values })) {
      if (!(key in at) || value === undefined) continue;
      if (value instanceof WebGLTexture) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value);
        gl.uniform1i(at[key], unit++);
      } else if (typeof value === "number") (key === "uLights" ? gl.uniform1i : gl.uniform1f).call(gl, at[key], value);
      else if (value.length === 2) gl.uniform2fv(at[key], value);
      else if (value.length === 16 && key === "uMat") gl.uniformMatrix4fv(at[key], false, value);
      else gl.uniform4fv(at[key], value);
    }
  }

  onto(target) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
    gl.viewport(0, 0, target?.w ?? this.canvas.width, target?.h ?? this.canvas.height);
  }

  full(name, target, values) {
    const { gl } = this;
    this.onto(target);
    this.use(name, values);
    gl.bindVertexArray(this.none);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  tell(world) {
    const { gl } = this;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.world);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, new Float32Array(world.flatMap((part) => [...part])));
  }

  drawThings(name, values) {
    const { gl } = this;
    this.use(name, values);
    gl.bindVertexArray(this.things);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.thingBuffer);
    this.scene.counts.forEach((count, shape) => {
      if (!count) return;
      const from = this.scene.starts[shape] * PER_THING * 4;
      for (let slot = 0; slot < 5; slot++)
        gl.vertexAttribPointer(slot + 2, 4, gl.FLOAT, false, PER_THING * 4, from + slot * 16);
      const { start, count: corners } = this.ranges[shape];
      gl.drawElementsInstanced(gl.TRIANGLES, corners, gl.UNSIGNED_INT, start * 4, count);
    });
  }

  stream({ vao, buffer, all }, data, kind = this.gl.TRIANGLE_STRIP) {
    const { gl } = this;
    if (data.length === 0) return;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    gl.drawArraysInstanced(kind, 0, 4, data.length / all);
  }

  /** Moves the ripples on by whole steps of 1/60 s, and puts new ones in. */
  ripples(dt, x, z) {
    const { gl, pond } = this;
    const pixel = POND.size / POND.pixels;
    const to = [Math.round(x / pixel) * pixel, Math.round(z / pixel) * pixel];
    pond.left = Math.min(pond.left + dt, 0.05);
    const drops = this.scene.ripples;
    let steps = Math.floor(pond.left * 60);
    pond.left -= steps / 60;
    for (; steps > 0; steps--) {
      const move = [(to[0] - pond.x) / POND.size, (to[1] - pond.z) / POND.size];
      [pond.x, pond.z] = to;
      const from = this.ponds[pond.at];
      pond.at ^= 1;
      this.full("pond", this.ponds[pond.at], { uFrom: from.color, uMove: move });
      if (drops.length > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.world);
        this.pondAt(pond.x, pond.z);
        this.use("drop");
        this.stream(this.dropStream, drops);
        gl.disable(gl.BLEND);
        if (steps > 1) continue;
      }
    }
    this.pondAt(pond.x, pond.z);
  }

  pondAt(x, z) {
    this.gl.bufferSubData(this.gl.UNIFORM_BUFFER, 4 * (64 + 36), new Float32Array([x, z, POND.size, 0]));
  }

  /** `scene`: things (sorted by shape), starts, counts, sparks, beams, lights, ripples. `get(name, otherwise)`: named values. */
  render(scene, get, time, dt) {
    const { gl } = this;
    this.scene = scene;
    const { width: w, height: h } = this.canvas;
    this.resize(Math.max(16, Math.round(w * this.scale)), Math.max(16, Math.round(h * this.scale)));
    const { main, second, mirror, corners, rays, bloom, bloomUp } = this;

    const eye = [get("camera.x", 0), get("camera.y", 5), get("camera.z", 20)];
    const at = [get("camera.tx", 0), get("camera.ty", 5), get("camera.tz", 0)];
    const view = look(eye, at, get("camera.roll", 0));
    // On a narrow page the picture gets higher, so that as much is seen to the sides.
    const aspect = w / h;
    const angle = get("camera.angle", 60);
    const proj = perspective(aspect < 1.2 ? Math.min(100, angle * (1 + (1.2 - aspect) * 0.5)) : angle, aspect);

    proj[9] = -this.lift;

    const height = get("sky.sun", 10);
    const looks = hour(height);
    const isDay = height > -3;
    const turn = get("sky.turn", 0) * DEGREE + (isDay ? 0 : 0.35);
    const up = (isDay ? Math.max(height, 1.2) : 24) * DEGREE;
    const sun = [Math.sin(turn) * Math.cos(up), Math.sin(up), -Math.cos(turn) * Math.cos(up)];
    const tint = [get("sky.red", 1), get("sky.green", 1), get("sky.blue", 1)];
    const cloud = get("sky.cloud", 0.4);
    const dim = 1 - Math.max(0, cloud - 0.6) * 2.1;
    const tinted = (c, by = 1) => c.map((q, i) => q * tint[i] * by);
    const grey = (c, t) => mix(c, Array(3).fill(c.reduce((a, b) => a + b) / 3), t);
    const heavy = Math.max(0, cloud - 0.6) * (isDay ? 1.6 : 0.3);
    const flash = get("sky.flash", 0);

    // Eyes get used to the dark.
    const exposure = 0.86 + 0.95 * Math.min(1, Math.max(0, (2 - height) / 8));

    // Shadows cover what lies in front of the camera.
    const ahead = unit([at[0] - eye[0], 0, at[2] - eye[2]]);
    const reach = 85;
    const middle = [eye[0] + ahead[0] * reach * 0.72, 4, eye[2] + ahead[2] * reach * 0.72];
    const sunView = look(
      middle.map((q, i) => q + sun[i] * 260),
      middle,
    );
    const texel = (reach * 2) / SHADOW_SIZE;
    sunView[12] = Math.round(sunView[12] / texel) * texel;
    sunView[13] = Math.round(sunView[13] / texel) * texel;
    const shadowMat = mul(
      new Float32Array([1 / reach, 0, 0, 0, 0, 1 / reach, 0, 0, 0, 0, -2 / 520, 0, 0, 0, -1, 1]),
      sunView,
    );
    const world = (v, target, from = eye) => {
      const all = mul(proj, v);
      return [
        v,
        proj,
        shadowMat,
        inverse(all),
        [...from, time],
        [...sun, isDay ? 1 : 0],
        [...tinted(looks.sun, dim * get("sky.light", 1)), isDay ? 0.99968 : 0.99985],
        [...tinted(grey(looks.zenith, heavy), 1 - heavy * 0.35), cloud],
        [...tinted(grey(looks.horizon, heavy * 0.8), 1 - heavy * 0.35), get("sky.fog", 0.4)],
        [...tinted(looks.glow, dim), looks.stars * (1 - Math.min(1, cloud * 1.1))],
        [get("sea.red", 0.012), get("sea.green", 0.075), get("sea.blue", 0.082), get("sea.waves", 0.2)],
        [get("sky.rain", 0), flash, Math.min(1, get("sky.rain", 0) * 1.3), get("lens.rush", 0)],
        [target.w, target.h, 1 / target.w, 1 / target.h],
        [this.pond.x, this.pond.z, POND.size, exposure],
      ];
    };

    gl.bindBuffer(gl.ARRAY_BUFFER, this.thingBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, scene.things, gl.STREAM_DRAW);
    const lights = scene.lights;
    const near = Array.from({ length: lights.length / 7 }, (_, i) => i * 7)
      .map((i) => ({
        i,
        far: Math.hypot(lights[i] - eye[0], lights[i + 1] - eye[1], lights[i + 2] - eye[2]) - lights[i + 6],
      }))
      .sort((a, b) => a.far - b.far)
      .slice(0, 16);
    const [lightAt, lightColor] = [new Float32Array(64), new Float32Array(64)];
    near.forEach(({ i }, n) => {
      lightAt.set([lights[i], lights[i + 1], lights[i + 2], lights[i + 6]], n * 4);
      lightColor.set([lights[i + 3], lights[i + 4], lights[i + 5]], n * 4);
    });
    this.shared = {
      uStone: this.stone,
      uWave: this.wave,
      uLightAt: lightAt,
      uLightColor: lightColor,
      uLights: near.length,
      uClip: [NEAR, FAR],
      uShadow: this.shadow.depth,
      uPanorama: this.around.color,
      uPondTex: this.ponds[this.pond.at].color,
      uMirror: 0,
    };

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    this.tell(world(view, main));
    this.ripples(dt, get("ship.x", eye[0]) + ahead[0] * 20, get("ship.z", eye[2]) + ahead[2] * 20);
    this.shared.uPondTex = this.ponds[this.pond.at].color;
    this.tell(world(view, main));

    // The sky as light from all sides.
    this.shared.uPanorama = undefined;
    this.full("panorama", this.around);
    gl.bindTexture(gl.TEXTURE_2D, this.around.color);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.shared.uPanorama = this.around.color;

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    this.onto(this.shadow);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2, 3);
    const lit = this.shared.uShadow;
    this.shared.uShadow = undefined;
    this.drawThings("depth", { uMat: shadowMat });
    this.shared.uShadow = lit;
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // What the sea mirrors: the same world from below.
    const flip = new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const under = mul(view, flip);
    this.tell(world(under, mirror, [eye[0], -eye[1], eye[2]]));
    this.onto(mirror);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.drawThings("thing", { uMat: mul(proj, under), uMirror: 1 });
    gl.bindVertexArray(this.none);
    this.use("sky", { uDisc: 0 });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    this.drawGlow({ uDepth: main.depth }, false);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindTexture(gl.TEXTURE_2D, mirror.color);
    gl.generateMipmap(gl.TEXTURE_2D);

    this.tell(world(view, main));
    const canvas = this.many ?? main;
    this.onto(canvas);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.drawThings("thing", { uMat: mul(proj, view) });
    gl.bindVertexArray(this.none);
    this.use("sky", { uDisc: 1 });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (this.many) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.many.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, main.fbo);
      gl.blitFramebuffer(0, 0, main.w, main.h, 0, 0, main.w, main.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.blitFramebuffer(0, 0, main.w, main.h, 0, 0, main.w, main.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    }

    gl.disable(gl.DEPTH_TEST);
    this.full("corners", corners, { uDepth: main.depth });
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.ALWAYS);
    this.full("under", second, { uColor: main.color, uDepth: main.depth, uCorners: corners.color });
    gl.depthFunc(gl.LEQUAL);
    this.use("water", { uMirrorTex: mirror.color, uBehind: main.color, uDepth: main.depth });
    gl.bindVertexArray(this.sea);
    gl.drawElements(gl.TRIANGLES, this.seaCount, gl.UNSIGNED_INT, 0);

    gl.depthMask(false);
    gl.enable(gl.BLEND);
    this.drawGlow({ uDepth: main.depth }, true);
    if (get("sky.rain", 0) > 0.01) {
      gl.blendFunc(gl.ONE, gl.ONE);
      this.use("rain");
      gl.bindVertexArray(this.none);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 5000);
    }
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);

    // The depth with the sea in it tells how far the light of the air reaches.
    this.full("rays", rays[0], { uDepth: second.depth });
    this.full("soften", rays[1], { uFrom: rays[0].color, uWay: [1 / rays[0].w, 0] });
    this.full("soften", rays[0], { uFrom: rays[1].color, uWay: [0, 1 / rays[0].h] });

    bloom.forEach((t, i) => this.full("down", t, { uFrom: i ? bloom[i - 1].color : second.color, uFirst: i ? 0 : 1 }));
    let from = bloom.at(-1);
    for (let i = bloomUp.length - 1; i >= 0; i--) {
      this.full("up", bloomUp[i], { uFrom: from.color });
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.full("up", bloomUp[i], { uFrom: bloom[i].color });
      gl.disable(gl.BLEND);
      from = bloomUp[i];
    }
    this.full("last", this.done, { uColor: second.color, uBloom: from.color, uRays: rays[0].color });
    this.full("edges", null, { uColor: this.done.color });
  }

  drawGlow(values, isSoft) {
    const { gl } = this;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (isSoft) {
      this.use("spark", values);
      this.stream(this.sparks, this.scene.sparks);
    }
    gl.blendFunc(gl.ONE, gl.ONE);
    this.use("beam", values);
    this.stream(this.beams, this.scene.beams);
  }
}
