// The look of the world: GLSL for WebGL 2.
export const COMMON = `#version 300 es
precision highp float; precision highp sampler2D; precision highp sampler2DShadow;
layout(std140) uniform World {
  mat4 uView; mat4 uProj; mat4 uShadowMat; mat4 uInv;
  vec4 uEye;       // xyz, w: time
  vec4 uSun;       // direction to the light, w: 1 by day, 0 by night (moon)
  vec4 uSunColor;  // w: size of the disc
  vec4 uZenith;    // w: clouds
  vec4 uHorizon;   // w: haze
  vec4 uGlow;      // the glow of the sky round the sun, w: stars
  vec4 uSea;       // colour of the water, w: waves
  vec4 uWeather;   // rain, flash, wet, rush
  vec4 uScreen;    // width, height, 1/width, 1/height of the target
  vec4 uPond;      // middle of the ripples x, z, size, w: how bright the picture is
};
#define time uEye.w
const float PI = 3.14159265;
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
`;

// Tileable noise, made once: x height, yz its slope, w cracks. The sea's version is made of smooth swells.
export const NOISE = `
in vec2 uv; out vec4 o; uniform float uKind;
vec2 h2(vec2 p, float n){ p = mod(p, n); return fract(sin(vec2(dot(p, vec2(127.1,311.7)), dot(p, vec2(269.5,183.3)))) * 43758.5453); }
float grad(vec2 p, float n){ vec2 i = floor(p), f = p - i, w = f*f*f*(f*(f*6.-15.)+10.);
  #define G(o) dot(h2(i+o,n)*2.-1., f-o)
  return mix(mix(G(vec2(0,0)),G(vec2(1,0)),w.x), mix(G(vec2(0,1)),G(vec2(1,1)),w.x), w.y); }
float cell(vec2 p, float n){ vec2 i = floor(p); float a = 9., b = 9.;
  for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++){ vec2 g = i+vec2(x,y); float d = length(g + h2(g,n) - p); if (d<a){b=a;a=d;} else if (d<b) b=d; }
  return b-a; }
float stone(vec2 p){ float s=0.,a=.5,n=4.; for(int i=0;i<7;i++){ float g=grad(p*n,n); s+=(i<3? g : abs(g)*1.1-.25)*a; a*=.56; n*=2.; } return s; }
float sea(vec2 p){ float s=0.,a=.5,n=5.; for(int i=0;i<6;i++){ float g=grad(p*n+float(i)*3.,n); s+=(1.-abs(g)*1.7)*a; a*=.5; n*=2.; } return s; }
float H(vec2 p){ return uKind < .5 ? stone(p) : sea(p); }
void main(){ float e = 1./512.; float h = H(uv);
  o = vec4(h, (H(uv+vec2(e,0))-H(uv-vec2(e,0)))/(2.*e), (H(uv+vec2(0,e))-H(uv-vec2(0,e)))/(2.*e), uKind < .5 ? smoothstep(0.,.09,cell(uv*7.,7.)) : grad(uv*6.,6.)*.5+.5); }`;

export const SKY = `
uniform sampler2D uStone;
float cloudNoise(vec2 p){ return texture(uStone, p).x; }
vec3 skyBase(vec3 d){
  float up = max(d.y, 0.), s = max(dot(d, uSun.xyz), 0.);
  vec3 c = mix(uHorizon.rgb, uZenith.rgb, 1. - exp(-up * 4.2));
  float low = exp(-up * 5.);
  c += uGlow.rgb * (pow(s, 5.) * .34 * low + pow(s, 32.) * .26 + pow(s, 400.) * .7);
  return c;
}
vec3 mountains(vec3 d, vec3 c){
  float a = atan(d.x, -d.z) / (2. * PI);
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float h = .02 + (2. - k) * .028 + (texture(uStone, vec2(a * (3. + k), .13 + k * .31)).x * .17 + texture(uStone, vec2(a * 17., .7 + k * .2)).x * .02) * (1. - k * .22);
    vec3 far = mix(c, skyBase(normalize(vec3(d.x, .015, d.z))), .5) * mix(.8, .45, k / 2.);
    float t = smoothstep(h + .0015, h - .0015, d.y);
    // Haze lies at their feet.
    c = mix(c, mix(skyBase(normalize(vec3(d.x, .01, d.z))), far, smoothstep(-.03, .12, d.y) * .75 + .12 + .13 * k), t * .92);
  }
  return c;
}
vec3 sky(vec3 d, bool hasDisc){
  d.y = max(d.y, .0005);
  vec3 c = skyBase(d);
  float s = max(dot(d, uSun.xyz), 0.);
  if (uGlow.w > .01) {
    vec3 q = floor(d * 190.); float n = hash12(q.xy + q.z * 17.3);
    vec3 f = fract(d * 190.) - .5;
    c += step(.9965, n) * smoothstep(.45, 0., length(f)) * uGlow.w * (1.2 + sin(time * 3. + n * 900.)) * vec3(.8,.9,1.2) * smoothstep(0., .25, d.y);
    vec2 band = vec2(d.x + d.z * .4, d.y); c += uGlow.w * .1 * vec3(.5,.55,1.) * exp(-pow(band.x * 1.6 + .2, 2.) * 6.) * (.5 + texture(uStone, d.xy * .7).x) ;
  }
  if (hasDisc) c += uSunColor.rgb * smoothstep(uSunColor.w - .00012, uSunColor.w + .00004, s) * 7.;
  if (d.y > .004) {
    vec2 p = d.xz / (d.y + .09);
    float drift = time * .0016;
    float n = cloudNoise(p * .045 + drift) + cloudNoise(p * .13 - drift * 1.6) * .5 + cloudNoise(p * .37 + drift) * .22;
    float cover = smoothstep(.32 - uZenith.w * .62, .62 - uZenith.w * .5, n * .9 + .12);
    float lit = cloudNoise((p + uSun.xz * .5) * .045 + drift) + cloudNoise((p + uSun.xz * .35) * .13 - drift * 1.6) * .5;
    float edge = clamp((n - lit) * 1.7 + .55, 0., 1.5);
    vec3 dark = mix(uHorizon.rgb, uZenith.rgb, .55) * .62;
    vec3 bright = uGlow.rgb * (.2 + pow(s, 6.) * 1.3) + uSunColor.rgb * .05 + uHorizon.rgb * .55;
    vec3 cl = mix(dark, bright, edge * mix(1., .35, uWeather.x));
    cl += uWeather.y * vec3(.7,.8,1.2) * (1.5 + n * 3.);
    c = mix(c, cl, cover * smoothstep(.004, .14, d.y) * .9);
  }
  return mountains(d, c);
}
`;

