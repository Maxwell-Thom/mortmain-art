// Mortmain Real-Time WebGL2 3D Gaussian Splat Studio & Occultist Dressing Room
// Zero external dependencies. Ports the page's EWA splat, its ramp shading and THE INK (the game's finish, ART-023: the resolve to
// art pixels, the line, the clean pass; art/trials/live_three/src/render.js, art/pipeline/EXPORT.md part 3), seen by default from
// the game's camera at the hero's play size. The painterly finish and the free orbit ("Inspect") are kept for comparison.

(function () {
  'use strict';

  const STEX_W = 2048;

  // -------------------------------------------------------------------------
  // Math utilities (quaternions, vectors, camera matrices)
  // -------------------------------------------------------------------------
  function v3Norm(a) {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }
  function v3Sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function v3Cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }
  function v3Dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  function m4LookAt(eye, target) {
    const z = v3Norm(v3Sub(eye, target));
    const up = Math.abs(z[1]) > 0.995 ? [0, 0, -1] : [0, 1, 0];
    const x = v3Norm(v3Cross(up, z));
    const y = v3Cross(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -v3Dot(x, eye), -v3Dot(y, eye), -v3Dot(z, eye), 1,
    ]);
  }

  function m4Persp(fovDeg, aspect, near, far) {
    const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function qSlerpInto(out, outOff, ax, ay, az, aw, bx, by, bz, bw, t) {
    let dot = ax * bx + ay * by + az * bz + aw * bw;
    if (dot < 0) { dot = -dot; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    let x, y, z, w;
    if (dot > 0.9995) {
      x = ax + (bx - ax) * t;
      y = ay + (by - ay) * t;
      z = az + (bz - az) * t;
      w = aw + (bw - aw) * t;
    } else {
      const th = Math.acos(Math.min(1, Math.max(-1, dot)));
      const s = Math.sin(th);
      const w0 = Math.sin((1 - t) * th) / s;
      const w1 = Math.sin(t * th) / s;
      x = ax * w0 + bx * w1;
      y = ay * w0 + by * w1;
      z = az * w0 + bz * w1;
      w = aw * w0 + bw * w1;
    }
    const il = 1 / (Math.hypot(x, y, z, w) || 1);
    out[outOff + 0] = x * il;
    out[outOff + 1] = y * il;
    out[outOff + 2] = z * il;
    out[outOff + 3] = w * il;
  }

  // -------------------------------------------------------------------------
  // MMS3 Binary Parser
  // -------------------------------------------------------------------------
  const ARRAY_CTORS = {
    Float32Array, Uint32Array, Int32Array, Uint16Array, Int16Array, Uint8Array, Float64Array,
  };

  function parseMMS3(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length < 12 || bytes[0] !== 0x4d || bytes[1] !== 0x4d || bytes[2] !== 0x53 || bytes[3] !== 0x33) {
      throw new Error('Invalid MMS3 3D splat payload');
    }
    const dv = new DataView(arrayBuffer);
    const hLen = dv.getUint32(4, true);
    const hStr = new TextDecoder().decode(bytes.subarray(8, 8 + hLen)).trim();
    const header = JSON.parse(hStr);
    const base = 8 + hLen;
    const buffers = {};
    for (const entry of (header.buffers || [])) {
      const Ctor = ARRAY_CTORS[entry.type];
      if (!Ctor) throw new Error('Unsupported MMS3 buffer type: ' + entry.type);
      buffers[entry.name] = new Ctor(arrayBuffer, base + entry.off, entry.n);
    }
    return { header, buffers };
  }

  function parseMMB3(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length < 12 || bytes[0] !== 0x4d || bytes[1] !== 0x4d || bytes[2] !== 0x42 || bytes[3] !== 0x33) {
      throw new Error('Invalid MMB3 bone track payload');
    }
    const dv = new DataView(arrayBuffer);
    const hLen = dv.getUint32(4, true);
    const hStr = new TextDecoder().decode(bytes.subarray(8, 8 + hLen)).trim();
    const header = JSON.parse(hStr);
    const base = 8 + hLen;
    const buffers = {};
    for (const entry of (header.buffers || [])) {
      const Ctor = ARRAY_CTORS[entry.type];
      if (!Ctor) throw new Error('Unsupported MMB3 buffer type: ' + entry.type);
      buffers[entry.name] = new Ctor(arrayBuffer, base + entry.off, entry.n);
    }
    return { header, buffers };
  }

  // -------------------------------------------------------------------------
  // WebGL2 Shaders (Exact Mortmain EWA 3D Gaussian Splats + Obsidian Stage)
  // Every vertex/fragment pair declares matching default precision qualifiers
  // (`precision highp float; precision highp int;`) and explicit `highp` on
  // shared uniforms (`uPass`, `uRad`) so WebGL2 linking succeeds on all GPUs.
  // -------------------------------------------------------------------------
  // THE SPLAT, ported from the page (art/trials/live_three/src/render.js SPLAT_VS / SPLAT_FS: the source of truth of the finish,
  // art/pipeline/EXPORT.md part 3; the gate's CPU twin, raster.mjs drawSplats + the painter's finishStroke, mirrors the same lines).
  // One figure an instance here: no colouring rows (row 0), no point lights, no dissolve; the game light rig or the figure's.
  // uPass: 0 painterly opaque, 1 painterly blended (to the canvas); 2 ink opaque (the 2x picture, with the figure target), 3 ink
  // blended (the 2x picture: the ground shadow and the additive marks, never the figures' alpha or number).
  // uInk: the ink's keys (each lit mark the nearest key of its ramp: EXPORT.md part 3, 2); 0 the painterly ramp, between keys.
  const BODY_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) in int aSplatIdx;

uniform sampler2D uSplat;
uniform sampler2D uPal;
uniform mat4 uV, uPr;
uniform vec2 uVP;
uniform vec3 uEye;
uniform vec4 uBoneQ[64];
uniform vec4 uBoneT[64];
uniform vec3 uAnchor;
uniform highp int uRoleShadow, uRoleMagic, uLevers;
uniform highp int uPass;
uniform float uInk, uSplatScale, uLightLevel, uTime, uZ0, uZR, uCommon;
uniform vec3 uKD, uKC, uSky, uGnd, uRim, uMagicCol;
uniform vec3 uTints[16];

out vec2 vUV;
flat out vec4 vC;
flat out vec2 vS;
flat out float vTip;
flat out float vAdd;
flat out vec3 vRamp;
flat out float vZ;
flat out float vPart;
flat out vec3 vTint;

ivec2 tc(int i, int w) { return ivec2(i % w, i / w); }

vec3 qrot(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

vec4 qmul(vec4 a, vec4 b) {
  return vec4(
    a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz),
    a.w * b.w - dot(a.xyz, b.xyz)
  );
}

float hsh(uint x) {
  x ^= x >> 16; x *= 0x7feb352du;
  x ^= x >> 15; x *= 0x846ca68bu;
  x ^= x >> 16;
  return float(x) / 4294967295.0;
}

// the palette texture: row 0 the roles' flat colours, rows 1..5 the five keys of each role's ramp (the page's row 0 colouring)
vec3 rampAt(int role, float t) {
  t = clamp(t, 0.0, 1.0) * 4.0;
  if (uInk > 0.5) return texelFetch(uPal, ivec2(role, 1 + int(floor(t + 0.5))), 0).rgb;
  int k = min(int(floor(t)), 3);
  float f = t - float(k);
  return mix(texelFetch(uPal, ivec2(role, 1 + k), 0).rgb, texelFetch(uPal, ivec2(role, 2 + k), 0).rgb, f);
}

// render.js shade (round two's light), for what is not on a ramp; no point lights, no posterising (the page's uPost 0)
vec3 shadeOld(vec3 base, vec3 N, vec3 V, float ao, bool satin) {
  float ndl = dot(N, uKD);
  float kd = max(0.0, (ndl + 0.3) / 1.3);
  float aoS = mix(0.55, 1.0, ao);
  vec3 c = base * uKC * kd * aoS;
  vec3 hemi = mix(uGnd, uSky, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  c += base * hemi * ao;
  float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
  c += (base * 0.6 + 0.04) * uRim * rim * aoS;
  if (satin) { vec3 h = normalize(uKD + V); c += uKC * pow(max(dot(N, h), 0.0), 20.0) * 0.22 * aoS; }
  return c;
}

// render.js shadeR line for line (the enhanced shading: a step on the mark's own ramp chosen by a light value); no point lights
vec3 shadeR(int role, float bri, float wrm, vec3 N, vec3 V, float ao, int mat, int lv, float seed, out float vOut) {
  float keyL = dot(uKC, vec3(0.3, 0.55, 0.15)) / 0.69;
  float ndl = dot(N, uKD), wrap = mat == 1 ? 0.15 : mat == 2 ? 0.3 : mat == 3 ? 0.45 : 0.28;
  float kd = max(0.0, (ndl + wrap) / (1.0 + wrap));
  float aoT = (lv & 8) != 0 ? ao : mix(0.55, 1.0, ao);
  float v = aoT * (0.13 + 0.15 * (0.5 + 0.5 * N.y)) + 0.5 * kd * keyL * mix(0.55, 1.0, aoT);
  v += bri * (uInk > 0.5 ? 0.45 : 0.55) + (seed - 0.5) * (uInk > 0.5 ? 0.04 : mat == 1 || mat == 3 ? 0.05 : 0.07) * ((lv & 1024) != 0 ? (uInk > 0.5 ? 0.0 : 0.3) : 1.0);
  float lift = 0.0;
  if ((lv & 2048) != 0) { lift = min(lift * 0.5, 0.15); v += 0.1 * smoothstep(0.45, 0.9, N.y) - 0.2 * (1.0 - smoothstep(0.08, 0.45, abs(dot(N, V)))); }
  v += lift;
  float fres = 1.0 - clamp(dot(N, V), 0.0, 1.0), rim = (lv & 8) != 0 ? pow(fres, 2.5) * smoothstep(-0.2, 0.6, N.y + 0.25) : 0.0;
  v += rim * 0.3;
  if (mat == 1) { float g = max(dot(N, normalize(uKD + V)), 0.0); v += (g > 0.96 ? 0.5 : g > 0.88 ? 0.16 : 0.0) * aoT; }
  vec3 c = rampAt(role, v); vOut = v;
  if (uInk < 0.5) {
    c *= vec3(1.0 + wrm * 0.5, 1.0, 1.0 - wrm * 0.5);
    c += uRim * rim * 0.6 * (c + 0.05);
    if (mat == 3) c += vec3(0.05, 0.012, 0.006) * smoothstep(-0.3, 0.1, ndl) * (1.0 - smoothstep(0.1, 0.5, ndl));
  }
  return c;
}

vec3 tonemap(vec3 x) {
  x = max(x, 0.0);
  vec3 y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  y = mix(y, vec3(dot(y, vec3(0.3, 0.55, 0.15))), 0.12);
  return pow(clamp(y, 0.0, 1.0), vec3(1.0 / 2.2));
}

void cull() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  vUV = vec2(0.0);
  vC = vec4(0.0);
  vS = vec2(0.0);
  vTip = 0.0;
  vAdd = 0.0;
  vRamp = vec3(-1.0);
  vZ = 0.0;
  vPart = 0.0;
  vTint = vec3(1.0);
}

