// The planning model: plinth, plots, towers, pools, light, post.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const FLOOR = 0.25;          // world units per floor
const PITCH = 1, BLOCK = 5, STREET = 0.72;
const C = {
  foam: new THREE.Color('#F7F8F9'), board: new THREE.Color('#A9B2BB'), pad: new THREE.Color('#C3CAD1'),
  haze: new THREE.Color('#DDE2E7'), signal: new THREE.Color('#FFB000'), hover: new THREE.Color('#C9D3DC'),
  water: new THREE.Color('#9DB2C2'),
};

const TiltShift = {
  uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uFocus: { value: 0.55 },
    uRange: { value: 0.16 }, uAmount: { value: 2.2 }, uTime: { value: 0 }, uGrain: { value: 0.035 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uFocus,uRange,uAmount,uTime,uGrain; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
    void main(){
      float d = abs(vUv.y-uFocus);
      float r = smoothstep(uRange, uRange+.38, d)*uAmount;
      vec4 c = texture2D(tDiffuse, vUv);
      if(r>0.05){
        vec4 acc=c; float w=1.;
        for(int i=0;i<12;i++){
          float a=float(i)*2.39996; float rr=sqrt((float(i)+.5)/12.)*r;
          vec2 o=vec2(cos(a),sin(a))*rr/uRes;
          acc+=texture2D(tDiffuse,vUv+o); w+=1.;
        }
        c=acc/w;
      }
      vec2 q=vUv-.5; c.rgb*=1.-dot(q,q)*.22;
      c.rgb+= (h(vUv*uRes+fract(uTime)*91.)-.5)*uGrain;
      gl_FragColor=c;
    }`,
};

export const CUT = { uCam: { value: new THREE.Vector3() }, uFocus: { value: new THREE.Vector3() }, uCut: { value: 0 }, uFocusId: { value: -1 } };

function facadeMaterial(color) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.86, metalness: 0, envMapIntensity: 0.55 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, CUT);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vON; varying float vOwn; uniform int uFocusId;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vec4 wp = vec4(transformed,1.);
        #ifdef USE_INSTANCING
          wp = instanceMatrix*wp;
        #endif
        vWP = (modelMatrix*wp).xyz; vON = normal;
        #ifdef USE_INSTANCING
          vOwn = float(gl_InstanceID == uFocusId);
        #else
          vOwn = 0.;
        #endif`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vON; varying float vOwn; uniform vec3 uCam, uFocus; uniform float uCut;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (uCut > 0.01) {
          // architect's cutaway: open a clear line of sight to the focused plot
          vec3 ab = uFocus - uCam;
          float t = clamp(dot(vWP - uCam, ab) / dot(ab, ab), 0., 1.);
          float d = length(vWP - (uCam + ab * t));
          float r = 2.8 * uCut * smoothstep(0.35, 0.6, t);
          if (vOwn < .5 && d < r) discard;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float side = 1. - abs(vON.y);
          float fy = vWP.y / ${FLOOR.toFixed(3)};
          float wy = fwidth(fy);
          float lineY = 1. - smoothstep(0., max(wy*1.2,.08), abs(fract(fy)-.02));
          float hc = abs(vON.x)>.5 ? vWP.z : vWP.x;
          float fx = hc/.17; float wx = fwidth(fx);
          float lineX = 1. - smoothstep(0., max(wx*1.2,.07), abs(fract(fx)-.5)-.44);
          float fade = 1. - smoothstep(.12,.35,wy);
          float glass = side * (1.-lineY) * smoothstep(.15,.35,fract(fy)) * (1.-smoothstep(.75,.9,fract(fy)));
          diffuseColor.rgb *= 1. - side*fade*(lineY*.10 + glass*.03);
          float ao = mix(.66, 1., smoothstep(0., 1.1, vWP.y));
          diffuseColor.rgb *= mix(1., ao, side);
        }`);
  };
  return m;
}

export class City {
  constructor(canvas, { lowPower = false, reducedMotion = false } = {}) {
    this.canvas = canvas; this.lowPower = lowPower; this.reducedMotion = reducedMotion;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, lowPower ? 1.5 : 2));
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1.0;
    const scene = this.scene = new THREE.Scene();
    scene.background = C.haze.clone();
    scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.32;
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.5, 4000);
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: 1.32, minPolarAngle: 0.05,
      screenSpacePanning: false, rotateSpeed: 0.6, zoomSpeed: 0.9 });
    this.controls.addEventListener('start', () => { this.userActive = performance.now(); this.controls.autoRotate = false; });

    scene.add(new THREE.HemisphereLight('#EAF0F5', '#8E98A2', 0.62));
    const sun = this.sun = new THREE.DirectionalLight('#FFF6EA', 3.1);
    sun.castShadow = true; sun.shadow.mapSize.set(lowPower ? 2048 : 4096, lowPower ? 2048 : 4096);
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 3;
    scene.add(sun, sun.target);

    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(scene, this.camera));
    if (!lowPower) {
      this.ao = new GTAOPass(scene, this.camera, 1, 1);
      this.ao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.6, thickness: 2, scale: 1.1, samples: 12 });
      this.ao.blendIntensity = 0.85;
      this.composer.addPass(this.ao);
    }
    this.tilt = new ShaderPass(TiltShift); this.composer.addPass(this.tilt);
    this.composer.addPass(new OutputPass());

    this.anim = new Set(); this.flashes = new Map();
    this.hoverIdx = -1; this.youIdx = -1; this.selIdx = -1;
    this.raycaster = new THREE.Raycaster(); this.ptr = new THREE.Vector2(9, 9);
    this.tmpM = new THREE.Matrix4(); this.tmpC = new THREE.Color();
    this.clock = new THREE.Timer();
    addEventListener('resize', () => this.resize()); this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false); this.composer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.tilt.uniforms.uRes.value.set(w * pr, h * pr);
    this.tilt.uniforms.uAmount.value = (w < 700 ? 1.4 : 2.4) * pr;
  }

  // ---- layout -------------------------------------------------------------
  build(amounts, special) {
    if (this.group) { this.scene.remove(this.group); this.group.traverse((o) => { o.geometry?.dispose(); }); }
    const g = this.group = new THREE.Group(); this.scene.add(g);
    const N = amounts.length;
    const cap = this.cap = N + 800;
    this.amount = new Float64Array(cap); this.amount.set(amounts);
    this.isPool = new Uint8Array(cap);
    for (const k of Object.keys(special || {})) this.isPool[+k] = 1;
    this.count = N;
    // reference = 10th biggest non-pool holder, so one whale can't flatten the town
    const big = []; for (let i = 0; i < N && big.length < 10; i++) if (!this.isPool[i]) big.push(amounts[i]);
    this.amax = big[big.length - 1] || 1;
    let amin = Infinity; for (let i = 0; i < N; i++) if (amounts[i] > 0 && amounts[i] < amin) amin = amounts[i];
    this.amin = Math.max(amin * 0.5, this.amax * 1e-7);
    this.logSpan = Math.log(this.amax / this.amin);
    this.hmax = Math.min(34, Math.max(9, 6 + Math.sqrt(N) * 0.19));

    // plots, ordered downtown-outward on an organic outline
    const side = Math.ceil(Math.sqrt(cap * 1.32)) + BLOCK * 2;
    const half = side / 2;
    const centerPool = !!this.isPool[0];
    const cb = Math.floor(half / BLOCK);
    const cells = [];
    const seed = (N % 97) * 0.13;
    for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) {
      if (centerPool && Math.floor(i / BLOCK) === cb && Math.floor(j / BLOCK) === cb) continue;
      const dx = i - half + 0.5, dy = j - half + 0.5;
      const a = Math.atan2(dy, dx), d = Math.hypot(dx, dy);
      const shape = 1 + 0.2 * Math.sin(3 * a + seed) + 0.1 * Math.sin(7 * a + 1.3 + seed) + 0.05 * Math.sin(13 * a);
      const jit = (Math.sin(i * 12.9898 + j * 78.233) * 43758.5453 % 1) * 0.9;
      cells.push([d * shape + jit, i, j]);
    }
    cells.sort((p, q) => p[0] - q[0]);
    const off = (half) * PITCH + Math.floor(half / BLOCK) * STREET;
    const pos = (i) => i * PITCH + Math.floor(i / BLOCK) * STREET - off + 0.5;
    this.plotX = new Float32Array(cap); this.plotZ = new Float32Array(cap);
    let rank = 0;
    for (let k = 0; k < cells.length && rank < cap; k++) {
      if (centerPool && rank === 0) { rank = 1; }
      this.plotX[rank] = pos(cells[k][1]); this.plotZ[rank] = pos(cells[k][2]); rank++;
    }
    this.treeCells = [];
    for (let k = rank - (centerPool ? 1 : 0); k < cells.length; k++) this.treeCells.push([pos(cells[k][1]), pos(cells[k][2])]);
    if (centerPool) { const c0 = cb * BLOCK + BLOCK / 2; const p = c0 * PITCH + cb * STREET - off; this.plotX[0] = p; this.plotZ[0] = p; }

    let R = 0; for (let i = 0; i < N; i++) R = Math.max(R, Math.hypot(this.plotX[i], this.plotZ[i]));
    this.radius = R + 1;

    // plinth + table
    const ext = this.radius + 6;
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(ext * 2, 1.6, ext * 2),
      [this.flat('#BCC3CA'), this.flat('#BCC3CA'), this.flat(C.board), this.flat('#9EA7B0'), this.flat('#C3CAD1'), this.flat('#B1B9C1')]);
    plinth.position.y = -0.8; plinth.receiveShadow = true; g.add(plinth);
    const table = new THREE.Mesh(new THREE.CircleGeometry(ext * 9, 64), new THREE.MeshStandardMaterial({ color: '#CFD5DB', roughness: 1 }));
    table.rotation.x = -Math.PI / 2; table.position.y = -1.6; table.receiveShadow = true; g.add(table);
    this.scene.fog = new THREE.Fog(C.haze, ext * 3.2, ext * 8);

    // lots
    const padGeo = new THREE.BoxGeometry(0.94, 0.04, 0.94); padGeo.translate(0, 0.02, 0);
    this.pads = new THREE.InstancedMesh(padGeo, this.flat(C.pad), cap); this.pads.receiveShadow = true;
    this.pads.count = N; g.add(this.pads);

    // towers
    const boxGeo = new THREE.BoxGeometry(1, 1, 1); boxGeo.translate(0, 0.5, 0);
    this.towers = new THREE.InstancedMesh(boxGeo, facadeMaterial(0xffffff), cap);
    this.towers.castShadow = this.towers.receiveShadow = true;
    this.towers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.towers.count = N; this.towers.frustumCulled = false; g.add(this.towers);
    this.crownN = Math.min(N, 160);
    this.crowns = new THREE.InstancedMesh(boxGeo, facadeMaterial(0xffffff), this.crownN);
    this.crowns.castShadow = this.crowns.receiveShadow = true; this.crowns.frustumCulled = false; g.add(this.crowns);

    // water for pools
    this.waterMat = new THREE.MeshPhysicalMaterial({ color: C.water, roughness: 0.06, metalness: 0, envMapIntensity: 1.1, clearcoat: 1 });
    this.pools = new THREE.Group(); g.add(this.pools);
    this.addTrees(N);
    this.beacons = [];
    const bGeo = new THREE.CylinderGeometry(0.13, 0.13, 1, 10, 1, true); bGeo.translate(0, 0.5, 0);
    for (let k = 0; k < 28; k++) {
      const m = new THREE.Mesh(bGeo, new THREE.MeshBasicMaterial({ color: C.signal, transparent: true, opacity: 0, depthWrite: false, fog: false }));
      m.visible = false; m.renderOrder = 2; g.add(m); this.beacons.push({ m, t0: 0, len: 1 });
    }
    this.beaconNext = 0;

    this.h = new Float32Array(cap); this.hTarget = new Float32Array(cap);
    this.delay = new Float32Array(cap); this.step = new Uint8Array(cap);
    const t0 = this.reducedMotion ? -99 : 0.35;
    for (let i = 0; i < cap; i++) {
      this.towers.setColorAt(i, C.foam);
      if (i >= N) continue;
      this.pads.setMatrixAt(i, this.tmpM.makeTranslation(this.plotX[i], 0, this.plotZ[i]));
      this.hTarget[i] = this.heightFor(i);
      this.h[i] = 0; this.delay[i] = t0 + (Math.hypot(this.plotX[i], this.plotZ[i]) / this.radius) * 1.9;
      this.anim.add(i);
      if (this.isPool[i]) this.addPool(i);
    }
    for (let i = 0; i < this.crownN; i++) this.crowns.setColorAt(i, C.foam);
    this.pads.instanceMatrix.needsUpdate = true; this.towers.instanceColor.needsUpdate = true;
    

    // sun + shadow frustum to the model
    const s = this.sun.shadow.camera; const e = ext + 2;
    Object.assign(s, { left: -e, right: e, top: e, bottom: -e, near: 1, far: ext * 6 }); s.updateProjectionMatrix();
    this.sun.position.set(-ext * 1.6, ext * 1.05, ext * 0.9);
    this.ao?.setSize(this.canvas.clientWidth, this.canvas.clientHeight);
    return { radius: this.radius };
  }

  addTrees(N) {
    // model-maker's lollipop trees: a belt past the last residents, thinning outward
    const hash = (x) => { const v = Math.sin(x * 127.1) * 43758.5453; return v - Math.floor(v); };
    const spots = [];
    const R = this.radius + 5;
    for (let k = 0; k < this.treeCells.length; k++) {
      const [x, z] = this.treeCells[k];
      const d = Math.hypot(x, z);
      if (d > R) continue;
      const p = 0.34 * (1 - Math.max(0, (d - this.radius - 1) / 4.5));
      if (hash(k + 0.5) > p) continue;
      spots.push([x + (hash(k * 7) - 0.5) * 0.5, z + (hash(k * 11) - 0.5) * 0.5, 0.26 + hash(k * 5) * 0.16]);
    }
    if (!spots.length) return;
    const crown = new THREE.IcosahedronGeometry(1, 2); const trunk = new THREE.CylinderGeometry(0.035, 0.035, 1, 6); trunk.translate(0, 0.5, 0);
    const cm = new THREE.InstancedMesh(crown, new THREE.MeshStandardMaterial({ color: '#D3DBD2', roughness: 0.9 }), spots.length);
    const tm = new THREE.InstancedMesh(trunk, this.flat('#8E979F'), spots.length);
    cm.castShadow = cm.receiveShadow = true; tm.castShadow = true;
    spots.forEach(([x, z, r], i) => {
      cm.setMatrixAt(i, this.tmpM.makeScale(r, r * 1.08, r).setPosition(x, 0.32 + r, z));
      tm.setMatrixAt(i, this.tmpM.makeScale(1, 0.36 + r * 0.5, 1).setPosition(x, 0, z));
    });
    this.group.add(cm, tm);
  }

  flat(color) { return new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0 }); }

  addPool(i) {
    const big = i === 0 && this.isPool[0];
    const s = big ? BLOCK * PITCH - 0.5 : 0.86;
    const basin = new THREE.Mesh(new THREE.BoxGeometry(s + 0.24, 0.14, s + 0.24), this.flat('#BFC7CE'));
    basin.position.set(this.plotX[i], 0.07, this.plotZ[i]); basin.receiveShadow = true;
    const w = new THREE.Mesh(new THREE.PlaneGeometry(s, s), this.waterMat);
    w.rotation.x = -Math.PI / 2; w.position.set(this.plotX[i], 0.15, this.plotZ[i]); w.receiveShadow = true;
    this.pools.add(basin, w);
  }

  heightFor(i) {
    if (this.isPool[i] || this.amount[i] <= 0) return 0;
    let f = this.amount[i] / this.amax;
    if (f > 1) f = 1 + 0.32 * Math.log2(f);
    else {
      const lg = Math.max(0, Math.log(this.amount[i] / this.amin) / this.logSpan);
      f = 0.66 * Math.pow(f, 0.56) + 0.34 * lg * lg * lg;
    }
    return Math.max(FLOOR * 0.5, 0.04 + this.hmax * f);
  }
  widthFor(i) {
    const f = Math.min(1, Math.max(1e-9, this.amount[i] / this.amax));
    return 0.5 + 0.38 * Math.pow(f, 0.14);
  }
  floors(i) { return this.isPool[i] ? 0 : Math.max(1, Math.round(this.hTarget[i] / FLOOR)); }

  writeTower(i) {
    const h = this.h[i], w = this.widthFor(i);
    const vis = h > 0.001 ? 1 : 0;
    const r1 = (Math.sin(i * 91.7) * 43758.5453) % 1, r2 = (Math.sin(i * 47.3) * 24634.6345) % 1;
    const low = h < 0.9 ? 1.32 : 1;            // houses spread out, towers stay slim
    const wx = Math.min(0.9, w * low * (0.86 + 0.28 * Math.abs(r1)));
    const wz = Math.min(0.9, w * low * (0.86 + 0.28 * Math.abs(r2)));
    const ox = (0.92 - wx) * 0.5 * r1, oz = (0.92 - wz) * 0.5 * r2;
    this.tmpM.makeScale(wx * vis || 1e-5, Math.max(h, 1e-5), wz * vis || 1e-5).setPosition(this.plotX[i] + ox, 0.04, this.plotZ[i] + oz);
    this.towers.setMatrixAt(i, this.tmpM);
    if (i < this.crownN) {
      const ch = Math.min(h * 0.14, 3.2);
      const show = h > 2 ? 1 : 1e-5;
      this.tmpM.makeScale(wx * 0.62 * show, Math.max(ch, 1e-5) * show, wz * 0.62 * show).setPosition(this.plotX[i] + ox, 0.04 + h, this.plotZ[i] + oz);
      this.crowns.setMatrixAt(i, this.tmpM); this.crownsDirty = true;
    }
  }

  // ---- live changes -------------------------------------------------------
  setAmount(i, amt) {
    this.amount[i] = Math.max(0, amt);
    this.hTarget[i] = this.heightFor(i);
    this.delay[i] = this.clock.getElapsed(); this.step[i] = 1;
    this.anim.add(i);
  }
  addResident(amt) {
    if (this.count >= this.cap) return -1;
    const i = this.count++;
    this.towers.count = this.pads.count = this.count;
    this.pads.setMatrixAt(i, this.tmpM.makeTranslation(this.plotX[i], 0, this.plotZ[i]));
    this.pads.instanceMatrix.needsUpdate = true;
    this.h[i] = 0; this.setAmount(i, amt);
    return i;
  }
  flash(i, ms = 2600, size = 0.5) {
    this.flashes.set(i, performance.now() + ms);
    if (this.reducedMotion) return;
    const b = this.beacons[this.beaconNext++ % this.beacons.length];
    b.i = i; b.t0 = performance.now(); b.len = 6 + 24 * size; b.m.visible = true;
  }

  paint(i) {
    let c = C.foam;
    if (i === this.youIdx) c = C.signal;
    else if (this.flashes.has(i)) {
      const left = (this.flashes.get(i) - performance.now()) / 2600;
      c = this.tmpC.copy(C.foam).lerp(C.signal, Math.max(0, Math.min(1, left * 1.4)));
    } else if (i === this.selIdx) c = this.tmpC.copy(C.foam).lerp(C.signal, 0.35);
    else if (i === this.hoverIdx) c = C.hover;
    this.towers.setColorAt(i, c);
    if (i < this.crownN) this.crowns.setColorAt(i, c);
    this.towers.instanceColor.needsUpdate = true;
    if (i < this.crownN) this.crowns.instanceColor.needsUpdate = true;
  }

  // ---- picking ------------------------------------------------------------
  pick(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    this.ptr.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ptr, this.camera);
    this.towers.boundingSphere = null; this.towers.boundingBox = null;
    const hits = this.raycaster.intersectObjects([this.towers, this.pads], false);
    for (const h of hits) if (h.instanceId !== undefined && h.instanceId < this.count) return h.instanceId;
    return -1;
  }
  setHover(i) { const p = this.hoverIdx; this.hoverIdx = i; if (p >= 0) this.paint(p); if (i >= 0) this.paint(i); }
  setSelected(i) { const p = this.selIdx; this.selIdx = i; if (p >= 0) this.paint(p); if (i >= 0) this.paint(i); }
  setYou(i) { const p = this.youIdx; this.youIdx = i; if (p >= 0) this.paint(p); if (i >= 0) this.paint(i); }

  topOf(i, out = new THREE.Vector3()) {
    const h = this.isPool[i] ? 0.2 : this.h[i] + (i < this.crownN && this.h[i] > 2 ? Math.min(this.h[i] * 0.14, 3.2) : 0);
    return out.set(this.plotX[i], h + 0.05, this.plotZ[i]);
  }
  project(v) {
    const p = v.clone().project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this.canvas.clientWidth, y: (-p.y * 0.5 + 0.5) * this.canvas.clientHeight, behind: p.z > 1 };
  }

  focus(i) {
    this.focusIdx = i;
    if (i < 0) { window.gsap.to(CUT.uCut, { value: 0, duration: 0.6, onComplete: () => { CUT.uFocusId.value = -1; } }); return; }
    CUT.uFocus.value.set(this.plotX[i], Math.max(0.3, this.hTarget[i] * 0.55), this.plotZ[i]);
    CUT.uFocusId.value = i;
    window.gsap.to(CUT.uCut, { value: 1, duration: 1.2, delay: 0.5 });
  }

  // camera move to a plot
  flyTo(i, { dist, polar = 0.74, dur = 1.6 } = {}) {
    const target = new THREE.Vector3(this.plotX[i], Math.max(0.5, this.hTarget[i] * 0.6), this.plotZ[i]);
    const d = dist ?? Math.max(10, this.hTarget[i] * 2.6 + 8);
    const az = Math.atan2(this.camera.position.x - this.controls.target.x, this.camera.position.z - this.controls.target.z);
    const end = new THREE.Vector3(target.x + d * Math.sin(polar) * Math.sin(az), target.y + d * Math.cos(polar), target.z + d * Math.sin(polar) * Math.cos(az));
    this.tween(end, target, this.reducedMotion ? 0.01 : dur);
  }
  tween(camEnd, targetEnd, dur) {
    const c0 = this.camera.position.clone(), t0 = this.controls.target.clone();
    const o = { p: 0 };
    this.controls.autoRotate = false;
    window.gsap.killTweensOf(this._tw || {});
    this._tw = o;
    window.gsap.to(o, { p: 1, duration: dur, ease: 'power3.inOut', onUpdate: () => {
      this.camera.position.lerpVectors(c0, camEnd, o.p); this.controls.target.lerpVectors(t0, targetEnd, o.p);
    } });
  }

  // ---- frame --------------------------------------------------------------
  frame() {
    this.clock.update(); const t = this.clock.getElapsed();
    let dirty = false;
    for (const i of this.anim) {
      if (t < this.delay[i]) continue;
      const tgt = this.hTarget[i], cur = this.h[i];
      if (this.step[i]) {
        // live changes climb (or drop) floor by floor
        const gap = Math.abs(tgt - cur);
        const s = Math.min(gap, Math.max(FLOOR, gap / 9));
        this.h[i] = cur + Math.sign(tgt - cur) * s;
        this.delay[i] = t + 0.055;
      } else {
        let next = cur + (tgt - cur) * 0.075;
        if (Math.abs(tgt - next) < 0.004) next = tgt;
        this.h[i] = next;
      }
      this.writeTower(i); dirty = true;
      if (this.h[i] === tgt) { this.anim.delete(i); this.step[i] = 0; }
    }
    if (dirty) this.towers.instanceMatrix.needsUpdate = true;
    if (this.crownsDirty) { this.crowns.instanceMatrix.needsUpdate = true; this.crownsDirty = false; }
    const now = performance.now();
    for (const [i, end] of this.flashes) { this.paint(i); if (now > end) { this.flashes.delete(i); this.paint(i); } }
    if (!this.reducedMotion && !this.controls.autoRotate && this.userActive && now - this.userActive > 14000 && !window.gsap.isTweening(this._tw)) {
      this.controls.autoRotate = true; this.controls.autoRotateSpeed = 0.18;
    }
    for (const b of this.beacons) {
      if (!b.m.visible) continue;
      const a = (now - b.t0) / 1700;
      if (a >= 1) { b.m.visible = false; continue; }
      const top = this.h[b.i] + 0.05;
      const e = 1 - Math.pow(1 - Math.min(1, a * 1.6), 3);
      b.m.position.set(this.plotX[b.i], top, this.plotZ[b.i]);
      b.m.scale.set(1 + a * 0.6, b.len * e, 1 + a * 0.6);
      b.m.material.opacity = (1 - a) * 0.85;
    }
    this.controls.update();
    CUT.uCam.value.copy(this.camera.position);
    if (this.ao) this.ao.enabled = CUT.uCut.value < 0.02;
    this.tilt.uniforms.uTime.value = t;
    this.composer.render();
  }
}