export const SKY_VS = `
out vec3 vDir; void main(){ vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); gl_Position = vec4(p, 1., 1.);
  vec4 a = uInv * vec4(p, 1., 1.); vDir = a.xyz / a.w - uEye.xyz; }`;
export const SKY_FS = `
in vec3 vDir; out vec4 o; uniform float uDisc;
void main(){ o = vec4(sky(normalize(vDir), uDisc > .5), 1.); }`;
// The sky as a picture of all directions. Its smaller versions are the light that comes from around.
export const PANORAMA_FS = `
in vec2 uv; out vec4 o;
void main(){ float a = (uv.x - .5) * 2. * PI, h = (uv.y - .5) * PI; vec3 d = vec3(sin(a) * cos(h), sin(h), -cos(a) * cos(h));
  vec3 c = d.y > 0. ? sky(d, false) : mix(sky(normalize(vec3(d.x, .02, d.z)), false), uSea.rgb * 1.5 + uHorizon.rgb * .12, smoothstep(0., -.25, d.y));
  o = vec4(min(c, vec3(24.)), 1.); }`;

export const SHADOW = `
uniform sampler2DShadow uShadow;
const vec2 DISC[8] = vec2[8](vec2(-.33,-.74), vec2(.44,-.66), vec2(.89,-.1), vec2(.5,.56), vec2(-.19,.9), vec2(-.79,.46), vec2(-.9,-.27), vec2(.02,.05));
float shadowAt(vec3 p, float turn){
  vec4 q = uShadowMat * vec4(p, 1.); vec3 s = q.xyz * .5 + .5;
  vec2 edge = abs(q.xy); float out_ = smoothstep(.88, 1., max(edge.x, edge.y));
  if (out_ >= 1. || s.z > 1.) return 1.;
  float a = turn * 6.283; mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a)); float sum = 0.;
  for (int i = 0; i < 8; i++) sum += texture(uShadow, vec3(s.xy + r * DISC[i] * 1.6 / 2048., s.z - .0009));
  return mix(sum / 8., 1., out_);
}
float shadowOnce(vec3 p){ vec4 q = uShadowMat * vec4(p, 1.); vec3 s = q.xyz * .5 + .5; vec2 e = abs(q.xy); if (max(e.x, e.y) > .98 || s.z > 1.) return 1.; return texture(uShadow, vec3(s.xy, s.z - .001)); }
`;