void main() {
  int s = aSplatIdx;
  vec4 t0 = texelFetch(uSplat, tc(s * 4 + 0, ${STEX_W}), 0);
  vec4 t1 = texelFetch(uSplat, tc(s * 4 + 1, ${STEX_W}), 0);
  vec4 t2 = texelFetch(uSplat, tc(s * 4 + 2, ${STEX_W}), 0);
  vec4 t3 = texelFetch(uSplat, tc(s * 4 + 3, ${STEX_W}), 0);

  int part = clamp(int(t0.w + 0.5), 0, 63);
  vec4 xq = uBoneQ[part];
  vec4 xt = uBoneT[part];
  if (xt.w <= 0.0) { cull(); return; }

  int role = int(t2.w + 0.5);
  float bri = (mod(t3.x, 256.0) - 128.0) / 127.0;
  float wrm = (floor(t3.x / 256.0) - 128.0) / 127.0;
  float emi = mod(t3.y, 256.0) / 255.0;
  float ao  = mod(floor(t3.y / 256.0), 256.0) / 255.0;
  float aob = floor(t3.y / 65536.0) / 255.0;
  float op  = mod(t3.z, 256.0) / 255.0;
  int fl    = int(floor(t3.z / 256.0) + 0.5);
  int tintI = int(t3.w + 0.5);
  // (round 6d) THE PAGE'S GROUND SHADOW: its own set, painted with levers 0 (the page: enhance.js:41-46 paintLv; world.js:132,
  // hero.js:102-104), so not on a ramp but lit by round two's shade() and tonemapped (render.js:185, 194, 231), no tip, no lever 1, no
  // step-back; drawn after the figures, blended, colour only (pass 3; ways.js:493, 531)
  int lv    = role == uRoleShadow ? 0 : uLevers;
  int mat   = (fl >> 13) & 3;
  float seed = hsh(uint(s) * 2654435761u + 7u);

  vec3 lp = t0.xyz * xt.w;
  vec3 P = qrot(xq, lp) + xt.xyz;
  vec4 q = qmul(xq, t1);

  // a ground shadow stays on the ground under its body (raster.mjs drawSplats: it follows the root, never turns with it)
  if (role == uRoleShadow) {
    vec3 c = qrot(xq, uAnchor);
    P = vec3(lp.x + c.x + xt.x - uAnchor.x, max(0.004, lp.y), lp.z + c.z + xt.z - uAnchor.z);
    q = t1;
  }

  vec3 sc = t2.xyz * xt.w * ((fl & 256) != 0 ? 1.0 : uSplatScale);
  float am = op;
  if ((fl & 16) != 0) { float f = 0.55 + 0.45 * sin(uTime * (2.0 + seed * 5.0) + seed * 60.0); am *= f; emi *= f; }

  vec3 N = qrot(q, vec3(0.0, 0.0, 1.0));
  vec3 V = normalize(uEye - P);
  bool flipped = (fl & 1) != 0 && dot(N, V) < 0.0;
  if (flipped) { N = -N; ao = aob; }
  bool opaquePass = uPass == 0 || uPass == 2;
  if ((fl & (1 | 512)) == 0 && dot(N, V) < -0.3 && (!opaquePass || lv != 0)) { cull(); return; }   // the back of a closed form
  if (flipped && lv != 0) P -= V * 0.012;   // a sheet seen from behind steps back a centimetre (render.js)
  if ((fl & 4096) != 0) { am *= smoothstep(0.3, 0.85, 1.0 - abs(dot(N, V))); if (am < 0.02) { cull(); return; } }

  // colour
  vec3 base = texelFetch(uPal, ivec2(role, 0), 0).rgb;
  if (role == uRoleMagic) base = uMagicCol;
  bool rampLit = (lv & 4) != 0 && role != uRoleMagic && (fl & 1024) == 0 && emi <= 0.45;
  vRamp = vec3(-1.0);
  // (the viewer's own dye of a display wearable's material, the gate's instance tint: raster.mjs materialTints; 1 for everything else)
  vTint = (tintI > 0 && tintI <= 16) ? uTints[tintI - 1] : vec3(1.0);
  vec3 col;
  if (rampLit) {
    float vv;
    col = shadeR(role, bri, wrm, N, V, ao, mat, lv, seed, vv) * vTint;
    base *= 1.0 + bri;
    vRamp = vec3(float(role), float(((lv & 1024) != 0 ? 16 : 0) + ((lv & 2048) != 0 ? 32 : 0)), vv);   // (rest +16; the horde's reading +32)
  } else {
    base *= 1.0 + bri;
    base *= vec3(1.0 + wrm, 1.0, 1.0 - wrm) * vTint;
    col = ((fl & 1024) != 0 || emi > 0.45) ? base * 0.1 : shadeOld(base, N, V, ao, (fl & 2) != 0);   // what glows is not also lit
  }
  col += base * emi * (lv != 0 ? 1.25 : 2.2) * uLightLevel;   // what glows keeps its colour (the hero's light track dims it)

  // covariance -> screen (EWA)
  vec4 vp = uV * vec4(P, 1.0);
  float tz = -vp.z;
  if (tz < 0.05) { cull(); return; }
  float sx = uPr[0][0] * uVP.x * 0.5;
  float sy = uPr[1][1] * uVP.y * 0.5;
  vec3 sg = max(sc * 0.3, vec3(1e-6));
  if ((lv & 1) != 0 && (fl & (256 | 2048)) == 0) sg.xy *= mix(0.5, 1.0, smoothstep(0.0, 0.3, abs(dot(N, V))));   // (lever 1) edge-on marks shorter
  vec4 qn = q / max(length(q), 1e-6);
  mat3 R = mat3(qrot(qn, vec3(1.0, 0.0, 0.0)), qrot(qn, vec3(0.0, 1.0, 0.0)), qrot(qn, vec3(0.0, 0.0, 1.0)));
  mat3 W = mat3(uV);
  mat3 J = mat3(
    sx / tz, 0.0, 0.0,
    0.0, sy / tz, 0.0,
    sx * vp.x / (tz * tz), sy * vp.y / (tz * tz), 0.0
  );
  mat3 T = J * W * R;
  vec3 c0 = T[0] * sg.x, c1 = T[1] * sg.y, c2 = T[2] * sg.z;
  float a = c0.x * c0.x + c1.x * c1.x + c2.x * c2.x;
  float b = c0.x * c0.y + c1.x * c1.y + c2.x * c2.y;
  float c = c0.y * c0.y + c1.y * c1.y + c2.y * c2.y;
  float det0 = a * c - b * b;
  float dil = 0.3;
  a += dil; c += dil;
  float det1 = a * c - b * b;
  // (a small mark is thinned by its dilation: never in the ink, never an enhanced mark drawn opaque)
  if ((fl & (256 | 2048)) == 0 && uPass == 1) am *= sqrt(clamp(det0 / max(det1, 1e-6), 0.0, 1.0));
  float mid = 0.5 * (a + c);
  float rad = sqrt(max(0.25 * (a - c) * (a - c) + b * b, 0.0));
  float l1 = mid + rad, l2 = max(mid - rad, 0.05);
  vec2 v1 = abs(b) > 1e-7 ? normalize(vec2(b, l1 - a)) : (a >= c ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 v2 = vec2(-v1.y, v1.x);
  float r1 = min(2.0 * sqrt(l1), 1500.0);
  float r2 = min(2.0 * sqrt(l2), 1500.0);

  vec2 cr = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, float(gl_VertexID >> 1) * 2.0 - 1.0);
  vec2 off = cr.x * r1 * v1 + cr.y * r2 * v2;
  vec4 clip = uPr * vp;
  clip.xy += off / (uVP * 0.5) * clip.w;
  gl_Position = clip;
  vUV = cr * 2.0;
  vec3 outc = rampLit ? pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)) : tonemap(col);
  vC = vec4(outc, am);
  vS = vec2(seed, (fl & 4096) != 0 ? 3.0 : (fl & 256) != 0 ? 1.0 : (fl & 2048) != 0 ? 2.0 : 0.0);
  vTip = (lv & 16) != 0 ? float(mat + 1) : 0.0;
  vAdd = ((fl & 4) != 0) ? 1.0 : 0.0;
  vZ = clamp((tz - uZ0) / uZR, 0.0, 1.0);                       // the mark's depth in a 7 m window round the target (the ink's contours)
  vPart = float(part) + 100.0 + (uCommon > 0.5 ? 0.0 : 1000.0);   // its part; value step 0 (+100); +1000: not a common (EXPORT.md part 3, 2)
}
`;

  const BODY_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUV;
flat in vec4 vC;
flat in vec2 vS;
flat in float vTip;
flat in float vAdd;
flat in vec3 vRamp;
flat in float vZ;
flat in float vPart;
flat in vec3 vTint;
uniform highp int uPass;
uniform sampler2D uPal;
uniform float uInk, uTone3, uFigId, uFloor;
layout(location = 0) out vec4 o;
#ifdef INK_MRT
layout(location = 1) out vec4 oId;   // (the ink: which figure, written only where a figure is drawn opaque)
#endif

// (lever 9) the ink's ordered dither: a 4 x 4 Bayer threshold of the ART pixel the sample falls in
float bayer4(ivec2 q) {
  int i = (q.x & 3) + ((q.y & 3) << 2);
  int B[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(B[i]) + 0.5) / 16.0;
}

void main() {
#ifdef INK_MRT
  oId = vec4(0.0);
#endif
  float m2 = dot(vUV, vUV);
  if (m2 > 4.0) discard;
  float a = vC.a;
  int md = int(vS.y + 0.5);
  if (md == 1 || md == 3) {
    a *= exp(-0.5 * m2) * 1.3;
  } else if (md == 2) {
    a *= 1.0 - smoothstep(3.0, 4.0, m2);
  } else {
    a *= 1.0 - smoothstep(2.4, 4.0, m2);
    a *= 0.93 + 0.07 * sin(vUV.y * 3.1 + vS.x * 61.0);
  }
  if (vTip > 0.5 && md == 0) {   // (lever 5) the brush's tip by material
    int tip = int(vTip + 0.5);
    float band = floor(vUV.y * 3.5 + vS.x * 7.0);
    float n1 = fract(sin(band * 12.9898 + vS.x * 78.233) * 43758.5453);
    if (tip == 1) {
      a *= mix((int(vRamp.y + 0.5) & 16) != 0 ? 0.95 : 0.84, 1.0, smoothstep(0.15, 0.6, n1));
      a *= 1.0 - smoothstep(1.3 + 0.5 * n1, 2.0, abs(vUV.x));
    } else if (tip == 2) {
      a = vC.a * step(m2, 3.0);
    } else if (tip == 3) {
      float sq = max(abs(vUV.x), abs(vUV.y) * 1.15) + 0.25 * n1 * step(1.2, abs(vUV.x * vUV.y));
      a = vC.a * (1.0 - smoothstep(1.45, 1.75, sq));
    } else {
      a *= 1.0 - smoothstep(1.6, 3.6, m2);
    }
  }
  a = min(a, 1.0);
  vec3 rgb = vC.rgb;
  // THE INK'S KEYS (render.js SPLAT_FS, the ink branch; EXPORT.md part 3, 2): a lit mark takes the nearest key of its ramp, dithered by
  // the art pixel only near a boundary (none at rest, none on the floor); one of the horde pulled toward key 2; a common takes its three
  // flat tones by part; THE FLOOR one key down (render.js uFloorStep, round five: "a clear step under the horde"; splat_assets.py PIXEL flo)
  if (uInk > 0.5 && vRamp.x >= 0.0 && uPass >= 2) {
    float t = clamp(vRamp.z, 0.0, 1.0) * 4.0;
    float th = bayer4(ivec2(gl_FragCoord.xy) / 2);
    int rw = int(vRamp.y + 0.5);
    bool rest = (rw & 16) != 0, horde = (rw & 32) != 0, floorK = uFloor > 0.5;
    if (horde) t = mix(t, 2.0, 0.3);
    int k = clamp(int(floor(t + 0.5 + (th - 0.5) * (rest || floorK ? 0.0 : 0.25))), 0, 4);
    if (floorK) k = max(0, k - 1);
    if (horde && uTone3 > 0.5 && vPart < 999.5) {
      int pt = int(mod(vPart, 100.0) + 0.5), st = int(floor(mod(vPart, 1000.0) / 100.0 + 0.01)) - 1;
      int bs = pt == 3 ? 3 : (pt == 1 || pt == 2) ? 2 : 1;
      k = clamp(bs + st, 0, 4);
    }
    rgb = pow(clamp(texelFetch(uPal, ivec2(int(vRamp.x + 0.5), 1 + k), 0).rgb * vTint, 0.0, 1.0), vec3(1.0 / 2.2));
  }
  if (uPass == 0 || uPass == 2) {
    if (a < 0.40) discard;
    if (uPass == 2) {
      o = vec4(rgb, 0.2 + 0.8 * vZ);   // (the 2x picture's alpha: 0 nothing, 0.2 to 1 a figure, its depth)
#ifdef INK_MRT
      int id = int(uFigId + 0.5);
      oId = vec4(float(id & 255), float((id >> 8) & 255), float((id >> 16) & 255), 255.0) / 255.0;
#endif
      return;
    }
    o = vec4(rgb, 1.0);
    return;
  }
  if (uPass != 3 && a < 0.008) discard;   // (pass 3, the ground shadow: the page's blended branch discards nothing, render.js:307)
  if (vAdd > 0.5) {
    o = vec4(rgb * a, 0.0);
  } else {
    o = vec4(rgb * a, a);
  }
}
`;

  // THE INK, after the figures (render.js RESOLVE_FS, CLEAN_FS, BLIT_FS; ways.js renderInkView; EXPORT.md part 3, 1): the 2x picture
  // resolved to the art grid, cleaned, and blitted with each art pixel a square of whole device pixels.
  const QUAD_VS = `#version 300 es
precision highp float;
precision highp int;

out vec2 vT;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vT = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

  // the view drawn at twice the art grid; each art pixel takes the colour most of its four samples agree on; a figure's pixel at
  // its silhouette, in front of something further back, or where it meets ANOTHER figure and is the nearer, takes THE LINE (round
  // five: one fixed ink dark, the hero in his own dark), on the full outline (cov >= 2); alpha 0.5 marks the line's pixels
  const RESOLVE_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vT;
uniform sampler2D uT, uId;
uniform float uInkK, uDz, uEdge, uEdgeK, uTone, uExt;
uniform vec3 uInkDark;
out vec4 o;

bool fig(vec4 s) { return s.a > 0.15; }
vec3 vote(vec4 a, vec4 b, vec4 c, vec4 d, bool figOnly) {
  vec4 S[4]; S[0] = a; S[1] = b; S[2] = c; S[3] = d; int best = -1, bn = 0;
  for (int i = 0; i < 4; i++) { if (figOnly && !fig(S[i])) continue; int n = 0;
    for (int j = 0; j < 4; j++) { if (figOnly && !fig(S[j])) continue; vec3 e = S[i].rgb - S[j].rgb; if (dot(e * vec3(0.3, 0.55, 0.15), e) < 0.0004) n++; }
    if (n > bn) { bn = n; best = i; } }
  return best < 0 ? a.rgb : S[best].rgb;
}
float depthOf(ivec2 b) { float z = 2.0; for (int k = 0; k < 4; k++) { vec4 s = texelFetch(uT, b + ivec2(k & 1, k >> 1), 0); if (fig(s)) z = min(z, s.a); } return z; }
// which figure the nearest of an art pixel's four samples belongs to (0: none)
float idOf(ivec2 b) { float z = 2.0, id = 0.0; for (int k = 0; k < 4; k++) { ivec2 q = b + ivec2(k & 1, k >> 1); vec4 s = texelFetch(uT, q, 0); if (fig(s) && s.a < z) { z = s.a; vec3 e = texelFetch(uId, q, 0).rgb * 255.0; id = floor(e.r + 0.5) + floor(e.g + 0.5) * 256.0 + floor(e.b + 0.5) * 65536.0; } } return id; }
// the ink's edge between things: the nearer of two figures takes the line (at one depth, the greater number)
bool thingEdge(ivec2 b, float z, float me) { if (uEdge < 0.5 || me < 0.5) return false;
  ivec2 N[4]; N[0] = b - ivec2(2, 0); N[1] = b + ivec2(2, 0); N[2] = b - ivec2(0, 2); N[3] = b + ivec2(0, 2);
  for (int k = 0; k < 4; k++) { float zn = depthOf(N[k]); if (zn > 1.5) continue; float idn = idOf(N[k]); if (idn < 0.5 || abs(idn - me) < 0.5) continue;
    if (zn > z + 0.002 || (abs(zn - z) <= 0.002 && me > idn)) return true; }
  return false; }
void main() {
  ivec2 a = ivec2(gl_FragCoord.xy), b = a * 2;
  vec4 s0 = texelFetch(uT, b, 0), s1 = texelFetch(uT, b + ivec2(1, 0), 0), s2 = texelFetch(uT, b + ivec2(0, 1), 0), s3 = texelFetch(uT, b + ivec2(1, 1), 0);
  float cov = float(fig(s0)) + float(fig(s1)) + float(fig(s2)) + float(fig(s3));
  vec3 back = vote(s0, s1, s2, s3, false);
  if (cov < 0.5) { o = vec4(back, 1.0); return; }
  vec3 body = vote(s0, s1, s2, s3, true);
  float z = depthOf(b), zl = depthOf(b - ivec2(2, 0)), zr = depthOf(b + ivec2(2, 0)), zd = depthOf(b - ivec2(0, 2)), zu = depthOf(b + ivec2(0, 2));
  float zfig = max(max(zl < 1.5 ? zl : 0.0, zr < 1.5 ? zr : 0.0), max(zd < 1.5 ? zd : 0.0, zu < 1.5 ? zu : 0.0));
  bool between = thingEdge(b, z, idOf(b)) || (uEdge > 0.5 && zfig > z + uDz);
  bool edge = cov < 3.5 || max(max(zl, zr), max(zd, zu)) > z + uDz || between;
  vec3 c = body;
  if (edge && uInkK > 0.0) {
    vec3 sh = body * 0.64; float l = dot(sh, vec3(0.3, 0.55, 0.15)); sh *= max(1.0, 0.12 / max(l, 0.001));
    vec3 under = cov < 3.5 ? back : body;
    c = mix(under, body * 0.35 + min(sh, vec3(1.0)) * 0.65, cov < 3.5 ? cov / 4.0 + 0.25 : 1.0);
    bool hero = idOf(b) > 8388607.5;
    vec3 line = hero ? body * 0.3 : (uTone > 0.5 ? uInkDark : body * uEdgeK);
    float ld = dot(line, vec3(0.3, 0.55, 0.15));
    line *= max(1.0, (hero ? 0.05 : 0.06) / max(ld, 0.001));
    line = min(line, vec3(1.0));
    if (between && cov > 3.5) { o = vec4(line, 0.5); return; }
    else if (uExt > 0.5) { if (cov > 1.5) { o = vec4(line, 0.5); return; } c = back; }
  }
  o = vec4(c, 1.0);
}
`;

  // no detail under two art pixels: a figure's pixel whose colour none of its eight neighbours shares, with three or more of its
  // four side neighbours on the same figure, takes the colour two or more of those share; the line's pixels stay; the hero's bright
  // single pixels (his eyes' glints) stay
  const CLEAN_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vT;
uniform sampler2D uA, uT, uId;
uniform float uGlint;
out vec4 o;

bool fig(vec4 s) { return s.a > 0.15; }
float idOf(ivec2 b) { float z = 2.0, id = 0.0; for (int k = 0; k < 4; k++) { ivec2 q = b + ivec2(k & 1, k >> 1); vec4 s = texelFetch(uT, q, 0); if (fig(s) && s.a < z) { z = s.a; vec3 e = texelFetch(uId, q, 0).rgb * 255.0; id = floor(e.r + 0.5) + floor(e.g + 0.5) * 256.0 + floor(e.b + 0.5) * 65536.0; } } return id; }
bool same(vec3 a, vec3 b) { vec3 e = a - b; return dot(e * vec3(0.3, 0.55, 0.15), e) < 0.0004; }
void main() {
  ivec2 a = ivec2(gl_FragCoord.xy); vec4 c4 = texelFetch(uA, a, 0); vec3 c = c4.rgb; float me = idOf(a * 2);
  if (me < 0.5 || c4.a < 0.75) { o = c4; return; }
  ivec2 N[4]; N[0] = a - ivec2(1, 0); N[1] = a + ivec2(1, 0); N[2] = a - ivec2(0, 1); N[3] = a + ivec2(0, 1);
  vec3 C[4]; bool S[4]; int ns = 0; bool alike = false;
  for (int k = 0; k < 4; k++) { C[k] = texelFetch(uA, N[k], 0).rgb; S[k] = abs(idOf(N[k] * 2) - me) < 0.5; if (S[k]) { ns++; if (same(C[k], c)) alike = true; } }
  for (int k = 0; k < 4 && !alike; k++) { ivec2 q = a + ivec2((k & 1) * 2 - 1, (k >> 1) * 2 - 1); if (same(texelFetch(uA, q, 0).rgb, c)) alike = true; }
  if (alike || ns < 3) { o = vec4(c, 1.0); return; }
  if (uGlint > 0.5 && me > 8388607.5 && dot(c, vec3(0.3, 0.55, 0.15)) > 0.5) { o = vec4(c, 1.0); return; }
  int best = -1, bn = 0; for (int i = 0; i < 4; i++) { if (!S[i]) continue; int n = 0; for (int j = 0; j < 4; j++) if (S[j] && same(C[i], C[j])) n++; if (n > bn) { bn = n; best = i; } }
  o = vec4(best >= 0 && bn >= 2 ? C[best] : c, 1.0);
}
`;

  // the art grid drawn into the view, each art pixel a square of whole device pixels (the texture is sampled NEAREST: no smoothing)
  const BLIT_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vT;
uniform sampler2D uT;
out vec4 o;
void main() { o = texture(uT, vT); }
`;

  const FX_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) in int aSplatIdx;

uniform sampler2D uSplat;
uniform mat4 uV, uPr;
uniform vec2 uVP;
uniform float uSplatScale;

out vec2 vUV;
flat out vec4 vC;
flat out float vMode;
flat out float vEmi;

ivec2 tc(int i, int w) { return ivec2(i % w, i / w); }

