// The WGSL of the renderer. Balls are drawn as squares on which each pixel calculates its point of the ball, so they are
// round at every size and cost two triangles each.

const FRAME = /* wgsl */ `
struct Frame {
  camera: mat4x4f,
  sun: mat4x4f,
  eye: vec3f,
  isLitFromMiddle: f32,
  toSun: vec3f,
  unused: f32,
  sunRight: vec3f,
  unused2: f32,
  sunUp: vec3f,
  unused3: f32,
}
@group(0) @binding(0) var<uniform> frame: Frame;

struct Thing {
  @location(0) place: vec4f, // The last number is the size.
  @location(1) color: vec4f,
}

const CORNERS = array(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1));

struct BoxPoint { at: vec3f, normal: vec3f }

/** The point \`index\` of 36 on a box from -1 to 1. */
fn boxPoint(index: u32) -> BoxPoint {
  let side = index / 6;
  let corner = CORNERS[index % 6];
  let direction = select(-1.0, 1.0, side % 2 == 0);
  let flat = vec3f(corner.x * direction, corner.y, 1) * vec3f(1, 1, direction);
  let normal = vec3f(0, 0, direction);
  switch side / 2 {
    case 0: { return BoxPoint(flat, normal); }
    case 1: { return BoxPoint(flat.zxy, normal.zxy); }
    default: { return BoxPoint(flat.yzx, normal.yzx); }
  }
}
`;

export const SHADOWS = /* wgsl */ `${FRAME}
struct Spot {
  @builtin(position) position: vec4f,
  @location(0) corner: vec2f,
  @location(1) at: vec3f,
  @location(2) @interpolate(flat) size: f32,
}

@vertex fn ball(thing: Thing, @builtin(vertex_index) index: u32) -> Spot {
  let corner = CORNERS[index];
  let at = thing.place.xyz + (frame.sunRight * corner.x + frame.sunUp * corner.y) * thing.place.w;
  return Spot(frame.sun * vec4f(at, 1), corner, at, thing.place.w);
}

@fragment fn ballDepth(spot: Spot) -> @builtin(frag_depth) f32 {
  let inside = 1 - dot(spot.corner, spot.corner);
  if (inside < 0) { discard; }
  return (frame.sun * vec4f(spot.at + frame.toSun * spot.size * sqrt(inside), 1)).z;
}

@vertex fn box(thing: Thing, @builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return frame.sun * vec4f(thing.place.xyz + boxPoint(index).at * thing.place.w, 1);
}
`;