export const LIGHTING = `
uniform sampler2D uPanorama;
uniform vec4 uLightAt[16]; uniform vec4 uLightColor[16]; uniform int uLights;
vec3 around(vec3 d, float level){ float h = clamp(asin(clamp(d.y, -1., 1.)) / PI + .5, .01, .99); return textureLod(uPanorama, vec2(atan(d.x, -d.z) / (2. * PI) + .5, h), level).rgb; }
vec3 haze(vec3 c, vec3 from, vec3 to){
  vec3 d = to - from; float far = length(d); d /= far;
  float low = exp(-max(mix(from.y, to.y, .5), 0.) * .018);
  float f = 1. - exp(-pow(far * mix(.0012, .0105, uHorizon.w * uHorizon.w), 1.25) * low);
  vec3 into = around(normalize(vec3(d.x, .06, d.z)), 3.);
  into += uGlow.rgb * pow(max(dot(d, uSun.xyz), 0.), 8.) * .16;
  return mix(c, into, f);
}
float ggx(float nh, float a){ float a2 = a * a, d = nh * nh * (a2 - 1.) + 1.; return a2 / (PI * d * d); }
vec3 lit(vec3 p, vec3 n, vec3 v, vec3 albedo, float rough, float metal, float shade, float open){
  vec3 f0 = mix(vec3(.04), albedo, metal), diff = albedo * (1. - metal) / PI;
  float nv = max(dot(n, v), .02), a = max(rough * rough, .003);
  vec3 l = uSun.xyz, h = normalize(l + v); float nl = max(dot(n, l), 0.), nh = max(dot(n, h), 0.);
  vec3 F = f0 + (1. - f0) * pow(1. - max(dot(h, v), 0.), 5.);
  float g = .5 / mix(2. * nl * nv, nl + nv, a);
  vec3 c = (diff + F * ggx(nh, a) * g) * nl * uSunColor.rgb * shade;
  vec3 r = reflect(-v, n);
  vec3 Fa = f0 + (max(vec3(1. - rough), f0) - f0) * pow(1. - nv, 5.);
  c += around(n, 6.5) * albedo * (1. - metal) * open * 1.05;
  c += around(r, rough * 7.) * Fa * open * smoothstep(-.6, .1, r.y + .3);
  // Light that the sea throws back up.
  c += diff * uSunColor.rgb * uSun.w * .07 * max(-n.y * .6 + .4, 0.) * exp(-max(p.y, 0.) * .07);
  for (int i = 0; i < uLights; i++) {
    vec3 d = uLightAt[i].xyz - p; float far = length(d), reach = uLightAt[i].w; if (far > reach) continue; d /= far;
    float fade = 1. - far / reach; fade *= fade; fade *= 6. / (1. + far * far * .14);
    float m = max(dot(n, d), 0.); vec3 hh = normalize(d + v);
    c += (diff * 3. + (f0 + .02) * ggx(max(dot(n, hh), 0.), max(a, .05)) * .3) * m * fade * uLightColor[i].rgb;
  }
  c += uWeather.y * albedo * vec3(.9, 1., 1.3) * max(dot(n, normalize(vec3(.4, .8, .3))), 0.) * 3.;
  return c;
}
`;