vec3 qrot(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

vec3 toSrgbSoft(vec3 c) {
  c = max(c, 0.0);
  vec3 s = mix(c, 0.8 + 0.2 * (1.0 - exp(-(c - 0.8) / 0.2)), step(vec3(0.8), c));
  return mix(s * 12.92, 1.055 * pow(clamp(s, 0.0, 1.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), s));
}

void main() {
  int s = aSplatIdx;
  vec4 t0 = texelFetch(uSplat, tc(s * 4 + 0, ${STEX_W}), 0);
  vec4 t1 = texelFetch(uSplat, tc(s * 4 + 1, ${STEX_W}), 0);
  vec4 t2 = texelFetch(uSplat, tc(s * 4 + 2, ${STEX_W}), 0);
  vec4 t3 = texelFetch(uSplat, tc(s * 4 + 3, ${STEX_W}), 0);

  vec3 P = t0.xyz;
  vec4 q = t1 / max(length(t1), 1e-6);
  vec3 sc = t2.xyz * uSplatScale;
  float op = t2.w;
  vec3 col = toSrgbSoft(t3.rgb * (1.0 + t3.w * 0.45));

  vec4 vp = uV * vec4(P, 1.0);
  float tz = -vp.z;
  if (tz < 0.06 || op < 0.004) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vUV = vec2(0.0); vC = vec4(0.0); vMode = 0.0; vEmi = 0.0;
    return;
  }

  float sx = uPr[0][0] * uVP.x * 0.5;
  float sy = uPr[1][1] * uVP.y * 0.5;
  vec3 sg = max(sc * 0.3, vec3(1e-6));
  mat3 R = mat3(qrot(q, vec3(1.0, 0.0, 0.0)), qrot(q, vec3(0.0, 1.0, 0.0)), qrot(q, vec3(0.0, 0.0, 1.0)));
  mat3 W = mat3(uV);
  mat3 J = mat3(
    sx / tz, 0.0, 0.0,
    0.0, sy / tz, 0.0,
    sx * vp.x / (tz * tz), sy * vp.y / (tz * tz), 0.0
  );
  mat3 T = J * W * R;
  vec3 c0 = T[0] * sg.x, c1 = T[1] * sg.y, c2 = T[2] * sg.z;
  float a = c0.x * c0.x + c1.x * c1.x + c2.x * c2.x + 0.3;
  float b = c0.x * c0.y + c1.x * c1.y + c2.x * c2.y;
  float c = c0.y * c0.y + c1.y * c1.y + c2.y * c2.y + 0.3;
  float mid = 0.5 * (a + c);
  float rad = sqrt(max(0.25 * (a - c) * (a - c) + b * b, 0.0));
  float l1 = mid + rad, l2 = max(mid - rad, 0.05);
  vec2 v1 = abs(b) > 1e-7 ? normalize(vec2(b, l1 - a)) : (a >= c ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 v2 = vec2(-v1.y, v1.x);
  float r1 = min(2.0 * sqrt(l1), 1400.0);
  float r2 = min(2.0 * sqrt(l2), 1400.0);

  vec2 cr = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, float(gl_VertexID >> 1) * 2.0 - 1.0);
  vec2 off = cr.x * r1 * v1 + cr.y * r2 * v2;
  vec4 clip = uPr * vp;
  clip.xy += off / (uVP * 0.5) * clip.w;
  gl_Position = clip;
  vUV = cr * 2.0;
  vC = vec4(col, op);
  vMode = t0.w;
  vEmi = t3.w;
}
`;

  const FX_FS = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUV;
flat in vec4 vC;
flat in float vMode;
flat in float vEmi;
out vec4 o;

void main() {
  float m2 = dot(vUV, vUV);
  if (m2 > 4.0) discard;
  int md = int(vMode + 0.5);
  float a;
  if (md == 0) {
    a = vC.a * (1.0 - smoothstep(2.4, 4.0, m2));
    if (a < 0.38) discard;
    o = vec4(vC.rgb * a, a);
  } else if (md == 2) {
    a = clamp(vC.a * exp(-0.5 * m2), 0.0, 1.0) * (1.0 - smoothstep(2.6, 4.0, m2));
    if (a < 0.004) discard;
    o = vec4(vC.rgb * a * (1.0 + vEmi * 0.5), 0.0);
  } else {
    a = clamp(vC.a * exp(-0.5 * m2) * 1.28, 0.0, 1.0) * (1.0 - smoothstep(2.6, 4.0, m2));
    if (a < 0.004) discard;
    o = vec4(vC.rgb * a, a);
  }
}
`;

  const STAGE_VS = `#version 300 es
precision highp float;
precision highp int;

uniform mat4 uV, uPr;
uniform highp float uRad;
out vec2 vXZ;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, float(gl_VertexID >> 1) * 2.0 - 1.0) * uRad;
  vXZ = p;
  gl_Position = uPr * uV * vec4(p.x, -0.003, p.y, 1.0);
}
`;

  const STAGE_FS = `#version 300 es
precision highp float;
precision highp int;

in vec2 vXZ;
uniform highp float uRad;
out vec4 o;
void main() {
  float r = length(vXZ) / uRad;
  if (r > 1.0) discard;
  float ang = atan(vXZ.y, vXZ.x);
  // Obsidian stone disc with concentric engraved antique-brass astrolabe rings
  vec3 stone = mix(vec3(0.115, 0.110, 0.140), vec3(0.068, 0.065, 0.082), smoothstep(0.0, 0.92, r));
  vec3 brass = vec3(0.72, 0.59, 0.34);
  float ring1 = 1.0 - smoothstep(0.004, 0.014, abs(r - 0.94));
  float ring2 = 1.0 - smoothstep(0.002, 0.008, abs(r - 0.72));
  float ring3 = 1.0 - smoothstep(0.002, 0.007, abs(r - 0.44));
  float ticks = (1.0 - smoothstep(0.003, 0.012, abs(sin(ang * 12.0)))) * step(0.72, r) * step(r, 0.94) * 0.45;
  float crossHair = ((1.0 - smoothstep(0.001, 0.006, abs(vXZ.x / uRad))) + (1.0 - smoothstep(0.001, 0.006, abs(vXZ.y / uRad)))) * step(0.16, r) * step(r, 0.71) * 0.18;
  // Subtle grid lines
  vec2 g = abs(fract(vXZ * 2.0 - 0.5) - 0.5) / 0.5;
  float grid = (1.0 - smoothstep(0.0, 0.06, min(g.x, g.y))) * 0.06 * (1.0 - r);
  vec3 col = stone + vec3(0.08, 0.07, 0.11) * grid;
  float b = clamp(ring1 * 0.75 + ring2 * 0.45 + ring3 * 0.30 + ticks + crossHair, 0.0, 1.0);
  col = mix(col, brass, b * 0.78);
  // Facing indicator notch at +Z
  float notch = (1.0 - smoothstep(0.01, 0.04, abs(vXZ.x / uRad))) * (1.0 - smoothstep(0.88, 0.95, r)) * step(0.78, vXZ.y / uRad);
  col = mix(col, vec3(0.88, 0.74, 0.44), notch * 0.8);
  float alpha = (1.0 - smoothstep(0.955, 1.0, r)) * 0.92;
  o = vec4(col * alpha, alpha);
}
`;

  const BONE_VS = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
uniform mat4 uV, uPr;
void main() {
  gl_Position = uPr * uV * vec4(aPos, 1.0);
  gl_PointSize = 6.0;
}
`;

  const BONE_FS = `#version 300 es
precision highp float;
precision highp int;