export const THINGS = /* wgsl */ `${FRAME}
@group(0) @binding(1) var shadows: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;

fn sunlight(at: vec3f, normal: vec3f) -> f32 {
  let spot = frame.sun * vec4f(at + normal * 0.03, 1);
  let place = vec2f(spot.x, -spot.y) * 0.5 + 0.5;
  let pixel = 1 / vec2f(textureDimensions(shadows));
  var light = 0.0;
  for (var x = -1; x <= 1; x++) {
    for (var y = -1; y <= 1; y++) {
      light += textureSampleCompareLevel(shadows, shadowSampler, place + vec2f(f32(x), f32(y)) * pixel, spot.z - 0.002);
    }
  }
  return light / 9;
}

/** A color beyond 1 shines by itself. */
fn shaded(at: vec3f, normal: vec3f, color: vec3f) -> vec3f {
  let toEye = normalize(frame.eye - at);
  var toLight = frame.toSun;
  var light = 0.0;
  if (frame.isLitFromMiddle > 0) {
    toLight = normalize(-at);
    light = 1.0;
  } else {
    light = sunlight(at, normal);
  }
  let facing = max(dot(normal, toLight), 0.0);
  let shine = pow(max(dot(normal, normalize(toLight + toEye)), 0.0), 60.0);
  let edge = pow(1 - max(dot(normal, toEye), 0.0), 4.0);
  let around = mix(vec3f(0.04, 0.05, 0.1), vec3f(0.18, 0.23, 0.36), normal.y * 0.5 + 0.5);
  let lit = color * (around + vec3f(1.35, 1.25, 1.12) * facing * light) + shine * facing * light * 0.35 + edge * around * 0.7;
  return mix(lit, color * 1.7, smoothstep(1.0, 2.0, max(color.r, max(color.g, color.b))));
}

struct BallSpot {
  @builtin(position) position: vec4f,
  @location(0) at: vec3f,
  @location(1) @interpolate(flat) middle: vec3f,
  @location(2) @interpolate(flat) size: f32,
  @location(3) @interpolate(flat) color: vec3f,
}

@vertex fn ball(thing: Thing, @builtin(vertex_index) index: u32) -> BallSpot {
  let middle = thing.place.xyz;
  let size = thing.place.w;
  let far = max(distance(frame.eye, middle), size * 1.01);
  let back = (frame.eye - middle) / far;
  let right = normalize(cross(vec3f(0, 1, 0), back));
  // The outline of a near ball is wider than the ball, and its soft edge needs a pixel more.
  let reach = size * far / sqrt(far * far - size * size) + far * 0.002;
  let corner = CORNERS[index] * reach;
  let at = middle + right * corner.x + cross(back, right) * corner.y;
  return BallSpot(frame.camera * vec4f(at, 1), at, middle, size, thing.color.rgb);
}

struct Pixel {
  @location(0) color: vec4f,
  @builtin(frag_depth) depth: f32,
}

@fragment fn ballColor(spot: BallSpot) -> Pixel {
  let ray = normalize(spot.at - frame.eye);
  let along = dot(spot.middle - frame.eye, ray);
  let nearest = frame.eye + ray * along - spot.middle;
  let off = length(nearest);
  let cover = clamp((spot.size - off) / max(fwidth(off), 1e-6) + 0.5, 0.0, 1.0);
  if (cover <= 0) { discard; }
  let normal = normalize(nearest - ray * sqrt(max(spot.size * spot.size - off * off, 0.0)));
  let at = spot.middle + normal * spot.size;
  let place = frame.camera * vec4f(at, 1);
  return Pixel(vec4f(shaded(at, normal, spot.color), cover), clamp(place.z / place.w, 0.0, 1.0));
}

struct BoxSpot {
  @builtin(position) position: vec4f,
  @location(0) at: vec3f,
  @location(1) @interpolate(flat) normal: vec3f,
  @location(2) @interpolate(flat) color: vec3f,
}

@vertex fn box(thing: Thing, @builtin(vertex_index) index: u32) -> BoxSpot {
  let point = boxPoint(index);
  let at = thing.place.xyz + point.at * thing.place.w;
  return BoxSpot(frame.camera * vec4f(at, 1), at, point.normal, thing.color.rgb);
}

@fragment fn boxColor(spot: BoxSpot) -> @location(0) vec4f {
  return vec4f(shaded(spot.at, spot.normal, spot.color), 1);
}
`;

/** Smaller and smaller pictures of what shines, and the final one, which adds them. */
export const PICTURE = /* wgsl */ `
@group(0) @binding(0) var smooth_: sampler;
@group(0) @binding(1) var picture: texture_2d<f32>;

@vertex fn whole(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return vec4f(f32(index % 2) * 4 - 1, f32(index / 2) * 4 - 1, 0, 1);
}

fn around(source: texture_2d<f32>, place: vec2f) -> vec3f {
  let pixel = 1 / vec2f(textureDimensions(source));
  var sum = vec3f(0);
  for (var x = -1; x <= 1; x++) {
    for (var y = -1; y <= 1; y++) {
      let weight = f32((2 - abs(x)) * (2 - abs(y)));
      sum += weight * textureSampleLevel(source, smooth_, place + vec2f(f32(x), f32(y)) * pixel, 0).rgb;
    }
  }
  return sum / 16;
}

/** The target has a quarter of the width of its source, or half of it. */
fn placeIn(position: vec4f, step: f32) -> vec2f {
  return position.xy * step / vec2f(textureDimensions(picture));
}

@fragment fn shining(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return vec4f(max(around(picture, placeIn(position, 4)) - 1.0, vec3f(0)), 1);
}

@fragment fn smaller(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return vec4f(around(picture, placeIn(position, 2)), 1);
}

@group(0) @binding(2) var glow1: texture_2d<f32>;
@group(0) @binding(3) var glow2: texture_2d<f32>;
@group(0) @binding(4) var glow3: texture_2d<f32>;

@fragment fn final_(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let place = placeIn(position, 1);
  let off = place - 0.5;
  var color = textureSampleLevel(picture, smooth_, place, 0).rgb;
  color += (around(glow1, place) + around(glow2, place) + around(glow3, place)) * 0.35;
  color *= 1 - dot(off, off) * 0.7;
  // The curve of films: bright colors go to white and not to a flat red.
  let curved = color * (2.51 * color + 0.03) / (color * (2.43 * color + 0.59) + 0.14);
  return vec4f(pow(clamp(curved, vec3f(0), vec3f(1)), vec3f(1 / 2.2)), 1);
}
`;