export const THING_VS = `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNormal;
layout(location=2) in vec4 m0; layout(location=3) in vec4 m1; layout(location=4) in vec4 m2; layout(location=5) in vec4 aColor; layout(location=6) in vec4 aKind;
out vec3 vPos, vNormal, vLocal, vLocalNormal; flat out vec4 vColor, vKind; uniform float uMirror; uniform mat4 uMat;
void main(){
  mat3 m = mat3(vec3(m0.x, m1.x, m2.x), vec3(m0.y, m1.y, m2.y), vec3(m0.z, m1.z, m2.z));
  vec3 s = vec3(length(m[0]), length(m[1]), length(m[2])); vec3 at = vec3(m0.w, m1.w, m2.w);
  vec3 p = m * aPos + at; vec3 n = normalize(m * (aNormal / (s * s)));
  vLocal = aPos * s; vLocalNormal = normalize(aNormal / s);
  if (aKind.z > .5 && aKind.z < 1.5) {
    // Old stone is never quite straight.
    vec3 q = vLocal * .7 + at * .37; float w = sin(q.x * 1.7 + q.y * 1.1) * sin(q.y * 1.9 + q.z * 1.3) * sin(q.z * 1.6 + q.x * .7);
    p += n * w * .06;
  }
  vPos = p; vNormal = n; vColor = aColor; vKind = aKind;
  gl_Position = uMat * vec4(p, 1.);
}`;
export const DEPTH_FS = `void main(){}`;
export const THING_FS = `
in vec3 vPos, vNormal, vLocal, vLocalNormal; flat in vec4 vColor, vKind; out vec4 o; uniform float uMirror;
vec4 tri(vec3 p, vec3 n, float s){ vec3 w = pow(abs(n), vec3(4.)); w /= w.x + w.y + w.z; return texture(uStone, p.zy * s) * w.x + texture(uStone, p.xz * s) * w.y + texture(uStone, p.xy * s) * w.z; }
vec3 bump(vec3 n, vec3 local, vec3 ln, float s, float much){
  vec3 w = pow(abs(ln), vec3(4.)); w /= w.x + w.y + w.z;
  vec2 a = texture(uStone, local.zy * s).yz, b = texture(uStone, local.xz * s).yz, c = texture(uStone, local.xy * s).yz;
  vec3 g = vec3(0., a.y, a.x) * w.x + vec3(b.x, 0., b.y) * w.y + vec3(c.x, c.y, 0.) * w.z;
  // The slope is in the shape's own axes; the difference between both normals turns it into the world.
  vec3 gl = g - ln * dot(g, ln); vec3 dx = dFdx(vPos), dy = dFdy(vPos), lx = dFdx(local), ly = dFdy(local);
  float hx = dot(gl, lx), hy = dot(gl, ly); vec3 r1 = cross(dy, n), r2 = cross(n, dx); float det = dot(dx, r1);
  vec3 grad = (hx * r1 + hy * r2) * sign(det) / max(abs(det), 1e-9);
  float size = length(grad); grad *= min(1., 14. / max(size, 1e-5));
  return normalize(n - grad * much);
}
void main(){
  if (uMirror > .5 && vPos.y < -.05) discard;
  vec3 n = normalize(vNormal), v = normalize(uEye.xyz - vPos), ln = normalize(vLocalNormal);
  if (dot(n, v) < 0. && uMirror < .5) n = normalize(n - v * dot(n, v) * 1.02);
  vec3 albedo = vColor.rgb; float rough = vKind.x, metal = vKind.y, open = 1.; vec3 own = albedo * vColor.w; float kind = vKind.z;
  if (kind > .5 && kind < 1.5 || kind > 2.5 && kind < 3.5) {
    bool isRune = kind > 2.5; vec3 q = vLocal + vColor.rgb * 40.;
    vec4 big = tri(q, ln, .035), fine = tri(q, ln, .21); big.x = big.x * .6 + tri(q * .27 + 3., ln, .035).x * .9;
    float cracks = mix(1., tri(q, ln, .09).w, .4);
    albedo *= .85 + big.x * .9 + fine.x * 1.1; albedo *= mix(.55, 1., cracks);
    albedo = mix(albedo, albedo * vec3(.72, .9, .62), smoothstep(.05, .3, big.x) * .55);
    n = bump(n, q, ln, .21, .05); n = bump(n, q, ln, .06, .1);
    open *= mix(.45, 1., cracks) * clamp(.9 + fine.x * .9, .3, 1.);
    // Wet and overgrown where the sea reaches it.
    float edge = vPos.y - .5 - big.x * 2.6; float wet = max(smoothstep(1.1, -.3, edge), uWeather.z * smoothstep(-.2, .7, n.y + fine.x));
    albedo = mix(albedo, albedo * vec3(.3, .36, .3), wet); rough = mix(rough, .22, wet);
    float moss = smoothstep(.25, .85, n.y + big.x * .9) * smoothstep(9., 1., vPos.y) * .75; albedo = mix(albedo, vec3(.09, .13, .035) * (1. + fine.x * 2.), moss);
    if (isRune) {
      float r = length(vLocal.xy) / 37., a = atan(vLocal.y, vLocal.x);
      vec2 c = vec2(a * 46., (r - .845) * 62.); vec2 id = floor(c), f = fract(c); float line = 0.;
      if (id.y >= 0. && id.y < 7. && r < 1.) { float k = hash12(id + 3.); f = k > .5 ? f : f.yx; float w = .09;
        line = step(.28, hash12(id * 1.7 + 9.)) * max(smoothstep(w, .0, abs(f.x - .5) - .03) * step(hash12(id + 5.) * .5, f.y), smoothstep(w, 0., abs(f.y - .5) - .03) * step(.45, k)); }
      line = max(line, smoothstep(.0035, .001, abs(r - .826)) + smoothstep(.0035, .001, abs(r - .975)));
      line *= step(.5, abs(ln.z)); albedo *= 1. - line * .6;
      own = vec3(.1, .62, .95) * vColor.w * line * (.75 + .25 * sin(a * 30. - time * 3.)) + vec3(.01, .05, .07) * vColor.w * .25;
    } else own *= .6 + big.x;
  } else if (kind > 1.5 && kind < 2.5) {
    // Plates with seams, worn at the edges.
    vec2 g = abs(ln.y) > .6 ? vLocal.xz : abs(ln.x) > .6 ? vLocal.zy : vLocal.xy; vec2 c = g * vec2(1.6, .9) + .17; vec2 id = floor(c), f = abs(fract(c) - .5);
    float seam = smoothstep(.485, .496, max(f.x, f.y)); float t = hash12(id);
    vec4 wear = tri(vLocal + 5., ln, .3); albedo *= 1. - seam * .6; albedo *= .93 + t * .1; rough = clamp(rough + wear.x * .5 + t * .06 - .02, .05, 1.); open *= 1. - seam * .5;
    albedo *= .9 + wear.x * .5; n = normalize(n + wear.y * .0008 * vec3(1, 0, 1));
  } else if (kind > 4.5) {
    // Leather of small plates; darker on the back, pale below. No line shows where two bodies overlap.
    vec3 q = vLocal + vColor.rgb * 40.; vec4 large = tri(q, ln, .11), fine = tri(q, ln, .55);
    float cracks = mix(1., fine.w, .55); albedo *= (.8 + large.x * .8 + fine.x * .7) * mix(.5, 1., cracks);
    albedo *= mix(vec3(2.3, 2., 1.7), vec3(1.), smoothstep(-.75, .1, n.y)); albedo *= mix(1., .62, smoothstep(.35, .95, n.y));
    n = bump(n, q, ln, .55, .028); n = bump(n, q, ln, .14, .05); open *= mix(.5, 1., cracks);
    float wet = smoothstep(2.6, .4, vPos.y + large.x); albedo *= 1. - wet * .5; rough = mix(rough + fine.x * .3, .2, wet);
  } else if (kind > 3.5) {
    vec2 c = vec2(atan(ln.x, ln.y) * 5., (vLocal.z + vLocal.y) * 1.8); c.x += step(1., mod(c.y, 2.)) * .5; vec2 f = fract(c) - vec2(.5, .15); float d = length(f);
    albedo *= .55 + .75 * smoothstep(.75, .1, d); rough *= .7 + d * .5; own *= .35 + smoothstep(.6, 0., abs(d - .5)) * .9; n = normalize(n + vec3(f.x, f.y, 0.) * .22);
  }
  float shade = shadowAt(vPos + n * .09, ign(gl_FragCoord.xy));
  vec3 c = lit(vPos, n, v, albedo, rough, metal, shade, open);
  float rim = pow(1. - max(dot(n, v), 0.), 4.) * max(dot(-v, uSun.xyz), 0.); c += uSunColor.rgb * rim * .06 * shade;
  c += own; c = haze(c, uEye.xyz, vPos);
  o = vec4(min(c, vec3(60.)), 1.);
}`;