out vec4 o;
void main() {
  o = vec4(0.92, 0.76, 0.38, 0.95);
}
`;

  // -------------------------------------------------------------------------
  // WebGL2 Renderer Class (with Canvas2D fallback)
  // -------------------------------------------------------------------------
  // THE STUDIO'S DEFAULTS: the game's finish (ART-023, DECIDED: the ink at art pixel 2) seen from the game's camera (the hero at his
  // play size, the owner's 90 px); the painterly finish and the free orbit ("Inspect") stay as switches for comparison.
  // lod 'play': the level the game draws each body at in play (splat_bridge.mjs: view.mjs playLevel)
  const STUDIO_DEFAULTS = Object.freeze({ finish: 'ink', camera: 'game', lightRig: 'game', lod: 'play' });
  // the ink's constants the contract states (art/pipeline/EXPORT.md part 3, 1 and 2; render.js RESOLVE_FS uniforms as ways.js sets them)
  const INK_DZ = 0.022;                              // the depth step that takes a contour (alpha units: 0.022 x 7 m / 0.8 = 19.25 cm, Dz5)
  const FLOOR_UNIT = 'U:environment:floor#env:floor'; // the viewer's floor piece (terrain/slabs.mjs isSlabFloor): drawn as the canvas
  const INK_DARK = [0.105, 0.082, 0.072];            // the line's one fixed warm near-black (sRGB)
  const HERO_BIT = 8388608;                          // the hero's pieces in the figure target (bit 23)

  // a shader with a #define after its version line (render.js withDefine); the version line is read from a shader, so that every
  // version literal in this file is a shader source (test_viewer.mjs test 1 counts them)
  function withDefine(src, d) { const v = src.slice(0, src.indexOf('\n') + 1); return v + '#define ' + d + '\n' + src.slice(v.length); }

  // a perspective matrix from a focal length in pixels (the game camera: the canvas is a window of the game's screen)
  function m4PerspF(f, w, h, near, far) {
    const nf = 1 / (near - far);
    return new Float32Array([
      (2 * f) / w, 0, 0, 0,
      0, (2 * f) / h, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  class SplatRenderer {
    constructor(canvas, palette, game) {
      this.canvas = canvas;
      this.palette = palette;
      // the game's view, loaded from the gate's definitions through the catalog (splat_bridge.mjs build3DCatalog `game`)
      this.game = game || null;
      this.gl = null;
      this.ctx2d = null;
      this.isWebGL2 = false;
      this.model = null;
      this.opaqueIndices = new Int32Array(0);
      this.transIndices = new Int32Array(0);
      this.inkOpaqueIndices = new Int32Array(0);
      this.inkTransIndices = new Int32Array(0);
      this.sortDepths = new Float32Array(0);
      this.sortOut = new Int32Array(0);
      this.curBoneQ = new Float32Array(64 * 4);
      this.curBoneT = new Float32Array(64 * 4);
      this._tintFlat = new Float32Array(16 * 3);
      this._fxIdxScratch = new Int32Array(0);
      this.curLightLevel = 1.0;

      // View/style options (the game's by default; without the catalog's game view, the older painterly orbit)
      this.inkMode = STUDIO_DEFAULTS.finish === 'ink' && Boolean(this.game);
      this.camMode = this.game ? STUDIO_DEFAULTS.camera : 'inspect';
      this.lightRig = STUDIO_DEFAULTS.lightRig;      // 'figure' | 'game'
      this.splatScale = 1.0;
      this.showPedestal = true;
      this.showBones = false;
      this.dpr = 1;                                  // device pixels a CSS pixel (the controller sets it from devicePixelRatio)
      this.heroPx = this.game ? this.game.heroPx : 90;   // the hero's play height in CSS pixels
      this.apx = this.game ? this.game.apx : 2;          // the art pixel in CSS pixels
      this.gameTargetOverride = null;
      this.onCamModeChange = null;
      // proof hooks (jobs/viewer-ink): the ink's keys and the commons' three tones can be turned off to hold the port to the CPU twin
      this.inkKeys = true;
      this.tone3 = true;
      this.inkInfo = null;

      // Camera state (damped spherical orbit; in the game camera only the yaw is used: the figure turns, the camera does not)
      this.cam = {
        yaw: 0, pitch: 0.24, dist: 3.1, target: [0, 0.92, 0],
        tYaw: 0, tPitch: 0.24, tDist: 3.1, tTarget: [0, 0.92, 0],
        fov: this.game ? this.game.closeFov : 32,
        autoRotate: false,
      };

      this._initContext();
    }

    _initContext() {
      let gl = null;
      try {
        gl = this.canvas.getContext('webgl2', {
          antialias: false, alpha: false, depth: true,
          premultipliedAlpha: false, preserveDrawingBuffer: false,
          powerPreference: 'high-performance',
        });
      } catch { gl = null; }

      if (!gl) {
        this.ctx2d = this.canvas.getContext ? this.canvas.getContext('2d') : null;
        this.isWebGL2 = false;
        return;
      }

      this.gl = gl;
      this.isWebGL2 = true;
      this.bodyProg = this._link(BODY_VS, BODY_FS);
      this.bodyInkProg = this._link(BODY_VS, withDefine(BODY_FS, 'INK_MRT'));
      this.fxProg = this._link(FX_VS, FX_FS);
      this.stageProg = this._link(STAGE_VS, STAGE_FS);
      this.boneProg = this._link(BONE_VS, BONE_FS);
      this.resolveProg = this._link(QUAD_VS, RESOLVE_FS);
      this.cleanProg = this._link(QUAD_VS, CLEAN_FS);
      this.blitProg = this._link(QUAD_VS, BLIT_FS);

      const bodyNames = [
        'uSplat', 'uPal', 'uV', 'uPr', 'uVP', 'uEye', 'uBoneQ', 'uBoneT',
        'uAnchor', 'uRoleShadow', 'uRoleMagic', 'uLevers', 'uPass',
        'uInk', 'uSplatScale', 'uLightLevel', 'uTime', 'uZ0', 'uZR', 'uCommon',
        'uKD', 'uKC', 'uSky', 'uGnd', 'uRim', 'uMagicCol', 'uTints', 'uTone3', 'uFigId', 'uFloor',
      ];
      this.bodyU = this._uniforms(this.bodyProg, bodyNames);
      this.bodyInkU = this._uniforms(this.bodyInkProg, bodyNames);
      this.fxU = this._uniforms(this.fxProg, ['uSplat', 'uV', 'uPr', 'uVP', 'uSplatScale']);
      this.stageU = this._uniforms(this.stageProg, ['uV', 'uPr', 'uRad']);
      this.boneU = this._uniforms(this.boneProg, ['uV', 'uPr']);
      this.resolveU = this._uniforms(this.resolveProg, ['uT', 'uId', 'uInkK', 'uDz', 'uEdge', 'uEdgeK', 'uTone', 'uExt', 'uInkDark']);
      this.cleanU = this._uniforms(this.cleanProg, ['uA', 'uT', 'uId', 'uGlint']);
      this.blitU = this._uniforms(this.blitProg, ['uT']);

      // VAOs & index buffers
      this.splatVao = gl.createVertexArray();
      this.idxBuf = gl.createBuffer();
      gl.bindVertexArray(this.splatVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.idxBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribIPointer(0, 1, gl.INT, 0, 0);
      gl.vertexAttribDivisor(0, 1);
      gl.bindVertexArray(null);

      this.stageVao = gl.createVertexArray();
      this.quadVao = gl.createVertexArray();

      this.boneVao = gl.createVertexArray();
      this.boneBuf = gl.createBuffer();
      gl.bindVertexArray(this.boneVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.boneBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      this.splatTex = gl.createTexture();
      this._buildPaletteTex();
    }

    _compile(type, src) {
      const gl = this.gl;
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error('WebGL2 shader compile error: ' + log);
      }
      return sh;
    }

    _link(vsSrc, fsSrc) {
      const gl = this.gl;
      const vs = this._compile(gl.VERTEX_SHADER, vsSrc);
      const fs = this._compile(gl.FRAGMENT_SHADER, fsSrc);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error('WebGL2 program link error: ' + gl.getProgramInfoLog(prog));
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return prog;
    }

    _uniforms(prog, names) {
      const out = {};
      for (const n of names) out[n] = this.gl.getUniformLocation(prog, n);
      return out;
    }

    _buildPaletteTex() {
      const gl = this.gl;
      const pal = this.palette;
      const nRoles = pal.roleNames.length;
      const h = 6; // row 0 = baseLinear, rows 1..5 = 5 ramp steps
      const data = new Float32Array(nRoles * h * 4);
      for (let r = 0; r < nRoles; r++) {
        const b = pal.baseLinear[r] || [0.5, 0.5, 0.5];
        data.set([b[0], b[1], b[2], 1], r * 4);
        const ramp = pal.rampsLinear[r];
        for (let k = 0; k < 5; k++) {
          const c = (ramp && ramp[k]) || b;
          data.set([c[0], c[1], c[2], 1], ((1 + k) * nRoles + r) * 4);
        }
      }
      this.palTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.palTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, nRoles, h, 0, gl.RGBA, gl.FLOAT, data);
    }

    // ---- the ink's render targets (render.js makeTarget / addIdTarget; ways.js renderInkView): every one sampled NEAREST
    _makeTarget(w, h, depth) {
      const gl = this.gl;
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      let rb = null, tId = null;
      if (depth) {
        tId = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tId);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, tId, 0);
        rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { t, tId, fb, rb, w, h };
    }

    _freeTarget(T) {
      if (!T) return;
      const gl = this.gl;
      gl.deleteTexture(T.t);
      if (T.tId) gl.deleteTexture(T.tId);
      gl.deleteFramebuffer(T.fb);
      if (T.rb) gl.deleteRenderbuffer(T.rb);
    }

    _ensureInk(aw, ah) {
      const key = aw + 'x' + ah;
      if (this.inkKey === key) return;
      this._freeTarget(this.tInk); this._freeTarget(this.tArt); this._freeTarget(this.tArt2);
      this.tInk = this._makeTarget(aw * 2, ah * 2, true);   // the 2x picture: colour, which figure, depth
      this.tArt = this._makeTarget(aw, ah, false);          // the resolve
      this.tArt2 = this._makeTarget(aw, ah, false);         // the clean pass
      this.inkKey = key;
    }

    setModel(parsed, keepCamera = false) {
      this.model = parsed;
      const H = parsed.header;
      const B = parsed.buffers;

      // Upload splat texture to GPU
      if (this.isWebGL2) {
        const gl = this.gl;
        const raw = H.mode === 'fx' ? B.fxData : B.splats;
        const nSplats = raw.length / 16;
        const totalTexels = Math.max(4, nSplats * 4);
        const texH = Math.ceil(totalTexels / STEX_W);
        const padded = new Float32Array(STEX_W * texH * 4);
        padded.set(raw);
        gl.bindTexture(gl.TEXTURE_2D, this.splatTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, STEX_W, texH, 0, gl.RGBA, gl.FLOAT, padded);
      }

      if (H.mode === 'body') {
        // Pre-split ONCE per model load. The painterly: opaque vs translucent (shadows, crystals, glass, additive glow). THE INK
        // (the contract, the page's renderInkView; raster.mjs drawSplatsInk, grammar 'contract'): every mark of a figure opaque, cut
        // where its alpha falls under 0.4, THE ADDITIVE (glowing) MARKS TOO: the page's SPLAT_VS and SPLAT_FS never read the add flag
        // (painter.js sets it on glowing strokes), and Unreal draws them as figure marks too (G374; round six's studio blended them, so
        // a glow apart from its body was never a piece of the figure); only the ground shadow is blended (it darkens the ground under
        // it; it is not the figure)
        const raw = B.splats;
        const n = H.splatCount;
        const shadowR = this.palette.roleShadow;
        const opq = [], tr = [], iopq = [], itr = [];
        for (let i = 0; i < n; i++) {
          const role = raw[i * 16 + 11] | 0;
          const packOpFl = raw[i * 16 + 14];
          const op = (packOpFl % 256) / 255;
          const fl = Math.floor(Math.round(packOpFl) / 256);   // (as the shader: the flags are the high bits; opacity >= 128 must not round them up)
          const isTrans = (role === shadowR) || ((fl & 4) !== 0) || ((fl & 32) !== 0) || (op < 0.62);
          if (isTrans) tr.push(i);
          else opq.push(i);
          if (role === shadowR) itr.push(i);   // (the ink: only the ground shadow is blended; FL_ADD = 4 is a figure mark)
          else iopq.push(i);
        }
        this.opaqueIndices = new Int32Array(opq);
        this.transIndices = new Int32Array(tr);
        this.inkOpaqueIndices = new Int32Array(iopq);
        this.inkTransIndices = new Int32Array(itr);
        if (this.isWebGL2) {
          const gl = this.gl;
          if (!this.opqBuf) this.opqBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this.opqBuf);
          gl.bufferData(gl.ARRAY_BUFFER, this.opaqueIndices, gl.STATIC_DRAW);
          if (!this.inkOpqBuf) this.inkOpqBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, this.inkOpqBuf);
          gl.bufferData(gl.ARRAY_BUFFER, this.inkOpaqueIndices, gl.STATIC_DRAW);
        }
      } else {
        this.opaqueIndices = new Int32Array(0);
        this.transIndices = new Int32Array(0);
        this.inkOpaqueIndices = new Int32Array(0);
        this.inkTransIndices = new Int32Array(0);
      }

      if (!keepCamera) this.frameBounds(H.bounds, H.kind);
    }

    frameBounds(bounds, kind) {
      if (!bounds) return;
      const c = bounds.center || [0, 0.9, 0];
      const rad = Math.max(0.35, bounds.radius || 1.0);
      const dist = (rad / Math.sin((this.cam.fov * Math.PI) / 360)) * 1.18;
      this.cam.tTarget = [c[0], c[1], c[2]];
      this.cam.tDist = Math.max(0.6, Math.min(35, dist));
      if (this.camMode === 'game') {
        this.cam.tYaw = 0;                      // the game camera: the figure faces the camera (the gate's own pictures, yaw 0)
        this.cam.tPitch = (this.game.pitch * Math.PI) / 180;
      } else if (kind === 'telegraph' || kind === 'vfx') {
        this.cam.tYaw = 0.25;
        this.cam.tPitch = 0.72;
      } else if (kind === 'env') {
        this.cam.tYaw = 0.58;
        this.cam.tPitch = 0.45;
      } else {
        this.cam.tYaw = 0.32;
        this.cam.tPitch = 0.22;
      }
    }

    setCamMode(mode) {
      const next = mode === 'game' && this.game ? 'game' : 'inspect';
      if (next === this.camMode) return;
      if (next === 'inspect' && this.game) {
        // Inspect starts where the game camera stands (its pitch and its scale at the target), then orbits and zooms freely
        const G = this.game, t = Math.tan((G.fov * Math.PI) / 360);
        const distG = (G.heroEff * G.rows) / (2 * t * this.heroPx);
        const hCss = Math.max(1, this.canvas.height / Math.max(0.5, this.dpr));
        const fG = (G.rows / 2) / t, fI = (hCss / 2) / Math.tan((this.cam.fov * Math.PI) / 360);
        const tgt = this.gameTarget();
        this.cam.pitch = this.cam.tPitch = (G.pitch * Math.PI) / 180;
        this.cam.dist = this.cam.tDist = Math.max(0.6, Math.min(35, (distG * fI) / fG));
        this.cam.target = tgt.slice(); this.cam.tTarget = tgt.slice();
      }
      this.camMode = next;
      if (next === 'game') this.cam.tYaw = 0;
      if (this.onCamModeChange) this.onCamModeChange(next);
    }

    setPresetView(name) {
      if (name === 'game') { this.setCamMode('game'); return; }
      if (name === 'reset' && this.camMode === 'game') { this.cam.tYaw = 0; return; }
      if (name !== 'reset') this.setCamMode('inspect');
      const b = this.model?.header?.bounds;
      const c = b ? b.center : [0, 0.9, 0];
      const rad = b ? Math.max(0.35, b.radius) : 1.0;
      const baseDist = (rad / Math.sin((this.cam.fov * Math.PI) / 360)) * 1.18;
      this.cam.tTarget = [c[0], c[1], c[2]];
      if (name === 'front') {
        this.cam.tYaw = 0.0; this.cam.tPitch = 0.14; this.cam.tDist = baseDist;
      } else if (name === 'hero34') {
        this.cam.tYaw = 0.42; this.cam.tPitch = 0.22; this.cam.tDist = baseDist;
      } else if (name === 'side') {
        this.cam.tYaw = Math.PI * 0.5; this.cam.tPitch = 0.16; this.cam.tDist = baseDist;
      } else if (name === 'back') {
        this.cam.tYaw = Math.PI; this.cam.tPitch = 0.18; this.cam.tDist = baseDist;
      } else if (name === 'top') {
        this.cam.tYaw = 0.0; this.cam.tPitch = 1.42; this.cam.tDist = baseDist * 1.12;
      } else if (name === 'closeup') {
        const topY = b ? (b.min[1] + (b.max[1] - b.min[1]) * 0.72) : 1.38;
        this.cam.tTarget = [c[0], topY, c[2]];
        this.cam.tYaw = 0.24; this.cam.tPitch = 0.12; this.cam.tDist = Math.max(0.55, baseDist * 0.42);
      } else if (name === 'reset') {
        this.frameBounds(b, this.model?.header?.kind);
      }
    }

    // where the game camera looks: a figure stands at the origin (view.mjs drawFigure: [0, min(0.6, height / 2), 0]); an effect or a
    // floor piece at its own middle, no higher than 0.6 m
    gameTarget() {
      if (this.gameTargetOverride) return this.gameTargetOverride.slice();
      const H = this.model?.header;
      const b = H?.bounds;
      if (!H || !b) return [0, 0.6, 0];
      if (H.mode === 'body' && H.kind !== 'env') return [0, Math.min(0.6, Math.max(0.1, b.max[1]) * 0.5), 0];
      return [b.center[0], Math.max(0, Math.min(0.6, b.center[1])), b.center[2]];
    }

    // the view for a picture of w x h pixels at pxPerCss of its pixels a CSS pixel: {eye, V, Pr, dist}
    computeView(w, h, pxPerCss) {
      const cam = this.cam;
      if (this.camMode === 'game' && this.game) {
        // THE GAME CAMERA (raster.mjs gameCamera; the game's MortmainGameDirector CamDistNow): pitch and field the game's, the camera
        // where the game's stands for a screen of GAME_ROWS rows with the hero heroPx tall, the picture a window of that screen
        const G = this.game, p = (G.pitch * Math.PI) / 180, t = Math.tan((G.fov * Math.PI) / 360);
        const dist = (G.heroEff * G.rows) / (2 * t * this.heroPx);
        const target = this.gameTarget();
        const cp = Math.cos(p);
        const eye = [target[0] + dist * cp * Math.sin(cam.yaw), target[1] + dist * Math.sin(p), target[2] + dist * cp * Math.cos(cam.yaw)];
        const f = ((G.rows / 2) / t) * pxPerCss;
        // (the near plane 12 m before the target: the 24-bit depth then parts marks a few microns apart at the game's 27 m, where a near
        // plane at 5 cm parted them only by a millimetre and two layers of a robe tied)
        return { eye, V: m4LookAt(eye, target), Pr: m4PerspF(f, w, h, Math.max(0.05, dist - 12), dist + 40), dist, target };
      }
      const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
      const eye = [
        cam.target[0] + cam.dist * cp * Math.sin(cam.yaw),
        cam.target[1] + cam.dist * sp,
        cam.target[2] + cam.dist * cp * Math.cos(cam.yaw),
      ];
      return { eye, V: m4LookAt(eye, cam.target), Pr: m4Persp(cam.fov, w / Math.max(1, h), 0.05, 140.0), dist: cam.dist, target: cam.target.slice() };
    }

    _sampleBones(frameFloat) {
      const H = this.model.header;
      const B = this.model.buffers;
      const bc = Math.min(64, H.boneCount);
      const fc = H.frameCount;
      const bones = B.bones;
      if (fc <= 1) {
        for (let j = 0; j < bc; j++) {
          const o = j * 8;
          this.curBoneQ[j * 4 + 0] = bones[o + 0];
          this.curBoneQ[j * 4 + 1] = bones[o + 1];
          this.curBoneQ[j * 4 + 2] = bones[o + 2];
          this.curBoneQ[j * 4 + 3] = bones[o + 3];
          this.curBoneT[j * 4 + 0] = bones[o + 4];
          this.curBoneT[j * 4 + 1] = bones[o + 5];
          this.curBoneT[j * 4 + 2] = bones[o + 6];
          this.curBoneT[j * 4 + 3] = bones[o + 7];
        }
        this.curLightLevel = 1.0;
        return;
      }

      const f0 = Math.floor(frameFloat) % fc;
      const f1 = H.loop ? (f0 + 1) % fc : Math.min(fc - 1, f0 + 1);
      const alpha = frameFloat - Math.floor(frameFloat);
      const base0 = f0 * bc * 8;
      const base1 = f1 * bc * 8;

      for (let j = 0; j < bc; j++) {
        const o0 = base0 + j * 8;
        const o1 = base1 + j * 8;
        qSlerpInto(
          this.curBoneQ, j * 4,
          bones[o0 + 0], bones[o0 + 1], bones[o0 + 2], bones[o0 + 3],
          bones[o1 + 0], bones[o1 + 1], bones[o1 + 2], bones[o1 + 3],
          alpha
        );
        this.curBoneT[j * 4 + 0] = bones[o0 + 4] + (bones[o1 + 4] - bones[o0 + 4]) * alpha;
        this.curBoneT[j * 4 + 1] = bones[o0 + 5] + (bones[o1 + 5] - bones[o0 + 5]) * alpha;
        this.curBoneT[j * 4 + 2] = bones[o0 + 6] + (bones[o1 + 6] - bones[o0 + 6]) * alpha;
        this.curBoneT[j * 4 + 3] = bones[o0 + 7] + (bones[o1 + 7] - bones[o0 + 7]) * alpha;
      }

      if (B.lightTrack) {
        this.curLightLevel = B.lightTrack[f0] + (B.lightTrack[f1] - B.lightTrack[f0]) * alpha;
      } else {
        this.curLightLevel = 1.0;
      }
    }

    _sortBackToFront(indices, raw, stride, eye, isFx) {
      const n = indices.length;
      if (n <= 1) return indices;
      if (this.sortDepths.length < n) {
        this.sortDepths = new Float32Array(n * 2);
        this.sortOut = new Int32Array(n * 2);
      }
      const ex = eye[0], ey = eye[1], ez = eye[2];
      const depths = this.sortDepths;
      let dMin = Infinity, dMax = -Infinity;

      for (let k = 0; k < n; k++) {
        const idx = indices[k];
        const o = idx * stride;
        let px = raw[o], py = raw[o + 1], pz = raw[o + 2];
        if (!isFx) {
          const b = raw[o + 3] | 0;
          px += this.curBoneT[b * 4 + 0];
          py += this.curBoneT[b * 4 + 1];
          pz += this.curBoneT[b * 4 + 2];
        }
        const dx = px - ex, dy = py - ey, dz = pz - ez;
        let key = dx * dx + dy * dy + dz * dz;
        if (isFx) {
          const md = raw[o + 3] | 0;
          const bucket = md === 3 ? 3 : md === 0 ? 2 : md === 1 ? 1 : 0; // draw order: decal -> core -> mass -> add
          key = bucket * 1e6 + Math.min(999999, key * 100);
        }
        depths[k] = key;
        if (key < dMin) dMin = key;
        if (key > dMax) dMax = key;
      }

      // Fast 12-bit counting sort (descending: farthest first)
      const BUCKETS = 4096;
      const counts = this._buckets || (this._buckets = new Int32Array(BUCKETS));
      counts.fill(0);
      const span = Math.max(1e-6, dMax - dMin);
      const inv = (BUCKETS - 1) / span;
      for (let k = 0; k < n; k++) {
        const b = Math.max(0, Math.min(BUCKETS - 1, (BUCKETS - 1) - (((depths[k] - dMin) * inv) | 0)));
        counts[b]++;
      }
      let sum = 0;
      for (let b = 0; b < BUCKETS; b++) {
        const c = counts[b];
        counts[b] = sum;
        sum += c;
      }
      const out = this.sortOut;
      for (let k = 0; k < n; k++) {
        const b = Math.max(0, Math.min(BUCKETS - 1, (BUCKETS - 1) - (((depths[k] - dMin) * inv) | 0)));
        out[counts[b]++] = indices[k];
      }
      return out.subarray(0, n);
    }

    render(dt, animFrameFloat, elapsedSec) {
      const cam = this.cam;
      if (cam.autoRotate) cam.tYaw += dt * 0.52;
      const damp = dt > 0 ? 1 - Math.exp(-Math.min(dt, 0.1) * 14) : 0;
      cam.yaw += (cam.tYaw - cam.yaw) * damp;
      cam.pitch += (cam.tPitch - cam.pitch) * damp;
      cam.dist += (cam.tDist - cam.dist) * damp;
      cam.target[0] += (cam.tTarget[0] - cam.target[0]) * damp;
      cam.target[1] += (cam.tTarget[1] - cam.target[1]) * damp;
      cam.target[2] += (cam.tTarget[2] - cam.target[2]) * damp;

      if (!this.isWebGL2) {
        const view = this.computeView(this.canvas.width, this.canvas.height, this.dpr);
        this._renderCanvas2D(view, animFrameFloat);
        return;
      }
      if (this.model && this.model.header.mode === 'body') this._sampleBones(animFrameFloat);
      if (this.inkMode && this.game) this._renderInk(animFrameFloat, elapsedSec);
      else this._renderPaint(animFrameFloat, elapsedSec);
    }

    _env() {
      const game = this.lightRig === 'game';
      const env = game ? this.palette.envGame : this.palette.envFigure;
      // the page's backgrounds (app.js ENV.bg), display values written straight to the picture as the page clears with them
      const bg = this.game ? (game ? this.game.bg : this.game.bgFigure) : (game ? [0.055, 0.055, 0.072] : [0.072, 0.070, 0.094]);
      return { env, bg };
    }

    // THE LIGHT FIXED TO THE CAMERA (the contract's ink: raster.mjs drawSplatsInk, grammar 'contract'; MmSplats.cpp WriteLightTexture,
    // Ang = atan2(-forward.x, -forward.z), the key turned about the up axis; UNREAL_TO_PAGE.md KEEP): the game's camera never turns, so
    // a figure that turns is lit by a rig that stands to the camera as the page's stands to its own. The studio turns a figure by
    // orbiting its camera (the drag, the views), so in the ink with the game's light the key turns with the camera's yaw: a figure seen
    // from yaw Y is the figure turned by -Y before the camera, the light with it (the twin's own check: tools/ink_grammar_check.mjs 2).
    // The studio light and the painterly comparison keep the page's rig fixed in the world (the page's camera never turns).
    _keyDir(view, env) {
      const k = env.keyDir;
      if (!(this.inkMode && this.lightRig === 'game' && view && view.eye && view.target)) return k;
      const ang = Math.atan2(view.eye[0] - view.target[0], view.eye[2] - view.target[2]), ca = Math.cos(ang), sa = Math.sin(ang);
      return [ca * k[0] + sa * k[2], k[1], -sa * k[0] + ca * k[2]];
    }

    // THE FLOOR IS THE CANVAS (UNREAL_TO_PAGE.md KEEP: "the floor a key lower"; the page: ways.js uFloorStep 1 in round five, render.js
    // SPLAT_FS applies it, undithered, where the floor is drawn (uIdA > 0: no figure's alpha); MmSplats.cpp: the floor's ISMs render no
    // custom depth, "the floor is the canvas: the ink's resolve outlines figures only", splat_assets.py PIXEL flo: one key down). The
    // viewer's floor piece (the env kind's slab floor, painted by the page's own world floor) is drawn so in the ink: its colour and depth
    // only, never a figure's alpha or number (no line round it), every key one step down and never dithered.
    _isFloor(H) { return !!H && H.mode === 'body' && H.kind === 'env' && H.unit === FLOOR_UNIT; }

    _bodyUniforms(U, view, vpW, vpH, env, pass, elapsedSec) {
      const gl = this.gl, H = this.model.header;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.splatTex);
      gl.uniform1i(U.uSplat, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.palTex);
      gl.uniform1i(U.uPal, 1);
      gl.uniformMatrix4fv(U.uV, false, view.V);
      gl.uniformMatrix4fv(U.uPr, false, view.Pr);
      gl.uniform2f(U.uVP, vpW, vpH);
      gl.uniform3fv(U.uEye, view.eye);
      gl.uniform4fv(U.uBoneQ, this.curBoneQ);
      gl.uniform4fv(U.uBoneT, this.curBoneT);
      gl.uniform3fv(U.uAnchor, H.anchor || [0, 0.9, 0]);
      gl.uniform1i(U.uRoleShadow, this.palette.roleShadow);
      gl.uniform1i(U.uRoleMagic, this.palette.roleMagic);
      gl.uniform1i(U.uLevers, H.levers || 0);
      gl.uniform1i(U.uPass, pass);
      gl.uniform1f(U.uInk, pass >= 2 && this.inkKeys ? 1.0 : 0.0);
      gl.uniform1f(U.uSplatScale, this.splatScale);
      gl.uniform1f(U.uLightLevel, this.curLightLevel);
      gl.uniform1f(U.uTime, elapsedSec);
      gl.uniform1f(U.uZ0, (view.dist || 10) - 3.5);
      gl.uniform1f(U.uZR, 7.0);
      // THE COMMONS' THREE FLAT TONES (EXPORT.md part 3, 2) are the game's for its Common kind only (MmSplats.cpp: C0.y is 1 for
      // EMmSplatFigure::Common, the page's own common creature, and 0 for every kind made from a recipe body); no body this viewer
      // shows is that kind unless its header says so, so a recipe creature keeps its keys (and the horde's pull toward key 2)
      gl.uniform1f(U.uCommon, H.gameKind === 'common' ? 1.0 : 0.0);
      gl.uniform1f(U.uTone3, this.tone3 ? 1.0 : 0.0);
      gl.uniform1f(U.uFigId, 1 + (H.skeleton === 'hero' ? HERO_BIT : 0));
      if (U.uFloor) gl.uniform1f(U.uFloor, pass >= 2 && this._isFloor(H) ? 1.0 : 0.0);
      gl.uniform3fv(U.uKD, pass === 3 ? env.keyDir : this._keyDir(view, env));   // (pass 3, the ground shadow: the page's rig, fixed in the world)
      gl.uniform3fv(U.uKC, env.keyCol);
      gl.uniform3fv(U.uSky, env.sky);
      gl.uniform3fv(U.uGnd, env.gnd);
      gl.uniform3fv(U.uRim, env.rim);
      gl.uniform3fv(U.uMagicCol, H.magicColor || [0.28, 0.15, 0.89]);
      const tintFlat = this._tintFlat;
      tintFlat.fill(1.0);
      const tints = H.tints || [];
      for (let i = 0; i < Math.min(16, tints.length); i++) {
        tintFlat[i * 3 + 0] = tints[i][0];
        tintFlat[i * 3 + 1] = tints[i][1];
        tintFlat[i * 3 + 2] = tints[i][2];
      }
      gl.uniform3fv(U.uTints, tintFlat);
    }

    _drawStage(view) {
      if (!this.showPedestal || this.model?.header?.kind === 'env') return;
      const gl = this.gl;
      const rad = Math.max(0.95, Math.min(4.8, (this.model?.header?.bounds?.radius || 1.0) * 1.15));
      gl.useProgram(this.stageProg);
      gl.uniformMatrix4fv(this.stageU.uV, false, view.V);
      gl.uniformMatrix4fv(this.stageU.uPr, false, view.Pr);
      gl.uniform1f(this.stageU.uRad, rad);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(this.stageVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    _drawFx(view, vpW, vpH, animFrameFloat) {
      const gl = this.gl, H = this.model.header, B = this.model.buffers;
      const fi = Math.max(0, Math.min(H.frameCount - 1, Math.floor(animFrameFloat)));
      const s0 = B.fxStart[fi], s1 = B.fxStart[fi + 1];
      const count = s1 - s0;
      if (count <= 0) return;
      if (this._fxIdxScratch.length < count) this._fxIdxScratch = new Int32Array(count * 2);
      const frameIdx = this._fxIdxScratch.subarray(0, count);
      for (let i = 0; i < count; i++) frameIdx[i] = s0 + i;
      const sorted = this._sortBackToFront(frameIdx, B.fxData, 16, view.eye, true);
      gl.useProgram(this.fxProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.splatTex);
      gl.uniform1i(this.fxU.uSplat, 0);
      gl.uniformMatrix4fv(this.fxU.uV, false, view.V);
      gl.uniformMatrix4fv(this.fxU.uPr, false, view.Pr);
      gl.uniform2f(this.fxU.uVP, vpW, vpH);
      gl.uniform1f(this.fxU.uSplatScale, this.splatScale);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(this.splatVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.idxBuf);
      gl.bufferData(gl.ARRAY_BUFFER, sorted, gl.STREAM_DRAW);
      gl.vertexAttribIPointer(0, 1, gl.INT, 0, 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sorted.length);
      gl.depthMask(true);
    }

    _drawBones(view) {
      const H = this.model?.header;
      if (!this.showBones || !H || H.mode !== 'body' || H.boneCount <= 1) return;
      const gl = this.gl;
      const pts = new Float32Array(H.boneCount * 3);
      for (let j = 0; j < H.boneCount; j++) {
        pts[j * 3 + 0] = this.curBoneT[j * 4 + 0];
        pts[j * 3 + 1] = this.curBoneT[j * 4 + 1];
        pts[j * 3 + 2] = this.curBoneT[j * 4 + 2];
      }
      gl.useProgram(this.boneProg);
      gl.uniformMatrix4fv(this.boneU.uV, false, view.V);
      gl.uniformMatrix4fv(this.boneU.uPr, false, view.Pr);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(this.boneVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.boneBuf);
      gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STREAM_DRAW);
      gl.drawArrays(gl.POINTS, 0, H.boneCount);
      gl.enable(gl.DEPTH_TEST);
    }

    // THE PAINTERLY (the comparison): the splats blended at the canvas's own resolution
    _renderPaint(animFrameFloat, elapsedSec) {
      const gl = this.gl;
      const w = this.canvas.width, h = this.canvas.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      const { env, bg } = this._env();
      gl.clearColor(bg[0], bg[1], bg[2], 1.0);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const view = this.computeView(w, h, this.dpr);
      this.inkInfo = null;

      this._drawStage(view);
      if (!this.model) return;
      const H = this.model.header;
      const B = this.model.buffers;

      if (H.mode === 'body') {
        gl.useProgram(this.bodyProg);
        const U = this.bodyU;
        // Pass 0: Opaque splats (hardware Z-buffer, zero sort cost)
        if (this.opaqueIndices.length > 0) {
          this._bodyUniforms(U, view, w, h, env, 0, elapsedSec);
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LEQUAL);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
          gl.bindVertexArray(this.splatVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.opqBuf);
          gl.vertexAttribIPointer(0, 1, gl.INT, 0, 0);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.opaqueIndices.length);
        }
        // Pass 1: Translucent splats (shadows, crystals, glass, additive glow — sorted back-to-front)
        if (this.transIndices.length > 0) {
          const sorted = this._sortBackToFront(this.transIndices, B.splats, 16, view.eye, false);
          this._bodyUniforms(U, view, w, h, env, 1, elapsedSec);
          gl.enable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.bindVertexArray(this.splatVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.idxBuf);
          gl.bufferData(gl.ARRAY_BUFFER, sorted, gl.STREAM_DRAW);
          gl.vertexAttribIPointer(0, 1, gl.INT, 0, 0);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sorted.length);
          gl.depthMask(true);
        }
        this._drawBones(view);
      } else if (H.mode === 'fx') {
        this._drawFx(view, w, h, animFrameFloat);
      }
      gl.bindVertexArray(null);
    }

    // THE INK (ART-023, the game's finish; ways.js renderInkView, EXPORT.md part 3, 1): the view drawn at TWICE the art grid, every
    // figure opaque with its number, the effects and the ground shadow blended without either; resolved to the art grid (the vote,
    // the line), cleaned (no detail under two art pixels), and each art pixel shown as a square of whole device pixels (apx CSS
    // pixels times the screen's density, rounded), sampled by the nearest pixel: nothing is smoothed.
    _renderInk(animFrameFloat, elapsedSec) {
      const gl = this.gl;
      const W = this.canvas.width, Hc = this.canvas.height;
      const apxDev = Math.max(1, Math.round(this.apx * this.dpr));
      const aw = Math.max(2, Math.floor(W / apxDev)), ah = Math.max(2, Math.floor(Hc / apxDev));
      const w2 = aw * 2, h2 = ah * 2;
      this._ensureInk(aw, ah);
      const { env, bg } = this._env();
      // the 2x picture: one of its pixels is apx / 2 CSS pixels (the game camera's scale is set in those)
      const view = this.computeView(w2, h2, 2 / this.apx);

      // 1. THE 2x PICTURE
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.tInk.fb);
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0, 0, w2, h2);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      gl.colorMask(true, true, true, true);
      gl.clearBufferfv(gl.COLOR, 0, [bg[0], bg[1], bg[2], 0]);   // alpha 0: nothing
      gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);               // no figure
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

      // the stage is ground: it writes colour and depth, never the figures' alpha
      gl.colorMask(true, true, true, false);
      this._drawStage(view);
      gl.colorMask(true, true, true, true);

      const H = this.model?.header;
      const B = this.model?.buffers;
      if (H && H.mode === 'body') {
        // every mark of the figure opaque, with its number in the second target (the floor: the canvas, its colour and depth only)
        const floor = this._isFloor(H);
        if (this.inkOpaqueIndices.length > 0) {
          if (floor) { gl.drawBuffers([gl.COLOR_ATTACHMENT0]); gl.colorMask(true, true, true, false); }
          else gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
          gl.useProgram(this.bodyInkProg);
          this._bodyUniforms(this.bodyInkU, view, w2, h2, env, 2, elapsedSec);
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LEQUAL);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
          gl.bindVertexArray(this.splatVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.inkOpqBuf);
          gl.vertexAttribIPointer(0, 1, gl.INT, 0, 0);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.inkOpaqueIndices.length);
          gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
          gl.colorMask(true, true, true, true);
        }
        // the ground shadow: blended, back to front, never the alpha or the number (the additive marks are the figure's, above)
        if (this.inkTransIndices.length > 0) {
          const sorted = this._sortBackToFront(this.inkTransIndices, B.splats, 16, view.eye, false);
          gl.useProgram(this.bodyInkProg);
          this._bodyUniforms(this.bodyInkU, view, w2, h2, env, 3, elapsedSec);
          gl.colorMask(true, true, true, false);
          gl.enable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.bindVertexArray(this.splatVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.idxBuf);
          gl.bufferData(gl.ARRAY_BUFFER, sorted, gl.STREAM_DRAW);
          gl.vertexAttribIPointer(0, 1, gl.INT, 0, 0);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sorted.length);
          gl.depthMask(true);
          gl.colorMask(true, true, true, true);
        }
      } else if (H && H.mode === 'fx') {
        // effects: drawn into the same 2x picture, blended, without writing the figures' alpha or number
        gl.colorMask(true, true, true, false);
        this._drawFx(view, w2, h2, animFrameFloat);
        gl.colorMask(true, true, true, true);
      }
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.bindVertexArray(this.quadVao);

      // 2. THE RESOLVE, at the art grid
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.tArt.fb);
      gl.viewport(0, 0, aw, ah);
      gl.useProgram(this.resolveProg);
      const R = this.resolveU;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tInk.t); gl.uniform1i(R.uT, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tInk.tId); gl.uniform1i(R.uId, 1);
      gl.uniform1f(R.uInkK, 1);
      gl.uniform1f(R.uDz, INK_DZ);
      gl.uniform1f(R.uEdge, 1);
      gl.uniform1f(R.uEdgeK, 0.55);
      gl.uniform1f(R.uTone, 1);                  // round five: one fixed ink dark
      gl.uniform1f(R.uExt, 1);                   // round five: the full outline
      gl.uniform3fv(R.uInkDark, INK_DARK);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // 3. THE CLEAN PASS
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.tArt2.fb);
      gl.useProgram(this.cleanProg);
      const C = this.cleanU;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tArt.t); gl.uniform1i(C.uA, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tInk.t); gl.uniform1i(C.uT, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tInk.tId); gl.uniform1i(C.uId, 2);
      gl.uniform1f(C.uGlint, 1);                 // the hero's eyes' glints stay (only his pieces carry the hero's bit)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // 4. THE BLIT: each art pixel apxDev x apxDev device pixels, the grid centred on the canvas, sampled NEAREST
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, Hc);
      gl.clearColor(bg[0], bg[1], bg[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const ox = Math.floor((W - aw * apxDev) / 2), oy = Math.floor((Hc - ah * apxDev) / 2);
      gl.viewport(ox, oy, aw * apxDev, ah * apxDev);
      gl.useProgram(this.blitProg);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tArt2.t); gl.uniform1i(this.blitU.uT, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);

      // the skeleton overlay is drawn over the finished picture at the canvas's resolution (it is not art)
      if (this.showBones && H && H.mode === 'body') {
        gl.viewport(0, 0, W, Hc);
        this._drawBones(this.computeView(W, Hc, this.dpr));
        gl.bindVertexArray(null);
      }
      this.inkInfo = { aw, ah, apxDev, ox, oy, apx: this.apx, dpr: this.dpr, heroArtPx: this.heroPx / this.apx, camMode: this.camMode, eye: view.eye, target: view.target };
    }

    // the art grid of the last ink picture, as RGBA bytes, rows bottom to top (the proof reads it: jobs/viewer-ink); which: 'clean'
    // (what is shown), 'resolve' (before the clean pass), '2x' (the 2x picture: its alpha says where a figure is, and how near)
    readArt(which = 'clean') {
      if (!this.isWebGL2 || !this.inkInfo) return null;
      const gl = this.gl, T = which === 'resolve' ? this.tArt : which === '2x' ? this.tInk : this.tArt2;
      const px = new Uint8Array(T.w * T.h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
      gl.readPixels(0, 0, T.w, T.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { w: T.w, h: T.h, px, info: this.inkInfo };
    }

    // Automatic Canvas2D fallback if WebGL2 is unavailable
    _renderCanvas2D(view, animFrameFloat) {
      const ctx = this.ctx2d;
      if (!ctx) return;
      const w = this.canvas.width, h = this.canvas.height;
      ctx.fillStyle = '#131218';
      ctx.fillRect(0, 0, w, h);
      if (!this.model) return;
      const H = this.model.header, B = this.model.buffers;
      const V = view.V;
      const f = view.Pr[5] * h * 0.5;
      const cx = w * 0.5, cy = h * 0.5;

      const pts = [];
      if (H.mode === 'body') {
        this._sampleBones(animFrameFloat);
        const raw = B.splats;
        const step = Math.max(1, Math.floor(H.splatCount / 7500));
        for (let i = 0; i < H.splatCount; i += step) {
          const o = i * 16;
          const b = raw[o + 3] | 0;
          const qx = this.curBoneQ[b * 4], qy = this.curBoneQ[b * 4 + 1], qz = this.curBoneQ[b * 4 + 2], qw = this.curBoneQ[b * 4 + 3];
          const s = this.curBoneT[b * 4 + 3];
          if (s <= 0) continue;
          const lx = raw[o] * s, ly = raw[o + 1] * s, lz = raw[o + 2] * s;
          const tx = 2 * (qy * lz - qz * ly), ty = 2 * (qz * lx - qx * lz), tz2 = 2 * (qx * ly - qy * lx);
          const wx = lx + qw * tx + (qy * tz2 - qz * ty) + this.curBoneT[b * 4];
          const wy = ly + qw * ty + (qz * tx - qx * tz2) + this.curBoneT[b * 4 + 1];
          const wz = lz + qw * tz2 + (qx * ty - qy * tx) + this.curBoneT[b * 4 + 2];
          const vx = V[0] * wx + V[4] * wy + V[8] * wz + V[12];
          const vy = V[1] * wx + V[5] * wy + V[9] * wz + V[13];
          const vz = -(V[2] * wx + V[6] * wy + V[10] * wz + V[14]);
          if (vz < 0.08) continue;
          const role = raw[o + 11] | 0;
          const base = this.palette.baseLinear[role] || [0.5, 0.5, 0.5];
          const rad = Math.max(1.2, (raw[o + 8] * s * 0.55 * f) / vz);
          pts.push([cx + (vx * f) / vz, cy - (vy * f) / vz, vz, rad, base]);
        }
      } else {
        const fi = Math.max(0, Math.min(H.frameCount - 1, Math.floor(animFrameFloat)));
        const s0 = B.fxStart[fi], s1 = B.fxStart[fi + 1], raw = B.fxData;
        for (let i = s0; i < s1; i++) {
          const o = i * 16;
          const wx = raw[o], wy = raw[o + 1], wz = raw[o + 2];
          const vx = V[0] * wx + V[4] * wy + V[8] * wz + V[12];
          const vy = V[1] * wx + V[5] * wy + V[9] * wz + V[13];
          const vz = -(V[2] * wx + V[6] * wy + V[10] * wz + V[14]);
          if (vz < 0.08) continue;
          const rad = Math.max(1.5, (raw[o + 8] * 0.55 * f) / vz);
          pts.push([cx + (vx * f) / vz, cy - (vy * f) / vz, vz, rad, [raw[o + 12], raw[o + 13], raw[o + 14]]]);
        }
      }
      pts.sort((a, b) => b[2] - a[2]);
      for (const p of pts) {
        const c = p[4];
        const r = Math.min(255, Math.round(Math.pow(Math.max(0, c[0]), 1 / 2.2) * 255));
        const g = Math.min(255, Math.round(Math.pow(Math.max(0, c[1]), 1 / 2.2) * 255));
        const b = Math.min(255, Math.round(Math.pow(Math.max(0, c[2]), 1 / 2.2) * 255));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.beginPath();
        ctx.arc(p[0], p[1], p[3], 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Studio Controller (Dressing Room + Full 3D Model Library)
  // -------------------------------------------------------------------------
  const SLOT_META = [
    { key: 'helm', label: 'Helm', icon: '👑' },
    { key: 'body', label: 'Body Armour', icon: '🛡' },
    { key: 'gloves', label: 'Gloves', icon: '🧤' },
    { key: 'boots', label: 'Boots', icon: '🥾' },
    { key: 'belt', label: 'Belt', icon: '⛓' },
    { key: 'weapon', label: 'Weapon', icon: '⚔' },
    { key: 'offhand', label: 'Offhand', icon: '🏮' },
    { key: 'amulet', label: 'Amulet', icon: '📿' },
    { key: 'ring', label: 'Ring', icon: '💍' },
  ];

  const LIB_FILTERS = [
    { id: 'all', label: 'All 3D' },
    { id: 'boss', label: 'Bosses' },
    { id: 'monster', label: 'Monsters' },
    { id: 'summon_prop', label: 'Summons & Traps' },
    { id: 'unique', label: 'Uniques' },
    { id: 'wearable', label: 'Wearables Solo' },
    { id: 'env', label: 'Environment' },
    { id: 'telegraph', label: 'Telegraphs' },
    { id: 'vfx', label: '3D VFX' },
  ];

  const studio = {
    catalog: null,
    renderer: null,
    active: false,
    mode: 'dressing', // 'dressing' | 'library'
    mounted: false,
    rafId: null,
    lastTs: 0,
    fpsSmooth: 60,
    fpsFrames: 0,
    fpsClock: 0,
    reqToken: 0,
    loadMs: 0,
    memCache: new Map(),

    // Animation playback
    animPlaying: true,
    animFrame: 0,
    animSpeed: 1.0,
    animLoop: true,

    // Dressing room config (starts with shipped C2 Voidcaller preset)
    hero: {
      look: 'cloth',
      mastery: 'void',
      set: 'auto',
      helm: 'default',
      body: 'default',
      gloves: 'default',
      boots: 'default',
      belt: 'hero_chain_belt',
      weapon: 'default',
      offhand: 'default',
      amulet: 'disp_lapis_amulet',
      ring: 'disp_moonstone_ring',
      anim: 'hero_idle',
      lod: STUDIO_DEFAULTS.lod,
    },

    // Library state
    libFilter: 'all',
    libQuery: '',
    libSelected: null, // { kind, id, anim, item }

    // Static Hero Picker state
    heroPickFilter: 'all',
    heroPickQuery: '',
    heroPickId: null,
  };

  const HERO_PICK_FILTERS = [
    { id: 'all', label: 'All' },
    { id: 'plain', label: 'Plain Cloth' },
    { id: 'armour', label: 'Base Armours' },
    { id: 'unique', label: 'Uniques' },
    { id: 'kit', label: 'Full Kits' },
  ];

  function isStaticMode() {
    return Boolean(window.__MORTMAIN_STATIC__);
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function ensureCatalog() {
    if (studio.catalog) return studio.catalog;
    const url = isStaticMode()
      ? (window.__MORTMAIN_STATIC__.catalog3dUrl || 'data/catalog3d.json')
      : '/api/3d/catalog';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    studio.catalog = await res.json();
    if (isStaticMode() && studio.catalog.staticLod) {
      studio.hero.lod = studio.catalog.staticLod;
    }
    return studio.catalog;
  }

  function cachePut(key, val) {
    if (studio.memCache.size > 24) {
      const firstKey = studio.memCache.keys().next().value;
      studio.memCache.delete(firstKey);
    }
    studio.memCache.set(key, val);
  }

  async function fetchBinaryModel(urlOrId, isBundleId = false) {
    if (studio.memCache.has(urlOrId)) {
      return { parsed: studio.memCache.get(urlOrId), ms: 0, memCached: true };
    }
    const t0 = performance.now();
    let ab;
    if (isBundleId) {
      if (!window.MortmainBundle) throw new Error('Static bundle loader unavailable');
      ab = await window.MortmainBundle.getArrayBuffer(urlOrId);
    } else {
      const res = await fetch(urlOrId);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      ab = await res.arrayBuffer();
    }
    const parsed = parseMMS3(ab);
    parsed._baseAnim = {
      anim: parsed.header.anim || 'rest',
      boneCount: parsed.header.boneCount,
      frameCount: parsed.header.frameCount,
      fps: parsed.header.fps,
      duration: parsed.header.duration,
      loop: parsed.header.loop,
      bones: parsed.buffers.bones,
      lightTrack: parsed.buffers.lightTrack || null,
    };
    const ms = Math.round(performance.now() - t0);
    cachePut(urlOrId, parsed);
    return { parsed, ms, memCached: false };
  }

  async function fetchStaticBoneTrack(trackId) {
    const key = 'track:' + trackId;
    if (studio.memCache.has(key)) {
      return { track: studio.memCache.get(key), ms: 0 };
    }
    const t0 = performance.now();
    const ab = await window.MortmainBundle.getArrayBuffer(trackId);
    const track = parseMMB3(ab);
    const ms = Math.round(performance.now() - t0);
    cachePut(key, track);
    return { track, ms };
  }

  function applyBoneTrackToModel(parsed, trackOrBase) {
    if (!parsed || !trackOrBase) return;
    if (trackOrBase.header && trackOrBase.buffers) {
      const th = trackOrBase.header;
      parsed.header.anim = th.anim || 'rest';
      parsed.header.boneCount = th.boneCount;
      parsed.header.frameCount = th.frameCount;
      parsed.header.fps = th.fps;
      parsed.header.duration = th.duration;
      parsed.header.loop = Boolean(th.loop);
      parsed.buffers.bones = trackOrBase.buffers.bones;
      if (trackOrBase.buffers.lightTrack) parsed.buffers.lightTrack = trackOrBase.buffers.lightTrack;
      else delete parsed.buffers.lightTrack;
    } else {
      parsed.header.anim = trackOrBase.anim || 'rest';
      parsed.header.boneCount = trackOrBase.boneCount;
      parsed.header.frameCount = trackOrBase.frameCount;
      parsed.header.fps = trackOrBase.fps;
      parsed.header.duration = trackOrBase.duration;
      parsed.header.loop = Boolean(trackOrBase.loop);
      parsed.buffers.bones = trackOrBase.bones;
      if (trackOrBase.lightTrack) parsed.buffers.lightTrack = trackOrBase.lightTrack;
      else delete parsed.buffers.lightTrack;
    }
  }

  function buildStageMarkup() {
    return `
      <div class="studio3d-shell" id="studio3dShell">
        <aside class="studio3d-left" id="studio3dLeft"></aside>
        <section class="studio3d-stage" id="studio3dStage">
          <canvas id="studio3dCanvas"></canvas>

          <!-- Top-left model title + brief -->
          <div class="s3d-title-overlay" id="s3dTitleOverlay">
            <div class="s3d-title-main" id="s3dModelTitle">Occultist Hero</div>
            <div class="s3d-title-sub" id="s3dModelSub">Loading real-time 3D Gaussian splats…</div>
          </div>

          <!-- Top-center camera pills: the game's camera first (the default), then the free orbit's views ("Inspect") -->
          <div class="s3d-cam-bar" id="s3dCamBar">
            <button class="s3d-pill${STUDIO_DEFAULTS.camera === 'game' ? ' active' : ''}" data-cam="game" title="The game's camera: pitch 60°, field 30°, the hero at his play size (90 px, 45 art pixels)">In game</button>
            <button class="s3d-pill${STUDIO_DEFAULTS.camera === 'game' ? '' : ' active'}" data-cam="hero34" title="Inspect: orbit and zoom freely (in the ink the art pixel stays 2 CSS px)">Inspect</button>
            <button class="s3d-pill" data-cam="front">Front</button>
            <button class="s3d-pill" data-cam="side">Side</button>
            <button class="s3d-pill" data-cam="back">Back</button>
            <button class="s3d-pill" data-cam="top">Top</button>
            <button class="s3d-pill" data-cam="closeup">Close-Up</button>
            <span class="s3d-sep"></span>
            <button class="s3d-pill" id="s3dTurntableBtn" title="Auto-Turntable">↻ Spin</button>
            <button class="s3d-pill" data-cam="reset" title="Reset Camera (R)">Reset</button>
          </div>

          <!-- Top-right render controls -->
          <div class="s3d-render-bar">
            <div class="s3d-seg" title="Finish: the ink is the game's (ART-023); the painterly is kept only for comparison">
              <button class="s3d-seg-btn${STUDIO_DEFAULTS.finish === 'ink' ? ' active' : ''}" id="s3dFinInk">Ink (game)</button>
              <button class="s3d-seg-btn${STUDIO_DEFAULTS.finish === 'ink' ? '' : ' active'}" id="s3dFinPaint">Painterly (compare)</button>
            </div>
            <div class="s3d-seg" title="Lighting Rig">
              <button class="s3d-seg-btn${STUDIO_DEFAULTS.lightRig === 'game' ? ' active' : ''}" id="s3dLightGame">Game light</button>
              <button class="s3d-seg-btn${STUDIO_DEFAULTS.lightRig === 'game' ? '' : ' active'}" id="s3dLightStudio">Studio light</button>
            </div>
            <div class="s3d-seg" id="s3dLodGroup" title="Splat Detail Level: Game = the level the game draws the body at in play (the hero and the horde L2, elites and bosses L3)">
              ${isStaticMode()
                ? `<button class="s3d-seg-btn active" data-lod="${studio.catalog?.staticLod || 2}" disabled>${String(studio.catalog?.staticLod || 2) === 'play' ? 'Game level' : 'L' + (studio.catalog?.staticLod || 2)}</button>`
                : ['play', 1, 2, 3].map((l) => `<button class="s3d-seg-btn${String(studio.hero.lod) === String(l) ? ' active' : ''}" data-lod="${l}">${l === 'play' ? 'Game' : 'L' + l}</button>`).join('')}
            </div>
            <button class="s3d-pill" id="s3dBonesBtn" title="Toggle Skeleton Bone Overlay">Bones</button>
            <button class="s3d-pill active" id="s3dPedestalBtn" title="Toggle Turntable Pedestal">Stage</button>
            <label class="s3d-scale-wrap" title="Splat Scale Multiplier">
              <span>Size</span>
              <input type="range" id="s3dSplatScale" min="0.7" max="1.4" step="0.05" value="1.0">
            </label>
          </div>

          <!-- Loading indicator -->
          <div class="s3d-loading" id="s3dLoading">
            <span class="s3d-spinner"></span>
            <span id="s3dLoadingText">Evaluating 3D Gaussian splats…</span>
          </div>

          <!-- Controls hint + Live GPU stats -->
          <div class="s3d-hud-row">
            <div class="s3d-hint" id="s3dHint">In game: drag turns the figure · scroll or pinch opens Inspect (orbit, zoom, Shift+drag pans)</div>
            <div class="s3d-stats" id="s3dStats">—</div>
          </div>

          <!-- Bottom animation bar -->
          <div class="s3d-anim-bar" id="s3dAnimBar">
            <button class="s3d-play-btn" id="s3dAnimPlay" title="Play / Pause (Space)">❚❚</button>
            <select class="s3d-anim-select" id="s3dAnimSelect" title="Select Animation"></select>
            <div class="s3d-scrub">
              <input type="range" id="s3dAnimScrub" min="0" max="23" step="0.05" value="0">
              <span class="s3d-frame-readout" id="s3dFrameReadout">0 / 24</span>
            </div>
            <div class="s3d-seg" id="s3dSpeedGroup">
              <button class="s3d-seg-btn" data-spd="0.25">0.25×</button>
              <button class="s3d-seg-btn" data-spd="0.5">0.5×</button>
              <button class="s3d-seg-btn active" data-spd="1">1×</button>
              <button class="s3d-seg-btn" data-spd="1.5">1.5×</button>
            </div>
            <button class="s3d-pill active" id="s3dLoopBtn" title="Toggle Loop">Loop</button>
          </div>
        </section>
      </div>
    `;
  }

  function getFilteredHeroPicks() {
    const picks = studio.catalog?.staticHeroPicks || [];
    const f = studio.heroPickFilter || 'all';
    const q = (studio.heroPickQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    return picks.filter((p) => {
      if (f !== 'all' && p.group !== f) return false;
      if (!q.length) return true;
      const hay = `${p.title} ${p.subtitle || ''} ${p.group} ${p.badge || ''} ${p.slot || ''} ${p.id}`.toLowerCase();
      return q.every((t) => hay.includes(t));
    });
  }

  function renderHeroPickerList() {
    const listEl = document.getElementById('s3dHeroPickList');
    if (!listEl) return;
    const picks = getFilteredHeroPicks();
    if (!picks.length) {
      listEl.innerHTML = '<div class="s3d-lib-empty">No hero looks match that filter.</div>';
      return;
    }
    listEl.innerHTML = picks.map((p) => {
      const active = studio.heroPickId === p.id;
      const badge = p.group === 'unique'
        ? '<span class="s3d-uniq-badge">UNIQUE</span>'
        : p.group === 'kit'
          ? '<span class="s3d-tag-vfx">FULL KIT</span>'
          : p.group === 'armour'
            ? `<span class="s3d-tag-env">${esc(p.badge || 'ARMOUR')}</span>`
            : `<span class="s3d-tag-cat">${esc(p.badge || 'CLOTH')}</span>`;
      return `
        <button class="s3d-lib-item${active ? ' active' : ''}${p.group === 'unique' ? ' is-unique' : ''}" data-pick-id="${esc(p.id)}">
          <div class="s3d-lib-item-top">
            <span class="s3d-lib-title">${esc(p.title)}</span>
            ${badge}
          </div>
          <div class="s3d-lib-item-sub">
            <span>${esc(p.subtitle || p.anim || '')}</span>
            ${p.slot ? `<span class="s3d-anim-cnt">${esc(p.slot)}</span>` : ''}
          </div>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('[data-pick-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        studio.heroPickId = btn.dataset.pickId;
        const pick = (studio.catalog?.staticHeroPicks || []).find((x) => x.id === studio.heroPickId);
        if (pick) studio.hero.anim = pick.anim || 'hero_idle';
        renderHeroPickerList();
        loadHero(true);
      });
    });
  }

  function renderLeftPanel() {
    const left = document.getElementById('studio3dLeft');
    if (!left || !studio.catalog) return;

    if (studio.mode === 'dressing' && isStaticMode()) {
      const picks = studio.catalog.staticHeroPicks || [];
      if (!studio.heroPickId && picks.length) {
        studio.heroPickId = picks[0].id;
        studio.hero.anim = picks[0].anim || 'hero_idle';
      }
      const counts = {
        all: picks.length,
        plain: picks.filter((p) => p.group === 'plain').length,
        armour: picks.filter((p) => p.group === 'armour').length,
        unique: picks.filter((p) => p.group === 'unique').length,
        kit: picks.filter((p) => p.group === 'kit').length,
      };
      const filtersHtml = HERO_PICK_FILTERS.map((f) => `
        <button class="s3d-chip${studio.heroPickFilter === f.id ? ' active' : ''}" data-hpfilter="${esc(f.id)}">
          ${esc(f.label)} <span class="s3d-cnt">${counts[f.id] ?? 0}</span>
        </button>
      `).join('');

      left.innerHTML = `
        <div class="s3d-panel-hdr">
          <h2>Occultist Hero Picker</h2>
          <span class="s3d-slot-cnt">${picks.length} looks</span>
        </div>
        <div class="s3d-section">
          <input type="text" class="s3d-lib-search" id="s3dHeroPickSearch" placeholder="Filter cloth, armour, uniques, kits…" value="${esc(studio.heroPickQuery)}" autocomplete="off" spellcheck="false">
          <div class="s3d-chips-row" style="margin-top:8px">${filtersHtml}</div>
        </div>
        <div class="s3d-lib-list" id="s3dHeroPickList"></div>
      `;

      const searchEl = left.querySelector('#s3dHeroPickSearch');
      searchEl.addEventListener('input', () => {
        studio.heroPickQuery = searchEl.value;
        renderHeroPickerList();
      });
      left.querySelectorAll('[data-hpfilter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          studio.heroPickFilter = btn.dataset.hpfilter;
          renderLeftPanel();
        });
      });
      renderHeroPickerList();
      return;
    }

    if (studio.mode === 'dressing') {
      const hd = studio.catalog.heroDressing;
      const presetsHtml = hd.presets.map((p) => `
        <button class="s3d-preset-btn" data-preset="${esc(p.id)}" title="${esc(p.desc)}">${esc(p.label)}</button>
      `).join('');

      const looksHtml = hd.looks.map((l) => `
        <button class="s3d-chip${studio.hero.look === l.id ? ' active' : ''}" data-look="${esc(l.id)}">${esc(l.title)}</button>
      `).join('');

      const masteriesHtml = hd.masteries.map((m) => `
        <button class="s3d-chip${studio.hero.mastery === m.id ? ' active' : ''}" data-mastery="${esc(m.id)}">
          <span class="s3d-dot" style="background:${esc(m.color)}"></span>${esc(m.title)}
        </button>
      `).join('');

      const holdsHtml = hd.holds.map((h) => `
        <button class="s3d-chip${studio.hero.set === h.id ? ' active' : ''}" data-hold="${esc(h.id)}">${esc(h.title)}</button>
      `).join('');

      const slotsHtml = SLOT_META.map((sm) => {
        const opts = hd.slots[sm.key] || [];
        const cur = studio.hero[sm.key] || opts[0]?.id || 'default';
        const curObj = opts.find((o) => o.id === cur) || opts[0];
        const isUniq = curObj && curObj.isUnique;
        const uniquesCount = opts.filter((o) => o.isUnique).length;
        const optionsMarkup = opts.map((o) => {
          const prefix = o.isUnique ? '★ ' : '';
          const tag = o.badge && o.badge !== 'Base' && o.badge !== 'None' && o.badge !== 'Auto' ? ` [${o.badge}]` : '';
          return `<option value="${esc(o.id)}"${o.id === cur ? ' selected' : ''}>${esc(prefix + o.title + tag)}</option>`;
        }).join('');
        return `
          <div class="s3d-slot-card${isUniq ? ' is-unique' : ''}">
            <div class="s3d-slot-head">
              <span class="s3d-slot-name"><span class="s3d-slot-ico">${sm.icon}</span>${esc(sm.label)}</span>
              <span class="s3d-slot-meta">
                ${isUniq ? '<span class="s3d-uniq-badge">UNIQUE</span>' : ''}
                ${uniquesCount ? `<span class="s3d-slot-cnt">${opts.length} (${uniquesCount}★)</span>` : `<span class="s3d-slot-cnt">${opts.length}</span>`}
              </span>
            </div>
            <select class="s3d-slot-select" data-slot="${esc(sm.key)}">${optionsMarkup}</select>
          </div>
        `;
      }).join('');

      left.innerHTML = `
        <div class="s3d-panel-hdr">
          <h2>Occultist Dressing Room</h2>
          <button class="s3d-rand-btn" id="s3dRandomizeBtn" title="Randomize wearable loadout across all 9 slots">🎲 Randomize</button>
        </div>
        <div class="s3d-section">
          <div class="s3d-sec-lbl">One-Click Showcase Kits</div>
          <div class="s3d-presets-grid">${presetsHtml}</div>
        </div>
        <div class="s3d-section">
          <div class="s3d-sec-lbl">Base Foundation</div>
          <div class="s3d-chips-row">${looksHtml}</div>
        </div>
        <div class="s3d-section">
          <div class="s3d-sec-lbl">Mastery &amp; Companion</div>
          <div class="s3d-chips-row">${masteriesHtml}</div>
        </div>
        <div class="s3d-section">
          <div class="s3d-sec-lbl">Weapon Grip Hold</div>
          <div class="s3d-chips-row">${holdsHtml}</div>
        </div>
        <div class="s3d-section s3d-slots-section">
          <div class="s3d-sec-lbl">Equipped Wearables · All 9 Slots (★ = Unique)</div>
          <div class="s3d-slots-list">${slotsHtml}</div>
        </div>
      `;

      left.querySelector('#s3dRandomizeBtn').addEventListener('click', randomizeHero);
      left.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = hd.presets.find((x) => x.id === btn.dataset.preset);
          if (!p) return;
          Object.assign(studio.hero, p.config);
          renderLeftPanel();
          loadHero(true);
        });
      });
      left.querySelectorAll('[data-look]').forEach((btn) => {
        btn.addEventListener('click', () => {
          studio.hero.look = btn.dataset.look;
          renderLeftPanel();
          loadHero(true);
        });
      });
      left.querySelectorAll('[data-mastery]').forEach((btn) => {
        btn.addEventListener('click', () => {
          studio.hero.mastery = btn.dataset.mastery;
          renderLeftPanel();
          loadHero(true);
        });
      });
      left.querySelectorAll('[data-hold]').forEach((btn) => {
        btn.addEventListener('click', () => {
          studio.hero.set = btn.dataset.hold;
          renderLeftPanel();
          loadHero(true);
        });
      });
      left.querySelectorAll('.s3d-slot-select').forEach((sel) => {
        sel.addEventListener('change', () => {
          const slot = sel.dataset.slot;
          studio.hero[slot] = sel.value;
          if (slot === 'weapon') {
            const opt = (hd.slots.weapon || []).find((x) => x.id === sel.value);
            if (opt && opt.hold === 'twohand') studio.hero.offhand = 'none';
            if (studio.hero.set !== 'auto') studio.hero.set = 'auto';
          }
          if (slot === 'offhand' && sel.value !== 'none' && sel.value !== 'default') {
            const wOpt = (hd.slots.weapon || []).find((x) => x.id === studio.hero.weapon);
            if (wOpt && wOpt.hold === 'twohand') studio.hero.weapon = 'sceptre_1h';
            if (studio.hero.set !== 'auto') studio.hero.set = 'auto';
          }
          renderLeftPanel();
          loadHero(true);
        });
      });
    } else {
      // Mode B: Full 3D Model Library
      const cat = studio.catalog;
      const allItems = [
        ...cat.bodies,
        ...cat.displayItems,
        ...cat.env,
        ...cat.telegraph,
        ...cat.vfx,
      ];
      const counts = {
        all: allItems.length,
        boss: cat.bodies.filter((b) => b.category === 'boss').length,
        monster: cat.bodies.filter((b) => b.category === 'monster').length,
        summon_prop: cat.bodies.filter((b) => b.category === 'summon_prop' || b.category === 'hero').length,
        unique: cat.bodies.filter((b) => b.isUnique).length + cat.displayItems.filter((d) => d.isUnique).length,
        wearable: cat.bodies.filter((b) => b.category === 'wearable').length + cat.displayItems.filter((d) => !d.isUnique).length,
        env: cat.env.length,
        telegraph: cat.telegraph.length,
        vfx: cat.vfx.length,
      };
      const filtersHtml = LIB_FILTERS.map((f) => `
        <button class="s3d-chip${studio.libFilter === f.id ? ' active' : ''}" data-lfilter="${esc(f.id)}">
          ${esc(f.label)} <span class="s3d-cnt">${counts[f.id] ?? 0}</span>
        </button>
      `).join('');

      left.innerHTML = `
        <div class="s3d-panel-hdr">
          <h2>3D Model &amp; VFX Library</h2>
          <span class="s3d-slot-cnt">${allItems.length} 3D assets</span>
        </div>
        <div class="s3d-section">
          <input type="text" class="s3d-lib-search" id="s3dLibSearch" placeholder="Filter bosses, Void Bolt, uniques, VFX…" value="${esc(studio.libQuery)}" autocomplete="off" spellcheck="false">
          <div class="s3d-chips-row" style="margin-top:8px">${filtersHtml}</div>
        </div>
        <div class="s3d-lib-list" id="s3dLibList"></div>
      `;

      const searchEl = left.querySelector('#s3dLibSearch');
      searchEl.addEventListener('input', () => {
        studio.libQuery = searchEl.value;
        renderLibraryList();
      });
      left.querySelectorAll('[data-lfilter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          studio.libFilter = btn.dataset.lfilter;
          renderLeftPanel();
        });
      });
      renderLibraryList();
    }
  }

  function getFilteredLibraryItems() {
    const cat = studio.catalog;
    if (!cat) return [];
    let pool;
    const f = studio.libFilter;
    if (f === 'boss') pool = cat.bodies.filter((b) => b.category === 'boss');
    else if (f === 'monster') pool = cat.bodies.filter((b) => b.category === 'monster');
    else if (f === 'summon_prop') pool = cat.bodies.filter((b) => b.category === 'summon_prop' || b.category === 'hero');
    else if (f === 'unique') pool = [...cat.bodies.filter((b) => b.isUnique), ...cat.displayItems.filter((d) => d.isUnique)];
    else if (f === 'wearable') pool = [...cat.bodies.filter((b) => b.category === 'wearable'), ...cat.displayItems.filter((d) => !d.isUnique)];
    else if (f === 'env') pool = cat.env;
    else if (f === 'telegraph') pool = cat.telegraph;
    else if (f === 'vfx') pool = cat.vfx;
    else pool = [...cat.bodies, ...cat.displayItems, ...cat.env, ...cat.telegraph, ...cat.vfx];

    const q = studio.libQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!q.length) return pool;
    return pool.filter((item) => {
      const hay = `${item.title} ${item.id} ${item.unit || ''} ${item.kind} ${item.category || ''} ${item.slot || ''} ${item.light || ''} ${item.brief || ''}`.toLowerCase();
      return q.every((t) => hay.includes(t));
    });
  }

  function renderLibraryList() {
    const listEl = document.getElementById('s3dLibList');
    if (!listEl) return;
    const items = getFilteredLibraryItems();
    const maxShow = 220;
    const shown = items.slice(0, maxShow);
    const sel = studio.libSelected;

    if (!shown.length) {
      listEl.innerHTML = '<div class="s3d-lib-empty">No 3D assets match that filter.</div>';
      return;
    }

    listEl.innerHTML = shown.map((it) => {
      const active = sel && sel.kind === it.kind && sel.id === it.id;
      const badge = it.isUnique
        ? '<span class="s3d-uniq-badge">UNIQUE</span>'
        : it.kind === 'vfx'
          ? `<span class="s3d-tag-vfx">${esc(it.light || 'vfx')}</span>`
          : it.kind === 'telegraph'
            ? '<span class="s3d-tag-danger">TELEGRAPH</span>'
            : it.kind === 'env'
              ? '<span class="s3d-tag-env">ENV</span>'
              : `<span class="s3d-tag-cat">${esc(it.category || it.role || '3D')}</span>`;
      const animBadge = it.anims && it.anims.length ? `<span class="s3d-anim-cnt">${it.anims.length} anims</span>` : '';
      return `
        <button class="s3d-lib-item${active ? ' active' : ''}${it.isUnique ? ' is-unique' : ''}" data-kind="${esc(it.kind)}" data-id="${esc(it.id)}">
          <div class="s3d-lib-item-top">
            <span class="s3d-lib-title">${esc(it.title)}</span>
            ${badge}
          </div>
          <div class="s3d-lib-item-sub">
            <span>${esc(it.unit || it.id)}</span>
            ${animBadge}
          </div>
        </button>
      `;
    }).join('') + (items.length > maxShow ? `<div class="s3d-lib-more">Showing ${maxShow} of ${items.length} — type in filter box to narrow results</div>` : '');

    listEl.querySelectorAll('.s3d-lib-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.kind;
        const id = btn.dataset.id;
        const item = shown.find((x) => x.kind === kind && x.id === id);
        let defaultAnim = '';
        if (item && item.anims && item.anims.length) {
          const idle = item.anims.find((a) => /idle/i.test(a.stem)) || item.anims[0];
          defaultAnim = idle.stem;
        }
        studio.libSelected = { kind, id, anim: defaultAnim, item };
        renderLibraryList();
        loadLibraryModel(false);
      });
    });
  }

  function randomizeHero() {
    const slots = studio.catalog.heroDressing.slots;
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const nonEmpty = (key) => (slots[key] || []).filter((x) => x.id !== 'none');
    studio.hero.look = pick(['cloth', 'plate', 'bone']);
    studio.hero.mastery = pick(['void', 'necro', 'hex']);
    studio.hero.set = 'auto';
    for (const k of ['helm', 'body', 'gloves', 'boots', 'belt', 'weapon', 'amulet', 'ring']) {
      const pool = nonEmpty(k);
      if (pool.length) studio.hero[k] = pick(pool).id;
    }
    const wOpt = (slots.weapon || []).find((x) => x.id === studio.hero.weapon);
    if (wOpt && wOpt.hold === 'twohand') {
      studio.hero.offhand = 'none';
    } else {
      studio.hero.offhand = pick(slots.offhand || [{ id: 'default' }]).id;
    }
    renderLeftPanel();
    loadHero(true);
  }

  function populateAnimBar(animsList, selectedStem, isFx, fxHeader) {
    const sel = document.getElementById('s3dAnimSelect');
    const scrub = document.getElementById('s3dAnimScrub');
    const bar = document.getElementById('s3dAnimBar');
    if (!sel || !scrub || !bar) return;

    if (isFx) {
      sel.innerHTML = `<option value="fx">3D Effect Sequence (${fxHeader.frameCount} frames · ${fxHeader.fps} fps)</option>`;
      sel.disabled = true;
      scrub.max = Math.max(0, fxHeader.frameCount - 1);
      scrub.value = 0;
      studio.animFrame = 0;
      studio.animPlaying = true;
      syncPlayBtn();
      return;
    }

    sel.disabled = false;
    if (studio.mode === 'dressing') {
      const allHeroAnims = studio.catalog?.heroDressing?.anims || [];
      let availAnims = allHeroAnims;
      if (isStaticMode()) {
        const curSet = studio.renderer?.model?.header?.equipped?.set || 'staff';
        const availTracks = studio.catalog?.staticHeroTracks?.[curSet] || [];
        const availSet = new Set(availTracks);
        availAnims = allHeroAnims.filter((a) => availSet.has(a.stem) || a.stem === selectedStem);
      }
      const groups = new Map();
      for (const a of availAnims) {
        const g = a.category || 'Other';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(a);
      }
      let html = isStaticMode()
        ? ''
        : `<option value="rest"${selectedStem === 'rest' ? ' selected' : ''}>Rest / T-Stand Pose</option>`;
      for (const [g, list] of groups.entries()) {
        html += `<optgroup label="${esc(g)}">`;
        for (const a of list) {
          html += `<option value="${esc(a.stem)}"${a.stem === selectedStem ? ' selected' : ''}>${esc(a.title)}</option>`;
        }
        html += '</optgroup>';
      }
      if (!html) {
        html = `<option value="${esc(selectedStem || 'hero_idle')}">${esc(selectedStem || 'Idle')}</option>`;
        sel.disabled = true;
      }
      sel.innerHTML = html;
    } else if (animsList && animsList.length) {
      let avail = animsList;
      if (isStaticMode() && studio.libSelected) {
        const bodyTracks = studio.catalog?.staticBodyTracks?.[studio.libSelected.id] || [];
        const baseAnim = studio.renderer?.model?._baseAnim?.anim || '';
        const tSet = new Set(bodyTracks);
        avail = animsList.filter((a) => tSet.has(a.stem) || a.stem === baseAnim);
      }
      if (avail.length) {
        const restOpt = isStaticMode()
          ? ''
          : `<option value="rest"${!selectedStem || selectedStem === 'rest' ? ' selected' : ''}>Rest / Stand Pose</option>`;
        sel.innerHTML = restOpt +
          avail.map((a) => `<option value="${esc(a.stem)}"${a.stem === selectedStem ? ' selected' : ''}>${esc(a.title)}</option>`).join('');
      } else {
        sel.innerHTML = '<option value="rest">Static 3D Model (Orbit &amp; Inspect)</option>';
        sel.disabled = true;
      }
    } else {
      sel.innerHTML = '<option value="rest">Static 3D Model (Orbit &amp; Inspect)</option>';
      sel.disabled = true;
    }
    const fc = studio.renderer?.model?.header?.frameCount || 1;
    scrub.max = Math.max(0, fc - 1);
    scrub.value = 0;
    studio.animFrame = 0;
    studio.animPlaying = fc > 1;
    syncPlayBtn();
  }

  function syncPlayBtn() {
    const btn = document.getElementById('s3dAnimPlay');
    if (btn) btn.textContent = studio.animPlaying ? '❚❚' : '▶';
  }

  function setLoading(on, msg = 'Evaluating 3D Gaussian splats…') {
    const el = document.getElementById('s3dLoading');
    const txt = document.getElementById('s3dLoadingText');
    if (el) el.classList.toggle('show', Boolean(on));
    if (txt) txt.textContent = msg;
  }

  function updateTitleOverlay(header) {
    const tEl = document.getElementById('s3dModelTitle');
    const sEl = document.getElementById('s3dModelSub');
    if (!tEl || !sEl || !header) return;
    tEl.textContent = header.title || header.id;
    const parts = [];
    if (header.unit) parts.push(header.unit);
    if (header.equipped?.set) parts.push(`Hold: ${header.equipped.set}`);
    if (header.lod) parts.push(`LOD ${header.lod}`);
    if (header.bake?.bake_hash) parts.push(`bake:${header.bake.bake_hash}`);
    if (header.bake?.source) parts.push(header.bake.source);
    if (header.brief) parts.push(header.brief.slice(0, 140) + (header.brief.length > 140 ? '…' : ''));
    sEl.textContent = parts.join('  ·  ');
  }

  async function loadHero(keepCamera = true, requestedAnim = null) {
    const token = ++studio.reqToken;
    setLoading(true, isStaticMode() ? 'Loading hero look…' : 'Composing Occultist & equipped wearables…');
    try {
      if (isStaticMode()) {
        const picks = studio.catalog?.staticHeroPicks || [];
        const pick = picks.find((p) => p.id === studio.heroPickId) || picks[0];
        if (!pick) throw new Error('No static hero presets exported');
        studio.heroPickId = pick.id;
        const { parsed, ms } = await fetchBinaryModel(pick.bundleId, true);
        if (token !== studio.reqToken) return;
        let totalMs = ms;
        const wantAnim = requestedAnim || pick.anim || parsed._baseAnim?.anim || 'hero_idle';
        if (wantAnim === parsed._baseAnim?.anim) {
          applyBoneTrackToModel(parsed, parsed._baseAnim);
        } else {
          const curSet = parsed.header?.equipped?.set || 'staff';
          const trackId = `track:hero:${curSet}:${wantAnim}`;
          if (window.MortmainBundle && window.MortmainBundle.has(trackId)) {
            const tr = await fetchStaticBoneTrack(trackId);
            if (token !== studio.reqToken) return;
            totalMs += tr.ms;
            applyBoneTrackToModel(parsed, tr.track);
          } else {
            applyBoneTrackToModel(parsed, parsed._baseAnim);
          }
        }
        studio.hero.anim = parsed.header.anim || wantAnim;
        studio.loadMs = totalMs;
        const hdr = { ...parsed.header, title: pick.title, brief: pick.subtitle || parsed.header.brief };
        studio.renderer.setModel(parsed, keepCamera);
        updateTitleOverlay(hdr);
        populateAnimBar(null, parsed.header.anim || studio.hero.anim, false, null);
        setLoading(false);
        return;
      }

      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(studio.hero)) qs.set(k, String(v));
      const { parsed, ms } = await fetchBinaryModel(`/api/3d/hero?${qs.toString()}`);
      if (token !== studio.reqToken) return;
      studio.loadMs = ms;
      studio.renderer.setModel(parsed, keepCamera);
      updateTitleOverlay(parsed.header);
      populateAnimBar(null, parsed.header.anim || studio.hero.anim, false, null);
      setLoading(false);
    } catch (err) {
      if (token !== studio.reqToken) return;
      setLoading(true, 'Error: ' + err.message);
    }
  }

  async function loadLibraryModel(keepCamera = false) {
    const sel = studio.libSelected;
    if (!sel) return;
    const token = ++studio.reqToken;
    setLoading(true, `Loading ${sel.item?.title || sel.id}…`);
    try {
      if (isStaticMode()) {
        const bundleId = sel.item?.bundleId || `model:${sel.kind}:${sel.id}`;
        const { parsed, ms } = await fetchBinaryModel(bundleId, true);
        if (token !== studio.reqToken) return;
        let totalMs = ms;
        if (parsed.header.mode === 'body') {
          const wantAnim = sel.anim || parsed._baseAnim?.anim || 'rest';
          if (wantAnim === parsed._baseAnim?.anim) {
            applyBoneTrackToModel(parsed, parsed._baseAnim);
          } else if (wantAnim && wantAnim !== 'rest') {
            const trackId = `track:body:${sel.id}:${wantAnim}`;
            if (window.MortmainBundle && window.MortmainBundle.has(trackId)) {
              const tr = await fetchStaticBoneTrack(trackId);
              if (token !== studio.reqToken) return;
              totalMs += tr.ms;
              applyBoneTrackToModel(parsed, tr.track);
            } else {
              applyBoneTrackToModel(parsed, parsed._baseAnim);
            }
          } else {
            applyBoneTrackToModel(parsed, parsed._baseAnim);
          }
          sel.anim = parsed.header.anim || wantAnim;
        }
        studio.loadMs = totalMs;
        studio.renderer.setModel(parsed, keepCamera);
        updateTitleOverlay(parsed.header);
        populateAnimBar(sel.item?.anims || [], sel.anim || 'rest', parsed.header.mode === 'fx', parsed.header);
        setLoading(false);
        return;
      }

      const qs = new URLSearchParams({
        kind: sel.kind,
        id: sel.id,
        lod: String(studio.hero.lod || 1),
      });
      if (sel.anim && sel.anim !== 'rest') qs.set('anim', sel.anim);
      const { parsed, ms } = await fetchBinaryModel(`/api/3d/model?${qs.toString()}`);
      if (token !== studio.reqToken) return;
      studio.loadMs = ms;
      studio.renderer.setModel(parsed, keepCamera);
      updateTitleOverlay(parsed.header);
      populateAnimBar(sel.item?.anims || [], sel.anim || 'rest', parsed.header.mode === 'fx', parsed.header);
      setLoading(false);
    } catch (err) {
      if (token !== studio.reqToken) return;
      setLoading(true, 'Error: ' + err.message);
    }
  }

  function bindViewportInteractions(canvas) {
    const activePointers = new Map(); // pointerId -> { x, y, type }
    let dragMode = null; // 'orbit' | 'pan' | 'pinch'
    let lastX = 0, lastY = 0;
    let pinchDist = 0, midX = 0, midY = 0;

    function stopAutoRotate() {
      if (studio.renderer && studio.renderer.cam.autoRotate) {
        studio.renderer.cam.autoRotate = false;
        const sb = document.getElementById('s3dTurntableBtn');
        if (sb) sb.classList.remove('active');
      }
    }

    // the game camera turns the figure only (its pitch, field and scale are the game's); a zoom, a pinch or a pan opens Inspect
    function toInspect() {
      if (studio.renderer && studio.renderer.camMode === 'game') studio.renderer.setCamMode('inspect');
    }

    function applyPanDelta(dx, dy) {
      toInspect();
      const cam = studio.renderer.cam;
      const panScale = cam.tDist * 0.0014;
      const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
      cam.tTarget[0] -= dx * panScale * cy;
      cam.tTarget[2] += dx * panScale * sy;
      cam.tTarget[1] += dy * panScale;
    }

    function syncTwoFingerGesture() {
      const pts = [...activePointers.values()];
      if (pts.length >= 2) {
        dragMode = 'pinch';
        pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        midX = (pts[0].x + pts[1].x) * 0.5;
        midY = (pts[0].y + pts[1].y) * 0.5;
        stopAutoRotate();
      }
    }

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      try { canvas.setPointerCapture(e.pointerId); } catch {}
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      if (activePointers.size === 1) {
        if (e.pointerType === 'mouse') {
          dragMode = (e.button === 2 || e.button === 1 || e.shiftKey) ? 'pan' : 'orbit';
        } else {
          dragMode = 'orbit';
        }
        lastX = e.clientX;
        lastY = e.clientY;
        if (dragMode === 'orbit') stopAutoRotate();
      } else if (activePointers.size >= 2) {
        syncTwoFingerGesture();
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!activePointers.has(e.pointerId) || !studio.renderer) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      const cam = studio.renderer.cam;

      if (activePointers.size >= 2) {
        const pts = [...activePointers.values()];
        const nd = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const nmx = (pts[0].x + pts[1].x) * 0.5;
        const nmy = (pts[0].y + pts[1].y) * 0.5;
        if (pinchDist > 4) {
          toInspect();
          const factor = pinchDist / Math.max(10, nd);
          cam.tDist = Math.max(0.32, Math.min(35.0, cam.tDist * factor));
        }
        applyPanDelta(nmx - midX, nmy - midY);
        pinchDist = nd;
        midX = nmx;
        midY = nmy;
        return;
      }

      if (!dragMode || dragMode === 'pinch') return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (dragMode === 'orbit') {
        cam.tYaw -= dx * 0.0085;
        if (studio.renderer.camMode !== 'game') cam.tPitch = Math.max(-1.42, Math.min(1.48, cam.tPitch + dy * 0.008));
      } else if (dragMode === 'pan') {
        applyPanDelta(dx, dy);
      }
    });

    const endPointer = (e) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) {
        dragMode = null;
        pinchDist = 0;
      } else if (activePointers.size === 1) {
        const rem = activePointers.values().next().value;
        dragMode = 'orbit';
        lastX = rem.x;
        lastY = rem.y;
        pinchDist = 0;
      } else {
        syncTwoFingerGesture();
      }
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!studio.renderer) return;
      toInspect();
      const cam = studio.renderer.cam;
      const factor = Math.exp(e.deltaY * 0.0015);
      cam.tDist = Math.max(0.32, Math.min(35.0, cam.tDist * factor));
    }, { passive: false });

    canvas.addEventListener('dblclick', () => {
      if (studio.renderer) studio.renderer.setPresetView('reset');
    });
  }

  function resizeCanvas() {
    const canvas = document.getElementById('studio3dCanvas');
    const stage = document.getElementById('studio3dStage');
    if (!canvas || !stage) return;
    // the canvas holds exactly its CSS size times the screen's density (up to 3), so that the ink's art pixels are squares of
    // whole device pixels: 2 CSS px are 4 device pixels at density 2, 6 at density 3 (the browser never rescales it)
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
    const r = stage.getBoundingClientRect();
    const w = Math.max(160, Math.floor(r.width * dpr));
    const h = Math.max(160, Math.floor(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = (w / dpr) + 'px';
      canvas.style.height = (h / dpr) + 'px';
    }
    if (studio.renderer) studio.renderer.dpr = dpr;
  }

  function tickLoop(ts) {
    if (!studio.active) { studio.rafId = null; return; }
    studio.rafId = requestAnimationFrame(tickLoop);
    if (!studio.lastTs) studio.lastTs = ts;
    const dt = Math.min(0.1, (ts - studio.lastTs) / 1000);
    studio.lastTs = ts;

    resizeCanvas();

    const model = studio.renderer?.model;
    if (model) {
      const H = model.header;
      const fc = H.frameCount || 1;
      if (studio.animPlaying && fc > 1) {
        const fps = H.fps || 24;
        studio.animFrame += dt * fps * studio.animSpeed;
        if (studio.animLoop) {
          studio.animFrame = ((studio.animFrame % fc) + fc) % fc;
        } else if (studio.animFrame >= fc - 1) {
          studio.animFrame = fc - 1;
          studio.animPlaying = false;
          syncPlayBtn();
        }
        const scrub = document.getElementById('s3dAnimScrub');
        if (scrub && document.activeElement !== scrub) scrub.value = studio.animFrame.toFixed(2);
      }
      const frEl = document.getElementById('s3dFrameReadout');
      if (frEl) {
        frEl.textContent = fc > 1
          ? `${Math.min(fc, Math.floor(studio.animFrame) + 1)} / ${fc}`
          : 'Static';
      }
    }

    if (studio.renderer) {
      studio.renderer.render(dt, studio.animFrame, ts * 0.001);
    }

    studio.fpsFrames++;
    if (ts - studio.fpsClock >= 400) {
      studio.fpsSmooth = Math.round((studio.fpsFrames * 1000) / Math.max(1, ts - studio.fpsClock));
      studio.fpsFrames = 0;
      studio.fpsClock = ts;
      const statsEl = document.getElementById('s3dStats');
      if (statsEl && model) {
        const H = model.header;
        const cnt = (H.splatCount || 0).toLocaleString();
        const ink = studio.renderer.inkInfo;
        const modeTag = !studio.renderer.isWebGL2 ? 'Canvas2D'
          : ink ? `Ink · art px ${ink.apx} (${ink.apxDev} dev px) · ${ink.camMode === 'game' ? `hero ${Math.round(ink.heroArtPx)} art px` : 'inspect'}`
            : 'Painterly (compare)';
        const msStr = studio.loadMs ? ` · ${studio.loadMs}ms` : ' · cached';
        statsEl.textContent = `${cnt} splats · ${studio.fpsSmooth} fps · ${modeTag}${msStr}`;
      }
    }
  }

  function bindToolbarEvents() {
    document.querySelectorAll('#s3dCamBar [data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.cam !== 'reset') {
          document.querySelectorAll('#s3dCamBar [data-cam]').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
        }
        studio.renderer?.setPresetView(btn.dataset.cam);
      });
    });
    if (studio.renderer) {
      // a gesture that leaves the game camera (a zoom, a pinch, a pan) lights "Inspect"; "In game" lights itself
      studio.renderer.onCamModeChange = (mode) => {
        document.querySelectorAll('#s3dCamBar [data-cam]').forEach((b) => b.classList.remove('active'));
        const sel = document.querySelector(`#s3dCamBar [data-cam="${mode === 'game' ? 'game' : 'hero34'}"]`);
        if (sel) sel.classList.add('active');
      };
    }

    const spinBtn = document.getElementById('s3dTurntableBtn');
    spinBtn?.addEventListener('click', () => {
      if (!studio.renderer) return;
      studio.renderer.cam.autoRotate = !studio.renderer.cam.autoRotate;
      spinBtn.classList.toggle('active', studio.renderer.cam.autoRotate);
    });

    const finPaint = document.getElementById('s3dFinPaint');
    const finInk = document.getElementById('s3dFinInk');
    finPaint?.addEventListener('click', () => {
      if (studio.renderer) studio.renderer.inkMode = false;
      finPaint.classList.add('active'); finInk.classList.remove('active');
    });
    finInk?.addEventListener('click', () => {
      if (studio.renderer) studio.renderer.inkMode = Boolean(studio.renderer.game);
      finInk.classList.add('active'); finPaint.classList.remove('active');
    });

    const lStudio = document.getElementById('s3dLightStudio');
    const lGame = document.getElementById('s3dLightGame');
    lStudio?.addEventListener('click', () => {
      if (studio.renderer) studio.renderer.lightRig = 'figure';
      lStudio.classList.add('active'); lGame.classList.remove('active');
    });
    lGame?.addEventListener('click', () => {
      if (studio.renderer) studio.renderer.lightRig = 'game';
      lGame.classList.add('active'); lStudio.classList.remove('active');
    });

    document.querySelectorAll('[data-lod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-lod]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        studio.hero.lod = btn.dataset.lod === 'play' ? 'play' : (parseInt(btn.dataset.lod, 10) || 1);
        if (studio.mode === 'dressing') loadHero(true);
        else if (studio.libSelected) loadLibraryModel(true);
      });
    });

    const bonesBtn = document.getElementById('s3dBonesBtn');
    bonesBtn?.addEventListener('click', () => {
      if (!studio.renderer) return;
      studio.renderer.showBones = !studio.renderer.showBones;
      bonesBtn.classList.toggle('active', studio.renderer.showBones);
    });

    const pedBtn = document.getElementById('s3dPedestalBtn');
    pedBtn?.addEventListener('click', () => {
      if (!studio.renderer) return;
      studio.renderer.showPedestal = !studio.renderer.showPedestal;
      pedBtn.classList.toggle('active', studio.renderer.showPedestal);
    });

    const scaleSlider = document.getElementById('s3dSplatScale');
    scaleSlider?.addEventListener('input', () => {
      if (studio.renderer) studio.renderer.splatScale = parseFloat(scaleSlider.value) || 1.0;
    });

    const playBtn = document.getElementById('s3dAnimPlay');
    playBtn?.addEventListener('click', () => {
      studio.animPlaying = !studio.animPlaying;
      syncPlayBtn();
    });

    const animSel = document.getElementById('s3dAnimSelect');
    animSel?.addEventListener('change', () => {
      if (studio.mode === 'dressing') {
        studio.hero.anim = animSel.value;
        loadHero(true, animSel.value);
      } else if (studio.libSelected) {
        studio.libSelected.anim = animSel.value;
        loadLibraryModel(true);
      }
    });

    const scrub = document.getElementById('s3dAnimScrub');
    scrub?.addEventListener('input', () => {
      studio.animPlaying = false;
      studio.animFrame = parseFloat(scrub.value) || 0;
      syncPlayBtn();
    });

    document.querySelectorAll('#s3dSpeedGroup [data-spd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#s3dSpeedGroup [data-spd]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        studio.animSpeed = parseFloat(btn.dataset.spd) || 1.0;
      });
    });

    const loopBtn = document.getElementById('s3dLoopBtn');
    loopBtn?.addEventListener('click', () => {
      studio.animLoop = !studio.animLoop;
      loopBtn.classList.toggle('active', studio.animLoop);
    });
  }

  window.addEventListener('keydown', (e) => {
    if (!studio.active) return;
    if (document.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      studio.renderer?.setPresetView('reset');
    } else if (e.key === ' ') {
      e.preventDefault();
      studio.animPlaying = !studio.animPlaying;
      syncPlayBtn();
    }
  });

  // Public API consumed by index.html
  window.MortmainStudio3D = {
    SHADERS: {
      body: { vs: BODY_VS, fs: BODY_FS },
      fx: { vs: FX_VS, fs: FX_FS },
      stage: { vs: STAGE_VS, fs: STAGE_FS },
      bone: { vs: BONE_VS, fs: BONE_FS },
      resolve: { vs: QUAD_VS, fs: RESOLVE_FS },
      clean: { vs: QUAD_VS, fs: CLEAN_FS },
      blit: { vs: QUAD_VS, fs: BLIT_FS },
    },

    // the studio's defaults (the game's finish and camera) and its pieces, for the offline tests (test_viewer.mjs)
    DEFAULTS: STUDIO_DEFAULTS,
    _SplatRenderer: SplatRenderer,
    _stageMarkup: () => buildStageMarkup(),

    // the proof's hooks (jobs/viewer-ink): the live renderer, and the art grid of its last ink picture
    debug: {
      renderer: () => studio.renderer,
      renderNow(frame = studio.animFrame, t = 0) {
        if (!studio.renderer) return null;
        studio.renderer.render(0, frame, t);
        return studio.renderer.inkInfo;
      },
      readArt(which = 'clean') { return studio.renderer ? studio.renderer.readArt(which) : null; },
      pause() { studio.animPlaying = false; studio.animFrame = 0; syncPlayBtn(); },
      setLod(lod) { studio.hero.lod = lod; },
    },

    async mount(container, mode, initialModel = null) {
      studio.mode = mode === 'library' ? 'library' : 'dressing';
      studio.active = true;
      const cat = await ensureCatalog();

      if (!studio.mounted || !document.getElementById('studio3dCanvas')) {
        container.innerHTML = buildStageMarkup();
        const canvas = document.getElementById('studio3dCanvas');
        studio.renderer = new SplatRenderer(canvas, cat.palette, cat.game);
        bindViewportInteractions(canvas);
        bindToolbarEvents();
        studio.mounted = true;
      }

      if (studio.mode === 'library' && initialModel) {
        const pool = [...cat.bodies, ...cat.displayItems, ...cat.env, ...cat.telegraph, ...cat.vfx];
        const found = pool.find((x) => x.kind === initialModel.kind && x.id === initialModel.id);
        if (found) {
          let defaultAnim = '';
          if (found.anims && found.anims.length) {
            const idle = found.anims.find((a) => /idle/i.test(a.stem)) || found.anims[0];
            defaultAnim = idle.stem;
          }
          studio.libFilter = 'all';
          studio.libSelected = { kind: found.kind, id: found.id, anim: defaultAnim, item: found };
        }
      }

      renderLeftPanel();

      if (studio.mode === 'dressing') {
        await loadHero(Boolean(studio.renderer.model && studio.renderer.model.header.kind === 'hero'));
      } else {
        if (!studio.libSelected) {
          const stalker = cat.bodies.find((b) => b.id === 'boss_stalker_body') || cat.bodies[0];
          const idle = stalker?.anims?.find((a) => /idle/i.test(a.stem)) || stalker?.anims?.[0];
          studio.libSelected = { kind: 'body', id: stalker.id, anim: idle?.stem || '', item: stalker };
          renderLibraryList();
        }
        await loadLibraryModel(false);
      }

      if (!studio.rafId) {
        studio.lastTs = 0;
        studio.fpsClock = performance.now();
        studio.rafId = requestAnimationFrame(tickLoop);
      }
      return cat;
    },

    pause() {
      studio.active = false;
      if (studio.rafId) {
        cancelAnimationFrame(studio.rafId);
        studio.rafId = null;
      }
    },

    getCatalog() {
      return studio.catalog;
    },

    async preloadCatalog() {
      return ensureCatalog();
    },

    clearCache() {
      studio.memCache.clear();
      studio.catalog = null;
    },

    setLibraryQuery(q) {
      studio.libQuery = String(q || '');
      const el = document.getElementById('s3dLibSearch');
      if (el && el.value !== studio.libQuery) el.value = studio.libQuery;
      if (studio.mode === 'library') renderLibraryList();
    },

    async selectHeroPick(pickId) {
      if (!isStaticMode()) return;
      studio.heroPickId = pickId;
      const pick = (studio.catalog?.staticHeroPicks || []).find((x) => x.id === pickId);
      if (pick) studio.hero.anim = pick.anim || 'hero_idle';
      renderHeroPickerList();
      await loadHero(true);
    },

    async selectLibraryModel(kind, id, animStem = null) {
      const cat = await ensureCatalog();
      const pool = [...cat.bodies, ...cat.displayItems, ...cat.env, ...cat.telegraph, ...cat.vfx];
      const found = pool.find((x) => x.kind === kind && x.id === id);
      if (!found) return;
      let anim = animStem;
      if (anim === null && found.anims && found.anims.length) {
        const idle = found.anims.find((a) => /idle/i.test(a.stem)) || found.anims[0];
        anim = idle.stem;
      }
      studio.libSelected = { kind: found.kind, id: found.id, anim: anim || '', item: found };
      renderLibraryList();
      await loadLibraryModel(false);
    },

    getState() {
      return {
        mode: studio.mode,
        isStatic: isStaticMode(),
        heroPickId: studio.heroPickId,
        libSelected: studio.libSelected ? { kind: studio.libSelected.kind, id: studio.libSelected.id, anim: studio.libSelected.anim } : null,
        animPlaying: studio.animPlaying,
        animFrame: studio.animFrame,
        modelHeader: studio.renderer?.model?.header || null,
        isWebGL2: Boolean(studio.renderer?.isWebGL2),
      };
    },
  };
})();
