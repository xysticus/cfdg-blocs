// Rendu WebGL 2 écrit à la main, sans bibliothèque.
// - Texture flottante RGBA32F à 7 texels par tour (formule fermée CFDG M · T^k · P + HSBA)
// - Rendu instancié en un appel de dessin (ou par tranches si très grand nombre d'instances)
// - Mode rapide (tampon de profondeur LEQUAL) pour les scènes opaques
// - Mode trié (transparence) et option « comme Context Free » (couverture analytique,
//   tache 2×2 pixels sous SEUIL_CF, arithmétique AGG 8 bits prémultipliée p ← q + p(1−α),
//   tri par z croissant puis aire décroissante).

import { AIRE_BASE, TOURS_PAR_LIGNE, TEXELS_PAR_TOUR } from './moteur.js';

export const SEUIL_CF = 0.85; // Seuil en pixels sous lequel une forme devient une tache 2×2

const VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) in vec2 a_coin;
layout(location = 1) in uvec2 a_inst; // (tourId, k)

uniform sampler2D u_tours;
uniform vec2 u_centre;
uniform float u_echelle;
uniform vec2 u_resolution;
uniform vec2 u_plageZ;
uniform int u_modeCF;
uniform float u_seuilCF;

flat out int v_forme;
flat out vec4 v_couleur;
flat out vec4 v_invJ;
flat out float v_modeSplat;
flat out vec2 v_splatCentre;
flat out float v_splatAire;
out vec2 v_local;

vec3 hsbVersRgb(float h, float s, float v) {
  float hp = mod(h, 360.0) / 60.0;
  if (hp < 0.0) hp += 6.0;
  float c = v * s;
  float x = c * (1.0 - abs(mod(hp, 2.0) - 1.0));
  float m = v - c;
  vec3 rgb;
  if (hp < 1.0)      rgb = vec3(c, x, 0.0);
  else if (hp < 2.0) rgb = vec3(x, c, 0.0);
  else if (hp < 3.0) rgb = vec3(0.0, c, x);
  else if (hp < 4.0) rgb = vec3(0.0, x, c);
  else if (hp < 5.0) rgb = vec3(x, 0.0, c);
  else               rgb = vec3(c, 0.0, x);
  return rgb + vec3(m);
}

float ajusterK(float c0, float d, float k) {
  if (k <= 0.0 || abs(d) < 1e-9) return clamp(c0, 0.0, 1.0);
  if (d > 0.0) {
    float f = 1.0 - d;
    if (f <= 0.0) return 1.0;
    return clamp(1.0 - (1.0 - c0) * pow(f, k), 0.0, 1.0);
  } else {
    float f = 1.0 + d;
    if (f <= 0.0) return 0.0;
    return clamp(c0 * pow(f, k), 0.0, 1.0);
  }
}