export const WATER_VS = `
layout(location=0) in vec2 aGrid; out vec3 vPos; uniform sampler2D uPondTex;
void main(){
  vec2 p = aGrid + floor(uEye.xz / 4.) * 4.; float w = uSea.w; float far = length(aGrid); float keep = exp(-far * .006); float h = 0.;
  h += sin(dot(p, vec2(.09, .05)) + time * 1.1) * .9; h += sin(dot(p, vec2(-.05, .13)) + time * 1.4) * .6; h += sin(dot(p, vec2(.21, -.12)) + time * 2.) * .25; h += sin(dot(p, vec2(.17, .29)) + time * 2.3) * .16;
  vec2 q = (p - uPond.xy) / uPond.z + .5; float r = all(lessThan(abs(q - .5), vec2(.48))) ? textureLod(uPondTex, q, 0.).x : 0.;
  vPos = vec3(p.x, h * w * w * keep * 1.1 + clamp(r, -.6, .6) * .32, p.y); gl_Position = uProj * uView * vec4(vPos, 1.);
}`;
export const WATER_FS = `
in vec3 vPos; out vec4 o;
uniform sampler2D uMirrorTex, uBehind, uDepth, uWave, uPondTex; uniform vec2 uClip;
float farOf(float d){ return uClip.x * uClip.y / (uClip.y - d * (uClip.y - uClip.x)); }
void main(){
  vec2 uv = gl_FragCoord.xy * uScreen.zw; vec3 toEye = uEye.xyz - vPos; float far = length(toEye); vec3 v = toEye / far; vec2 p = vPos.xz;
  float w = uSea.w; vec2 wind = vec2(.8, .6);
  vec4 a = texture(uWave, p * .013 + wind * time * .006), b = texture(uWave, p.yx * .037 - wind * time * .011 + .4), c = texture(uWave, p * .11 + vec2(-wind.y, wind.x) * time * .028);
  float calm = .35 + .9 * texture(uWave, p * .0021 + time * .0004).w;
  vec2 s = (a.yz * .45 + b.zy * .3 + c.yz * .13 * exp(-far * .012)) * (.0075 + w * .021) * calm;
  // Broad swells, as in the grid.
  s += (vec2(.09,.05) * cos(dot(p, vec2(.09, .05)) + time * 1.1) * .9 + vec2(-.05,.13) * cos(dot(p, vec2(-.05, .13)) + time * 1.4) * .6 + vec2(.21,-.12) * cos(dot(p, vec2(.21, -.12)) + time * 2.) * .25 + vec2(.17,.29) * cos(dot(p, vec2(.17, .29)) + time * 2.3) * .16) * w * w;
  vec2 q = (p - uPond.xy) / uPond.z + .5; float foam = 0.;
  if (all(lessThan(abs(q - .5), vec2(.485)))) { float e = 1. / 512.; float t = uPond.z / 512.;
    s += vec2(texture(uPondTex, q + vec2(e,0)).x - texture(uPondTex, q - vec2(e,0)).x, texture(uPondTex, q + vec2(0,e)).x - texture(uPondTex, q - vec2(0,e)).x) / (2. * t) * .42;
    foam = texture(uPondTex, q).z; }
  if (uWeather.x > .01) { // Rings of rain drops.
    for (int i = 0; i < 2; i++) { vec2 g = p * (1.1 + float(i) * .9) + float(i) * 7.; vec2 id = floor(g), f = fract(g) - .5; float h = hash12(id); float t = fract(time * 1.3 + h * 9.); vec2 off = (vec2(hash12(id + 3.), hash12(id + 7.)) - .5) * .5; float d = length(f - off); s += normalize(f - off + 1e-4) * sin((d - t * .5) * 42.) * smoothstep(.09, 0., abs(d - t * .5)) * (1. - t) * .4 * uWeather.x * exp(-far * .035); } }
  vec3 n = normalize(vec3(-s.x, 1., -s.y)); if (dot(n, v) < .02) n = normalize(n + v * (.02 - dot(n, v)));
  float mine = farOf(gl_FragCoord.z);
  vec2 ru = uv + n.xz * .06 / (1. + far * .03); float bd = farOf(texture(uDepth, ru).x); if (bd < mine) { ru = uv; bd = farOf(texture(uDepth, uv).x); }
  float deep = min((bd - mine), 60.); vec3 under = texture(uBehind, ru).rgb;
  float s2 = max(dot(-v, uSun.xyz), 0.); vec3 body = uSea.rgb * (around(vec3(0, 1, 0), 6.) * 1.4 + uSunColor.rgb * .05 * max(uSun.y + .1, 0.)) + uSea.rgb * uSunColor.rgb * pow(s2, 3.) * .06;
  vec3 look = mix(body, under, exp(-deep * vec3(.52, .22, .19)));
  vec2 mv = uv + vec2(n.x, n.z * .8) * vec2(.16, .22) / (1. + far * .006); mv = clamp(mv, .002, .998);
  vec3 mirror = textureLod(uMirrorTex, mv, clamp(1. + w * 1.5 - far * .01, 0., 3.)).rgb;
  float nv = max(dot(n, v), 0.); float fres = .02 + .98 * pow(1. - nv, 5.); fres = mix(fres, .62, smoothstep(80., 420., far) * .4);
  vec3 col = mix(look, mirror, fres);
  float shade = shadowAt(vPos + vec3(0, .1, 0), ign(gl_FragCoord.xy)); vec3 h = normalize(uSun.xyz + v);
  float a2 = mix(.05, .16, smoothstep(0., 260., far)) + w * .04; col += uSunColor.rgb * shade * ggx(max(dot(n, h), 0.), a2) * .022 * (.02 + .98 * pow(1. - max(dot(h, v), 0.), 5.)) * 9.;
  for (int i = 0; i < uLights; i++) { vec3 d = uLightAt[i].xyz - vPos; float l = length(d); if (l > uLightAt[i].w) continue; d /= l; float f = 1. - l / uLightAt[i].w; f *= f; vec3 hh = normalize(d + v);
    col += uLightColor[i].rgb * f * (ggx(max(dot(n, hh), 0.), .09) * .03 + uSea.rgb * 1.6 * max(d.y, 0.) / (1. + l * l * .1)); }
  float shore = smoothstep(1.1, 0., deep - abs(sin(time * .8 + p.x * .3)) * .25) * .6; float caps = smoothstep(.55, 1., w) * smoothstep(1.06, 1.24, a.x + b.x * .35);
  float froth = clamp(foam * .9 + shore * .6 + caps * .75, 0., 1.); float net = texture(uWave, p * .33 + s * .4 + time * .008).x + texture(uWave, p.yx * .83 - time * .013).x * .6 - 1.2;
  float white = smoothstep(0., .6, net * 4. + froth * 1.55 - 1.) * smoothstep(.02, .25, froth) * .75;
  col = mix(col, (around(vec3(0, 1, 0), 6.) * .9 + uSunColor.rgb * .14 * shade * (max(uSun.y, 0.) + .25)) * .8, white);
  o = vec4(min(haze(col, uEye.xyz, vPos), vec3(60.)), 1.);
}`;

