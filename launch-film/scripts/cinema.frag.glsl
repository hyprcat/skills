#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_video;
uniform sampler2D u_dirt;
uniform sampler2D u_type;
uniform float u_time;
uniform float u_zoom;
uniform vec2 u_pan;
uniform float u_pulse;
uniform float u_flareAmt;
uniform vec2 u_flarePos;
uniform vec3 u_flareCol;
uniform float u_leak;
uniform float u_exposure;
uniform float u_sat;
uniform float u_fade;
uniform float u_darkInk;
uniform float u_horizonBloom;
uniform float u_textActive;
uniform float u_textCenterY;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 mapUV(vec2 uv) {
  vec2 weave = vec2(sin(u_time * 7.3) * 0.00035, cos(u_time * 5.9) * 0.00035);
  return clamp((uv - 0.5 + weave) / u_zoom + 0.5 + u_pan, vec2(0.001), vec2(0.999));
}

vec3 sampleVideo(vec2 uv) { return texture(u_video, mapUV(uv)).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

float sampleType(vec2 uv, float spread) {
  vec2 px = vec2(1.0 / 1920.0, 1.0 / 1080.0) * spread;
  float a = texture(u_type, uv).a * 0.44;
  a += texture(u_type, uv + vec2( px.x,  0.0)).a * 0.14;
  a += texture(u_type, uv + vec2(-px.x,  0.0)).a * 0.14;
  a += texture(u_type, uv + vec2( 0.0,  px.y)).a * 0.14;
  a += texture(u_type, uv + vec2( 0.0, -px.y)).a * 0.14;
  return a;
}

void main() {
  vec2 uv = v_uv;
  vec2 d = uv - 0.5;
  float r2 = dot(d, d);

  // 1. Native 1920x1080 footage with subtle physical edge chromatic aberration.
  float ca = 0.0011 + 0.0055 * u_pulse;
  vec2 caOff = d * (r2 * 1.9 + 0.25) * ca;
  vec3 col;
  col.r = sampleVideo(uv + caOff).r;
  col.g = sampleVideo(uv).g;
  col.b = sampleVideo(uv - caOff).b;

  // Optional warm orbital dawn glow along the lower horizon on the finale.
  if (u_horizonBloom > 0.005) {
    float curve = 0.96 - 0.14 * u_horizonBloom + 0.28 * d.x * d.x;
    float hd = curve - uv.y;
    float softSky = exp(-max(hd, 0.0) * 5.2);
    float rimWarm = exp(-abs(hd) * 18.0);
    col += (vec3(0.14, 0.34, 0.56) * softSky * 0.45 + vec3(0.95, 0.54, 0.28) * rimWarm * 0.48) * u_horizonBloom;
  }

  // 2. Highlight-driven Kodak Vision3 warm halation + organic anamorphic horizontal bloom.
  vec3 bloom = vec3(0.0);
  vec3 anam = vec3(0.0);
  for (int i = -4; i <= 4; i++) {
    float fi = float(i);
    float w = exp(-abs(fi) * 0.46);
    vec3 hs = sampleVideo(uv + vec2(fi * 0.020, 0.0));
    float hl = smoothstep(0.68, 1.0, luma(hs));
    anam += hs * hl * w;
    float ang = fi * 0.7854;
    vec3 rs = sampleVideo(uv + vec2(cos(ang), sin(ang)) * 0.010);
    float rl = smoothstep(0.64, 1.0, luma(rs));
    bloom += rs * rl * 0.13;
  }
  anam /= 4.5;

  float darkScene = 1.0 - u_darkInk * 0.85;
  col += bloom * vec3(1.16, 0.78, 0.54) * 0.34 * darkScene;
  col += anam * mix(vec3(0.76, 0.90, 1.12), u_flareCol, 0.50) * (0.18 + 0.24 * u_flareAmt) * darkScene;

  // 3. Film-baked scene-adaptive typography with invisible elliptical contrast cushion.
  if (u_textActive > 0.005) {
    float dxT = (uv.x - 0.5) / 0.42;
    float dyT = (uv.y - u_textCenterY) / 0.24;
    float cushion = exp(-(dxT * dxT + dyT * dyT)) * u_textActive;
    if (u_darkInk < 0.5) {
      col *= (1.0 - cushion * (0.28 + 0.36 * smoothstep(0.18, 0.85, luma(col))));
    } else {
      col = mix(col, vec3(0.95, 0.94, 0.91), cushion * 0.24);
    }
  }

  float spread = 0.56 + 0.40 * u_pulse;
  vec2 tCA = d * (0.0004 + 0.0018 * u_pulse);
  float tR = sampleType(uv + tCA, spread);
  float tG = sampleType(uv, spread);
  float tB = sampleType(uv - tCA, spread);
  vec3 tMask = vec3(tR, tG, tB);

  // Tight optical contact edge around glyphs so letters read cleanly on bright or busy frames.
  float contact = sampleType(uv + vec2(0.0, 0.0018), 4.2);
  if (contact > 0.001) {
    if (u_darkInk < 0.5) {
      col *= (1.0 - clamp(contact * 1.15, 0.0, 1.0) * 0.58);
    } else {
      col = mix(col, vec3(0.97, 0.96, 0.94), clamp(contact * 1.05, 0.0, 1.0) * 0.42);
    }
  }

  if (tG > 0.001 || tR > 0.001 || tB > 0.001) {
    vec3 amb = (col + sampleVideo(uv + vec2(0.025, 0.0)) + sampleVideo(uv - vec2(0.025, 0.0))) / 3.0;
    vec3 ivoryInk = mix(vec3(0.985, 0.978, 0.960), clamp(amb * 1.08 + 0.42, 0.0, 1.0), 0.07);
    vec3 darkInk  = vec3(0.045, 0.043, 0.040);
    vec3 ink = mix(ivoryInk, darkInk, u_darkInk);
    col = mix(col, ink, clamp(tMask * 1.04, 0.0, 1.0));

    if (u_darkInk < 0.5) {
      float tHalo = sampleType(uv, 3.8);
      col += vec3(1.0, 0.92, 0.82) * tHalo * (0.09 + 0.08 * u_pulse) * (1.0 - luma(amb) * 0.4);
    }
  }

  // 4. Restrained Panavision horizontal flare when enabled for the shot.
  vec3 flareRGB = vec3(0.0);
  if (u_flareAmt > 0.01) {
    vec2 fp = u_flarePos + vec2(sin(u_time * 0.40) * 0.024, cos(u_time * 0.32) * 0.012);
    float dy = abs(uv.y - fp.y);
    float dx = abs(uv.x - fp.x);
    float streakCore = exp(-dy * 160.0) * exp(-dx * 2.6);
    float streakWide = exp(-dy * 26.0) * exp(-dx * 1.3) * 0.25;
    float sunCore = exp(-length((uv - fp) * vec2(1.77, 1.0)) * 10.5) * 0.22;
    flareRGB = u_flareCol * (streakCore * 0.48 + streakWide * 0.24 + sunCore) * (u_flareAmt + u_pulse * 0.42);
    col += flareRGB * 0.56;
  }

  // 5. Light-reactive optical lens dirt + subtle drifting dust motes.
  vec2 dirtUV = uv + vec2(sin(u_time * 0.10) * 0.008, cos(u_time * 0.08) * 0.005);
  vec3 dirt = texture(u_dirt, fract(dirtUV)).rgb;
  float dirtLight = clamp(luma(bloom) * 1.25 + luma(flareRGB) * 1.35 + u_pulse * 0.20, 0.0, 1.1) * darkScene;
  col += dirt * dirtLight * mix(vec3(1.0, 0.91, 0.80), u_flareCol, 0.25) * 0.48;

  if (u_darkInk < 0.5) {
    float dustAcc = 0.0;
    for (int i = 0; i < 12; i++) {
      float fi = float(i);
      float s1 = fract(sin(fi * 78.233) * 43758.5453);
      float s2 = fract(sin(fi * 19.193) * 19384.213);
      vec2 dp = vec2(
        fract(s1 + u_time * (0.005 + s2 * 0.010) * (mod(fi, 2.0) > 0.5 ? 1.0 : -0.7)),
        fract(s2 - u_time * (0.002 + s1 * 0.004) + sin(u_time * 0.42 + fi) * 0.014)
      );
      float dr = length((uv - dp) * vec2(1.77, 1.0));
      float rad = 0.0018 + s1 * 0.0046;
      float tw = 0.55 + 0.45 * sin(u_time * (1.5 + s2 * 2.1) + fi);
      dustAcc += smoothstep(rad, rad * 0.15, dr) * tw * (0.06 + 0.09 * s2);
    }
    col += vec3(1.0, 0.92, 0.84) * dustAcc * (0.42 + dirtLight * 0.60);
  }

  // 6. Warm 35mm celluloid splice light-leak on chapter transitions.
  if (u_leak > 0.005) {
    float side = exp(-pow((uv.x - 0.025) * 4.2, 2.0)) + 0.55 * exp(-pow((uv.x - 0.975) * 4.5, 2.0));
    col += vec3(1.0, 0.44, 0.16) * side * u_leak * 0.42;
  }

  // 7. Cohesive Kodak 5219 65mm film color grade.
  col *= u_exposure;
  float gray = luma(col);
  col = mix(vec3(gray), col, u_sat);
  vec3 aces = (col * (2.40 * col + 0.03)) / (col * (2.28 * col + 0.54) + 0.05);
  col = mix(aces, clamp(col, 0.0, 1.0), u_darkInk * 0.55);
  float lum = luma(col);
  col = mix(col, col * vec3(0.95, 0.98, 1.05), (1.0 - smoothstep(0.0, 0.34, lum)) * 0.30 * darkScene);
  col = mix(col, col * vec3(1.04, 1.00, 0.95), smoothstep(0.56, 1.0, lum) * 0.24 * darkScene);

  // 8. Fine 35mm Kodak Vision3 luminance-weighted film grain.
  vec2 px = floor(uv * vec2(1920.0, 1080.0));
  float tSeed = floor(u_time * 30.0) * 17.31;
  float g1n = hash12(px + vec2(tSeed, tSeed * 0.73)) - 0.5;
  float g2n = hash12(px * 0.5 + vec2(tSeed * 1.37, -tSeed * 0.41)) - 0.5;
  float grain = g1n * 0.64 + g2n * 0.36;
  float grainW = 0.034 + 0.036 * (1.0 - abs(lum - 0.44) * 1.5);
  col += vec3(grain * grainW, grain * grainW * 0.97, grain * grainW * 1.03);

  // 9. Soft Panavision optical vignette.
  float vig = smoothstep(1.24, 0.36, length(d * vec2(1.40, 1.04)));
  col *= mix(u_darkInk > 0.5 ? 0.92 : 0.70, 1.0, vig);

  col *= u_fade;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