void main() {
  int tourId = int(a_inst.x);
  float k = float(a_inst.y);

  int ligne = tourId / ${TOURS_PAR_LIGNE};
  int col0 = (tourId - ligne * ${TOURS_PAR_LIGNE}) * ${TEXELS_PAR_TOUR};

  vec4 t0 = texelFetch(u_tours, ivec2(col0 + 0, ligne), 0);
  vec4 t1 = texelFetch(u_tours, ivec2(col0 + 1, ligne), 0);
  vec4 t2 = texelFetch(u_tours, ivec2(col0 + 2, ligne), 0);
  vec4 t3 = texelFetch(u_tours, ivec2(col0 + 3, ligne), 0);
  vec4 t4 = texelFetch(u_tours, ivec2(col0 + 4, ligne), 0);
  vec4 t5 = texelFetch(u_tours, ivec2(col0 + 5, ligne), 0);
  vec4 t6 = texelFetch(u_tours, ivec2(col0 + 6, ligne), 0);

  // Matrices M et P (GLSL mat2 est en ordre colonne)
  mat2 M_lin = mat2(t0.x, t0.w, t0.y, t1.x);
  vec2 M_tr  = vec2(t0.z, t1.y);
  mat2 P_lin = mat2(t1.z, t2.y, t1.w, t2.z);
  vec2 P_tr  = vec2(t2.x, t2.w);

  // Puissance k de la similitude T
  mat2 Rk;
  vec2 tk;
  if (t6.w < 0.5) {
    float sk = (k == 0.0) ? 1.0 : pow(t3.x, k);
    float ang = t3.y * k;
    float ca = cos(ang);
    float sa = sin(ang);
    Rk = mat2(ca, sa, -sa, ca) * sk;
    tk = t3.zw - Rk * t3.zw;
  } else {
    Rk = mat2(1.0);
    tk = t3.zw * k;
  }

  // W = M · T^k · P
  mat2 MT_lin = M_lin * Rk;
  vec2 MT_tr  = M_lin * tk + M_tr;
  mat2 W_lin  = MT_lin * P_lin;
  vec2 W_tr   = MT_lin * P_tr + MT_tr;

  // Couleur fermée après k ajustements relatifs
  float h   = mod(t4.x + t5.x * k, 360.0);
  float sat = ajusterK(t4.y, t5.y, k);
  float bri = ajusterK(t4.z, t5.z, k);
  float alp = ajusterK(t4.w, t5.w, k);
  v_couleur = vec4(hsbVersRgb(h, sat, bri), alp);

  int forme = int(floor(t6.z + 0.5));
  v_forme = forme;

  // Profondeur z (plus grand z = devant = zNdc plus petit)
  float zVal = t6.x + t6.y * k;
  float zNorm = (zVal - u_plageZ.x) / max(u_plageZ.y - u_plageZ.x, 1e-6);
  float zNdc = 0.99 - clamp(zNorm, 0.0, 1.0) * 1.98;

  // Jacobien en pixels
  mat2 J = W_lin * u_echelle;
  float detJ = abs(J[0][0] * J[1][1] - J[1][0] * J[0][1]);
  float pxTaille = sqrt(detJ);

  float aireBase = (forme == 0) ? 1.0 : (forme == 1) ? 0.78539816 : 0.43301270;
  float pxAire = detJ * aireBase;

  if (alp <= 1e-5 || detJ <= 1e-12) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_modeSplat = 0.0;
    v_local = vec2(0.0);
    v_invJ = vec4(1.0, 0.0, 0.0, 1.0);
    v_splatCentre = vec2(0.0);
    v_splatAire = 0.0;
    return;
  }

  // Option « comme Context Free » : tache 2×2 pixels pour les formes < SEUIL_CF
  if (u_modeCF == 1 && pxTaille < u_seuilCF) {
    vec2 pxCentre = (W_tr - u_centre) * u_echelle + u_resolution * 0.5;
    vec2 base = floor(pxCentre - 0.5) + 0.5;
    vec2 pxPos = base + vec2(0.5) + a_coin; // couvre exactement 2×2 pixels autour de pxCentre
    vec2 ndc = (pxPos / u_resolution) * 2.0 - 1.0;
    gl_Position = vec4(ndc, zNdc, 1.0);
    v_modeSplat = 1.0;
    v_splatCentre = pxCentre;
    v_splatAire = clamp(pxAire, 0.0, 1.0);
    v_local = vec2(0.0);
    v_invJ = vec4(1.0, 0.0, 0.0, 1.0);
    return;
  }

  v_modeSplat = 0.0;
  v_splatCentre = vec2(0.0);
  v_splatAire = 0.0;

  mat2 invJ = inverse(J);
  v_invJ = vec4(invJ[0], invJ[1]);

  vec2 localCentre = (forme == 2) ? vec2(0.0, 0.14433757) : vec2(0.0);
  vec2 localDemi   = (forme == 2) ? vec2(0.5, 0.43301270) : vec2(0.5);

  float padPx = (u_modeCF == 1) ? 1.25 : 0.75;
  vec2 padLocal = padPx * vec2(
    length(vec2(invJ[0][0], invJ[1][0])),
    length(vec2(invJ[0][1], invJ[1][1]))
  );

  vec2 localPos = localCentre + a_coin * (localDemi + padLocal);
  v_local = localPos;

  vec2 mondePos = W_lin * localPos + W_tr;
  vec2 pxPos = (mondePos - u_centre) * u_echelle + u_resolution * 0.5;
  vec2 ndc = (pxPos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(ndc, zNdc, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform int u_modeCF;
uniform int u_modeOpaqueProf;
uniform int u_hautePrec;

flat in int v_forme;
flat in vec4 v_couleur;
flat in vec4 v_invJ;
flat in float v_modeSplat;
flat in vec2 v_splatCentre;
flat in float v_splatAire;
in vec2 v_local;

out vec4 fragColor;

float distBordPx(vec2 p, vec2 n, float d) {
  float f = dot(n, p) + d;
  vec2 g = vec2(dot(v_invJ.xy, n), dot(v_invJ.zw, n));
  float lg = length(g);
  return lg > 1e-12 ? (f / lg) : 1e6;
}

void main() {
  float cov;

  if (v_modeSplat > 0.5) {
    vec2 d = abs(gl_FragCoord.xy - v_splatCentre);
    float w = max(0.0, 1.0 - d.x) * max(0.0, 1.0 - d.y);
    cov = clamp(v_splatAire * w, 0.0, 1.0);
  } else {
    float dPx;
    if (v_forme == 0) {
      // SQUARE [-0.5, 0.5]^2
      float d0 = distBordPx(v_local, vec2( 1.0,  0.0), -0.5);
      float d1 = distBordPx(v_local, vec2(-1.0,  0.0), -0.5);
      float d2 = distBordPx(v_local, vec2( 0.0,  1.0), -0.5);
      float d3 = distBordPx(v_local, vec2( 0.0, -1.0), -0.5);
      dPx = max(max(d0, d1), max(d2, d3));
    } else if (v_forme == 1) {
      // CIRCLE rayon 0.5
      float r = length(v_local);
      vec2 n = (r > 1e-7) ? (v_local / r) : vec2(1.0, 0.0);
      vec2 g = vec2(dot(v_invJ.xy, n), dot(v_invJ.zw, n));
      float lg = length(g);
      dPx = lg > 1e-12 ? ((r - 0.5) / lg) : 1e6;
    } else {
      // TRIANGLE équilatéral de côté 1 centré au barycentre
      const float R_IN = 0.28867513459481287; // 1 / (2 * sqrt(3))
      const float S3_2 = 0.8660254037844386;  // sqrt(3) / 2
      float d0 = distBordPx(v_local, vec2( 0.0, -1.0), -R_IN);
      float d1 = distBordPx(v_local, vec2( S3_2, 0.5), -R_IN);
      float d2 = distBordPx(v_local, vec2(-S3_2, 0.5), -R_IN);
      dPx = max(d0, max(d1, d2));
    }

    if (u_modeOpaqueProf == 1) {
      if (dPx > 0.0) discard;
      fragColor = vec4(v_couleur.rgb, 1.0);
      return;
    }

    cov = clamp(0.5 - dPx, 0.0, 1.0);
  }

  if (cov <= 0.0) discard;

  float alphaEff = v_couleur.a * cov;
  if (u_modeCF == 1 && u_hautePrec == 0) {
    // Arithmétique AGG sur 8 bits, couleur prémultipliée : p ← q + p(1 − α)
    float a8 = floor(alphaEff * 255.0 + 0.5) / 255.0;
    if (a8 <= 0.0) discard;
    vec3 rgb8 = floor(v_couleur.rgb * 255.0 + 0.5) / 255.0;
    vec3 q = floor(rgb8 * a8 * 255.0 + 0.5) / 255.0;
    fragColor = vec4(q, a8);
  } else {
    if (alphaEff <= 1e-7) discard;
    fragColor = vec4(v_couleur.rgb * alphaEff, alphaEff);
  }
}
`;

const BLIT_VS = `#version 300 es
layout(location = 0) in vec2 a_coin;
void main() {
  gl_Position = vec4(a_coin, 0.0, 1.0);
}
`;

const BLIT_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
out vec4 fragColor;
void main() {
  fragColor = texelFetch(u_tex, ivec2(gl_FragCoord.xy), 0);
}
`;

// ---- Tri radix ultra-rapide sur clés 32 bits (stable) ----
const _f32Tmp = new Float32Array(1);
const _u32Tmp = new Uint32Array(_f32Tmp.buffer);

function floatVersCleTriCroissant(v) {
  _f32Tmp[0] = v;
  const b = _u32Tmp[0];
  return (b & 0x80000000) ? (~b >>> 0) : ((b ^ 0x80000000) >>> 0);
}

function floatPositifVersCleDecroissante(v) {
  _f32Tmp[0] = v;
  return (~_u32Tmp[0]) >>> 0;
}

function passeRadix16(indicesSrc, indicesDst, cles, decalage, comptes) {
  comptes.fill(0);
  const n = indicesSrc.length;
  for (let i = 0; i < n; i++) {
    comptes[(cles[indicesSrc[i]] >>> decalage) & 0xFFFF]++;
  }
  let somme = 0;
  for (let b = 0; b < 65536; b++) {
    const c = comptes[b];
    comptes[b] = somme;
    somme += c;
  }
  for (let i = 0; i < n; i++) {
    const idx = indicesSrc[i];
    const bucket = (cles[idx] >>> decalage) & 0xFFFF;
    indicesDst[comptes[bucket]++] = idx;
  }
}

function trierInstances(scene, trierParAire) {
  const n = scene.nbInstances;
  const tourIds = new Uint32Array(n);
  const etages = new Uint32Array(n);
  const clesZ = new Uint32Array(n);
  const clesAire = trierParAire ? new Uint32Array(n) : null;

  let pos = 0;
  const tours = scene.tours;
  for (let i = 0; i < tours.length; i++) {
    const t = tours[i];
    const aire0 = t.baseDet * AIRE_BASE[t.forme];
    const s2 = t.stepScale * t.stepScale;
    let aire = aire0;
    let z = t.z0;
    for (let k = 0; k < t.etages; k++) {
      tourIds[pos] = i;
      etages[pos] = k;
      clesZ[pos] = floatVersCleTriCroissant(z);
      if (trierParAire) {
        clesAire[pos] = floatPositifVersCleDecroissante(aire);
        aire *= s2;
      }
      z += t.dz;
      pos++;
    }
  }

  let idxA = new Uint32Array(n);
  let idxB = new Uint32Array(n);
  for (let i = 0; i < n; i++) idxA[i] = i;

  const comptes = new Uint32Array(65536);

  // Tri secondaire : à z égal, la plus grande forme d'abord (comme Context Free)
  if (trierParAire) {
    passeRadix16(idxA, idxB, clesAire, 0, comptes);
    passeRadix16(idxB, idxA, clesAire, 16, comptes);
  }

  // Tri primaire : z croissant (stable, préserve l'ordre par aire décroissante à z égal)
  passeRadix16(idxA, idxB, clesZ, 0, comptes);
  passeRadix16(idxB, idxA, clesZ, 16, comptes);

  const inst = new Uint32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const src = idxA[i];
    inst[i * 2] = tourIds[src];
    inst[i * 2 + 1] = etages[src];
  }
  return inst;
}

function construireInstancesOrdreCreation(scene) {
  const inst = new Uint32Array(scene.nbInstances * 2);
  let pos = 0;
  const tours = scene.tours;
  for (let i = 0; i < tours.length; i++) {
    const etages = tours[i].etages;
    for (let k = 0; k < etages; k++) {
      inst[pos++] = i;
      inst[pos++] = k;
    }
  }
  return inst;
}

// ---- Classe principale du moteur WebGL 2 ----
export class RenduGL {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: true,
      preserveDrawingBuffer: true,
      premultipliedAlpha: true,
    });
    if (!gl) {
      throw new Error('WebGL 2 non disponible dans ce navigateur.');
    }
    this.gl = gl;
    this.extFloatBuf = gl.getExtension('EXT_color_buffer_float');
    this.prog = this._creerProgramme(VERTEX_SHADER, FRAGMENT_SHADER);
    this.progBlit = this.extFloatBuf ? this._creerProgramme(BLIT_VS, BLIT_FS) : null;
    this.locBlitTex = this.progBlit ? gl.getUniformLocation(this.progBlit, 'u_tex') : null;

    // Localisations des uniforms
    this.loc = {
      tours: gl.getUniformLocation(this.prog, 'u_tours'),
      centre: gl.getUniformLocation(this.prog, 'u_centre'),
      echelle: gl.getUniformLocation(this.prog, 'u_echelle'),
      resolution: gl.getUniformLocation(this.prog, 'u_resolution'),
      plageZ: gl.getUniformLocation(this.prog, 'u_plageZ'),
      modeCF: gl.getUniformLocation(this.prog, 'u_modeCF'),
      seuilCF: gl.getUniformLocation(this.prog, 'u_seuilCF'),
      modeOpaqueProf: gl.getUniformLocation(this.prog, 'u_modeOpaqueProf'),
      hautePrec: gl.getUniformLocation(this.prog, 'u_hautePrec'),
    };

    // VAO + tampon du quad unitaire + tampon d'instances
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.bufQuad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufQuad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.bufInst = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufInst);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(null);

    // Texture des tours (RGBA32F, 7 texels par tour)
    this.texTours = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texTours);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._scene = null;
    this._modeTriCache = null;
    this._nbInstances = 0;
    this._fbo16 = null;
    this._tex16 = null;
    this._fboW = 0;
    this._fboH = 0;
  }

  _assurerFBO16(w, h) {
    if (!this.extFloatBuf) return false;
    const gl = this.gl;
    if (this._fbo16 && this._fboW === w && this._fboH === h) return true;
    if (this._tex16) gl.deleteTexture(this._tex16);
    if (this._fbo16) gl.deleteFramebuffer(this._fbo16);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (!ok) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      this.extFloatBuf = null;
      return false;
    }
    this._fbo16 = fbo;
    this._tex16 = tex;
    this._fboW = w;
    this._fboH = h;
    return true;
  }

  _compilerShader(type, source) {
    const gl = this.gl;
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`Erreur nuanceur WebGL 2 : ${log}`);
    }
    return s;
  }

  _creerProgramme(vsSrc, fsSrc) {
    const gl = this.gl;
    const vs = this._compilerShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this._compilerShader(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`Erreur édition de liens WebGL 2 : ${gl.getProgramInfoLog(p)}`);
    }
    return p;
  }

  chargerScene(scene, modeCF = false) {
    const gl = this.gl;
    this._scene = scene;
    this._nbInstances = scene.nbInstances;
    this._modeTriCache = null;

    // Charger la texture flottante des tours
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texTours);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      scene.texLargeur,
      scene.texHauteur,
      0,
      gl.RGBA,
      gl.FLOAT,
      scene.donneesTex
    );

    this._chargerInstances(modeCF);
  }

  _chargerInstances(modeCF) {
    const gl = this.gl;
    const scene = this._scene;
    if (!scene) return;

    const besoinTri = modeCF || scene.aTransparence;
    const cleTri = modeCF ? 'cf' : scene.aTransparence ? 'transp' : 'rapide';
    if (this._modeTriCache === cleTri) return;
    this._modeTriCache = cleTri;

    const inst = besoinTri
      ? trierInstances(scene, modeCF)
      : construireInstancesOrdreCreation(scene);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufInst);
    gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);
  }

  dessiner(options = {}) {
    const gl = this.gl;
    const scene = this._scene;
    if (!scene) return;

    const {
      modeCF = false,
      zoom = 1,
      decalageX = 0,
      decalageY = 0,
      marge = 0.92,
    } = options;

    this._chargerInstances(modeCF);

    const w = this.canvas.width;
    const h = this.canvas.height;
    const modeOpaqueProf = !modeCF && !scene.aTransparence;
    // Utiliser un tampon RGBA16F (comme AGG 16 bits de Context Free v3) dès qu'il y a de la transparence fine
    const utiliserFBO16 = Boolean(scene.aTransparence && this._assurerFBO16(w, h));

    gl.bindFramebuffer(gl.FRAMEBUFFER, utiliserFBO16 ? this._fbo16 : null);
    gl.viewport(0, 0, w, h);

    // Effacer avec la couleur de fond (prémultipliée)
    const [fr, fg, fb] = scene.fondRGB;
    const fa = scene.fondHSBA.a;
    gl.clearColor(fr * fa, fg * fa, fb * fa, fa);
    gl.clearDepth(1.0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | (utiliserFBO16 ? 0 : gl.DEPTH_BUFFER_BIT));

    if (this._nbInstances > 0) {
      const bbox = scene.bbox;
      const bw = Math.max(bbox.maxX - bbox.minX, 1e-6);
      const bh = Math.max(bbox.maxY - bbox.minY, 1e-6);
      const echelleBase = Math.min((w * marge) / bw, (h * marge) / bh);
      const echelle = echelleBase * zoom;
      const centreX = (bbox.minX + bbox.maxX) * 0.5 - decalageX / echelle;
      const centreY = (bbox.minY + bbox.maxY) * 0.5 + decalageY / echelle;

      if (modeOpaqueProf) {
        gl.disable(gl.BLEND);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
      } else {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }

      gl.useProgram(this.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texTours);
      gl.uniform1i(this.loc.tours, 0);
      gl.uniform2f(this.loc.centre, centreX, centreY);
      gl.uniform1f(this.loc.echelle, echelle);
      gl.uniform2f(this.loc.resolution, w, h);
      gl.uniform2f(this.loc.plageZ, scene.minZ, scene.maxZ);
      gl.uniform1i(this.loc.modeCF, modeCF ? 1 : 0);
      gl.uniform1f(this.loc.seuilCF, SEUIL_CF);
      gl.uniform1i(this.loc.modeOpaqueProf, modeOpaqueProf ? 1 : 0);
      gl.uniform1i(this.loc.hautePrec, utiliserFBO16 ? 1 : 0);

      gl.bindVertexArray(this.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this._nbInstances);
      gl.bindVertexArray(null);
    }

    if (utiliserFBO16) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.progBlit);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._tex16);
      gl.uniform1i(this.locBlitTex, 0);
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
    }
  }

  detruire() {
    const gl = this.gl;
    gl.deleteTexture(this.texTours);
    gl.deleteBuffer(this.bufQuad);
    gl.deleteBuffer(this.bufInst);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
  }
}