// The ripples: x height, y height before, z foam. The picture moves along with the ship.
export const POND_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uFrom; uniform vec2 uMove; uniform float uKeep;
void main(){ vec2 e = vec2(1. / 512., 0.), q = uv + uMove; if (any(greaterThan(abs(q - .5), vec2(.496)))) { o = vec4(0.); return; }
  vec4 c = texture(uFrom, q); float around = texture(uFrom, q + e.xy).x + texture(uFrom, q - e.xy).x + texture(uFrom, q + e.yx).x + texture(uFrom, q - e.yx).x;
  float next = (around * .5 - c.y) * .988; float spread = (texture(uFrom, q + e.xy * 1.5).z + texture(uFrom, q - e.xy * 1.5).z + texture(uFrom, q + e.yx * 1.5).z + texture(uFrom, q - e.yx * 1.5).z) * .25;
  o = vec4(clamp(next, -2., 2.), c.x, max(0., mix(c.z, spread, .16) * .984 - .0014), 1.); }`;
export const DROP_VS = `
layout(location=0) in vec4 aDrop; out vec2 vAt; flat out float vMuch;
void main(){ vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vAt = c; vMuch = aDrop.w; vec2 p = (aDrop.xy - uPond.xy + c * aDrop.z) / uPond.z * 2.; gl_Position = vec4(p, 0., 1.); }`;
export const DROP_FS = `
in vec2 vAt; flat in float vMuch; out vec4 o; void main(){ float r = max(0., 1. - dot(vAt, vAt)); r *= r; o = vec4(-r * vMuch * .5, 0., r * abs(vMuch) * .55, 0.); }`;

export const SPARK_VS = `
layout(location=0) in vec4 aAt; layout(location=1) in vec4 aColor; out vec2 vAt; flat out vec4 vColor; out float vFar;
void main(){ vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; vAt = c; vColor = aColor; vec4 p = uView * vec4(aAt.xyz, 1.); vFar = -p.z; p.xy += c * aAt.w; gl_Position = uProj * p; }`;
export const SPARK_FS = `
in vec2 vAt; flat in vec4 vColor; in float vFar; out vec4 o; uniform sampler2D uDepth; uniform vec2 uClip;
void main(){ float r = max(0., 1. - length(vAt)); float d = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).x; float back = uClip.x * uClip.y / (uClip.y - d * (uClip.y - uClip.x));
  float soft = clamp((back - vFar) * 1.2, 0., 1.) * smoothstep(.2, 1.5, vFar); r = r * r * (1. + r * 1.4); o = vColor * r * soft * vec4(vec3(exp(-vFar * .0035)), 1.); }`;
export const BEAM_VS = `
layout(location=0) in vec4 aFrom; layout(location=1) in vec4 aTo; layout(location=2) in vec2 aRest; out vec2 vAt; flat out vec3 vColor; out float vFar;
void main(){ vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); vec3 a = aFrom.xyz, b = vec3(aFrom.w, aTo.xy), p = mix(a, b, c.y); vec3 side = normalize(cross(b - a, uEye.xyz - p) + 1e-5); vAt = vec2(c.x * 2. - 1., c.y); vColor = vec3(aTo.w, aRest);
  p += side * vAt.x * aTo.z; vec4 q = uView * vec4(p, 1.); vFar = -q.z; gl_Position = uProj * q; }`;
export const BEAM_FS = `
in vec2 vAt; flat in vec3 vColor; in float vFar; out vec4 o; void main(){ float r = 1. - abs(vAt.x); o = vec4(vColor * (r * r * .6 + pow(r, 8.) * 1.6) * (1. - vAt.y * vAt.y) * exp(-vFar * .002), 0.); }`;
export const RAIN_VS = `
out float vMuch; void main(){ float i = float(gl_InstanceID); vec3 r = vec3(hash12(vec2(i, 1.)), hash12(vec2(i, 5.)), hash12(vec2(i, 9.))); vec3 box = vec3(46., 26., 46.);
  vec3 p = r * box; p.y -= time * (26. + r.x * 8.); p.x += time * 3.; p = mod(p - uEye.xyz, box) - box * .5; p += uEye.xyz; vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec3 d = vec3(-.1, 1., 0.); vec3 side = normalize(cross(d, uEye.xyz - p)); float far = length(uEye.xyz - p); p += d * c.y * .75 + side * (c.x - .5) * (.012 + far * .0011); vMuch = smoothstep(23., 6., far) * smoothstep(.6, 2.5, far) * step(p.y, 1000.) * step(0., p.y); gl_Position = uProj * uView * vec4(p, 1.); }`;
export const RAIN_FS = `in float vMuch; out vec4 o; uniform sampler2D uPanorama; void main(){ vec3 c = textureLod(uPanorama, vec2(.5, .7), 7.).rgb + uSunColor.rgb * .02 + uWeather.y * .5; o = vec4(c * vMuch * .28 * uWeather.x, 0.); }`;

export const FULL_VS = `out vec2 uv; void main(){ uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.); gl_Position = vec4(uv * 2. - 1., 0., 1.); }`;

const WHERE = `
uniform sampler2D uDepth; uniform vec2 uClip;
vec3 worldAt(vec2 uv, float d){ vec4 p = uInv * vec4(uv * 2. - 1., d * 2. - 1., 1.); return p.xyz / p.w; }
float farOf(float d){ return uClip.x * uClip.y / (uClip.y - d * (uClip.y - uClip.x)); }
`;
export const CORNERS_FS = `
in vec2 uv; out vec4 o; ${WHERE}
void main(){ float d = texture(uDepth, uv).x; if (d >= 1.) { o = vec4(1.); return; } vec3 p = worldAt(uv, d); vec2 t = 1. / vec2(textureSize(uDepth, 0)) * 2.;
  vec3 r = worldAt(uv + vec2(t.x, 0), texture(uDepth, uv + vec2(t.x, 0)).x) - p, l = p - worldAt(uv - vec2(t.x, 0), texture(uDepth, uv - vec2(t.x, 0)).x), u = worldAt(uv + vec2(0, t.y), texture(uDepth, uv + vec2(0, t.y)).x) - p, b = p - worldAt(uv - vec2(0, t.y), texture(uDepth, uv - vec2(0, t.y)).x);
  vec3 n = normalize(cross(dot(r, r) < dot(l, l) ? r : l, dot(u, u) < dot(b, b) ? u : b)); float far = farOf(d), sum = 0., turn = ign(gl_FragCoord.xy) * 6.283;
  for (int i = 0; i < 12; i++) { float k = (float(i) + .5) / 12.; float a = turn + float(i) * 2.4; float reach = 1.9 * k; vec2 q = uv + vec2(cos(a) * uProj[0][0], sin(a) * uProj[1][1]) * reach / far * .5;
    vec3 s = worldAt(q, texture(uDepth, q).x) - p; float l2 = length(s); sum += max(0., dot(s / max(l2, 1e-3), n) - .12) * smoothstep(3.6, .6, l2); }
  o = vec4(clamp(1. - sum / 12. * 2.1, 0., 1.), far, 0., 1.); }`;
/** The opaque things with darker corners, and their depth, under the water that is drawn next. */
export const UNDER_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uColor, uCorners; ${WHERE}
void main(){ float d = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).x; gl_FragDepth = d; vec3 c = texelFetch(uColor, ivec2(gl_FragCoord.xy), 0).rgb; float far = farOf(d), sum = 0., all = 0.; vec2 t = 1. / vec2(textureSize(uCorners, 0));
  if (d < 1.) { for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 s = texture(uCorners, uv + vec2(x, y) * t * 1.3).xy; float w = exp(-abs(s.y - far) * 1.5) + 1e-4; sum += s.x * w; all += w; } c *= mix(1., sum / all, exp(-far * .004)); }
  o = vec4(c, 1.); }`;
export const RAYS_FS = `
in vec2 uv; out vec4 o; ${WHERE}
void main(){ vec3 p = worldAt(uv, texture(uDepth, uv).x); vec3 d = p - uEye.xyz; float far = length(d); d /= far; far = min(far, 190.); const int N = 30; float turn = ign(gl_FragCoord.xy); float s = dot(d, uSun.xyz);
  float g = .6; float phase = (1. - g * g) / pow(1. + g * g - 2. * g * s, 1.5) * .08 + .018; float sum = 0.; float step_ = far / float(N);
  for (int i = 0; i < N; i++) { float t = (float(i) + turn) / float(N); t = t * t; float w = 2. * sqrt(t) ; vec3 q = uEye.xyz + d * far * t; float thick = exp(-max(q.y, 0.) * .045) * (.65 + texture(uStone, q.xz * .006 + vec2(time * .004, q.y * .01)).x * 1.5); sum += shadowOnce(q) * thick * w * step_; }
  vec3 c = uSunColor.rgb * phase * sum * mix(.0006, .014, uHorizon.w);
  for (int i = 0; i < uLights; i++) { vec3 l = uLightAt[i].xyz - uEye.xyz; float b = clamp(dot(l, d), 0., far); float m = length(l - d * b); float r = uLightAt[i].w * .5; c += uLightColor[i].rgb * .014 * uHorizon.w * smoothstep(r, 0., m) / (1. + m * .9); }
  o = vec4(c, farOf(texture(uDepth, uv).x)); }`;
export const SOFTEN_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uFrom; uniform vec2 uWay;
void main(){ vec4 c = texture(uFrom, uv); vec3 sum = vec3(0.); float all = 0.; for (int i = -4; i <= 4; i++) { vec4 s = texture(uFrom, uv + uWay * float(i)); float w = exp(-float(i * i) * .1 - abs(s.w - c.w) / (1. + c.w * .06)); sum += s.rgb * w; all += w; } o = vec4(sum / all, c.w); }`;
export const DOWN_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uFrom; uniform float uFirst;
vec3 s(vec2 p){ vec3 c = texture(uFrom, p).rgb; if (uFirst > .5) { c = min(c, vec3(40.)); c /= 1. + max(c.r, max(c.g, c.b)) * .06; } return c; }
void main(){ vec2 t = 1. / vec2(textureSize(uFrom, 0)); vec3 c = s(uv) * .125; c += (s(uv + t * vec2(-1,-1)) + s(uv + t * vec2(1,-1)) + s(uv + t * vec2(-1,1)) + s(uv + t * vec2(1,1))) * .125;
  c += (s(uv + t * vec2(-2,0)) + s(uv + t * vec2(2,0)) + s(uv + t * vec2(0,-2)) + s(uv + t * vec2(0,2))) * .0625; c += (s(uv + t * vec2(-2,-2)) + s(uv + t * vec2(2,-2)) + s(uv + t * vec2(-2,2)) + s(uv + t * vec2(2,2))) * .03125; o = vec4(c, 1.); }`;
export const UP_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uFrom; void main(){ vec2 t = 1. / vec2(textureSize(uFrom, 0)); vec3 c = vec3(0.); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += texture(uFrom, uv + vec2(x, y) * t).rgb * (x == 0 ? 2. : 1.) * (y == 0 ? 2. : 1.); o = vec4(c / 16., 1.); }`;
export const LAST_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uColor, uBloom, uRays;
vec3 film(vec3 c){ // ACES as fitted by Stephen Hill
  c = mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777) * c; c = (c * (c + .0245786) - .000090537) / (c * (.983729 * c + .432951) + .238081);
  return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602) * c, 0., 1.); }
vec3 raw(vec2 p){ vec2 d = p - .5; float k = .0016 * dot(d, d) * 4.; return vec3(texture(uColor, p + d * k).r, texture(uColor, p).g, texture(uColor, p - d * k).b); }
void main(){ vec2 d = uv - .5; vec3 c = raw(uv); float rush = uWeather.w * smoothstep(.12, .6, length(d));
  if (rush > .01) { for (int i = 1; i < 7; i++) c += texture(uColor, uv - d * rush * .022 * (float(i) + ign(gl_FragCoord.xy))).rgb; c /= 7.; }
  c += texture(uRays, uv).rgb; vec3 b = texture(uBloom, uv).rgb; c = mix(c, b, .055) + b * .02;
  c *= 1. - dot(d, d) * .75; float grey = dot(c, vec3(.2126, .7152, .0722)); c = mix(vec3(grey), c, 1.16); c = film(c * uPond.w);
  c = pow(c, vec3(1. / 2.2)); c = mix(c, c * c * (3. - 2. * c), .28); c += (hash12(gl_FragCoord.xy + fract(time) * 91.) - .5) * .022; o = vec4(c, dot(c, vec3(.299, .587, .114))); }`;
export const EDGES_FS = `
in vec2 uv; out vec4 o; uniform sampler2D uColor;
void main(){ vec2 t = 1. / vec2(textureSize(uColor, 0)); vec4 m = texture(uColor, uv); float a = textureOffset(uColor, uv, ivec2(-1,-1)).a, b = textureOffset(uColor, uv, ivec2(1,-1)).a, c = textureOffset(uColor, uv, ivec2(-1,1)).a, d = textureOffset(uColor, uv, ivec2(1,1)).a;
  float low = min(m.a, min(min(a,b),min(c,d))), high = max(m.a, max(max(a,b),max(c,d))); if (high - low < .06) { o = vec4(m.rgb, 1.); return; }
  vec2 way = vec2(-((a + b) - (c + d)), (a + c) - (b + d)); float cut = max((a + b + c + d) * .03, .008); way = clamp(way / (min(abs(way.x), abs(way.y)) + cut), -8., 8.) * t;
  vec3 p = .5 * (texture(uColor, uv + way * (1./3. - .5)).rgb + texture(uColor, uv + way * (2./3. - .5)).rgb); vec4 q = vec4(p, 0.) * .5 + .25 * (texture(uColor, uv - way * .5) + texture(uColor, uv + way * .5)); float l = dot(q.rgb, vec3(.299,.587,.114)); o = vec4(l < low || l > high ? p : q.rgb, 1.); }`;
