// Readable source of scene.min.js. Rebuild from this folder with three installed:
//   npx esbuild scene.src.js --bundle --minify --format=iife --outfile=scene.min.js
// PATTERN DOM places the scene: one canvas covers the window. World units are CSS pixels at z = 0, so DOM boxes can place 3D objects directly.
import {
  NeutralToneMapping, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DirectionalLight, DoubleSide, HemisphereLight,
  BackSide, Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PCFShadowMap,
  PerspectiveCamera, PMREMGenerator, Quaternion, RepeatWrapping, Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, CatmullRomCurve3,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const CHIPS = 84;
const LAYERS = 7;
const PER_LAYER = CHIPS / LAYERS;
const PITCH = 0.065; // tight distance between chips, in chip half-lengths (2 mm of 31 mm)
const TUBE_R = 1.1;
const TUBE_H = CHIPS * PITCH + 0.75;
const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const quat = (axis, angle) => new Quaternion().setFromAxisAngle(axis, angle);

function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The saddle: up along the length, down along the width. */
const saddle = (x, z) => 0.3 * x * x - 0.42 * z * z;

function chipGeometry() {
  const rings = 14;
  const around = 72;
  const width = 0.74;
  const half = 0.021;
  const pos = [];
  const uv = [];
  const index = [];
  const wobble = (a) => 1 + 0.012 * Math.sin(a * 3 + 1) + 0.009 * Math.sin(a * 7 + 2);
  for (const side of [1, -1]) {
    for (let r = 0; r <= rings; r++) {
      const f = r / rings;
      for (let a = 0; a < around; a++) {
        const t = (a / around) * Math.PI * 2;
        const x = Math.cos(t) * f * wobble(t);
        const z = Math.sin(t) * f * width * wobble(t);
        const thin = half * Math.sqrt(1 - Math.pow(f, 8) * 0.9);
        const bubble = 0.007 * Math.sin(x * 11 + 2) * Math.cos(z * 13) * (1 - f * f);
        pos.push(x, saddle(x, z) + bubble + side * thin, z);
        uv.push(0.5 + x * 0.48, 0.5 + z * 0.48);
      }
    }
  }
  const sheet = (rings + 1) * around;
  for (let s = 0; s < 2; s++) {
    for (let r = 0; r < rings; r++) {
      for (let a = 0; a < around; a++) {
        const b = (a + 1) % around;
        const p = s * sheet + r * around;
        const q = p + around;
        if (s === 0) index.push(p + a, p + b, q + a, q + a, p + b, q + b);
        else index.push(p + a, q + a, p + b, q + a, q + b, p + b);
      }
    }
  }
  const top = rings * around;
  for (let a = 0; a < around; a++) {
    const b = (a + 1) % around;
    index.push(top + a, top + b, sheet + top + a, sheet + top + a, top + b, sheet + top + b);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const SEASONING = {
  garam: { base: ['#fdeebd', '#fadf97', '#e9b863'], dust: null, flecks: [['#fffdf5', 260, 2.6]] },
  balado: { base: ['#f7b069', '#ee8b47', '#cf5a2a'], dust: ['#c92f12', 0.34], flecks: [['#a81f0c', 420, 2.4], ['#f7c98a', 60, 2]] },
  jagung: { base: ['#ffdc74', '#fbc248', '#e59a2a'], dust: ['#f0920e', 0.13], flecks: [['#a8651f', 60, 1.8], ['#ffe9a6', 160, 2.4]] },
  laut: { base: ['#eadd95', '#d2c670', '#9aa04c'], dust: ['#5f9148', 0.24], flecks: [['#163d29', 330, 3.4], ['#2f6a3f', 180, 2.6]] },
};

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function chipTexture(id) {
  const S = 512;
  const { base, dust, flecks } = SEASONING[id];
  const rnd = random(id.length * 77 + id.charCodeAt(0));
  const [c, g] = canvas(S, S);
  g.setTransform(1, 0, 0, 0.74, 0, S * 0.13);
  const fill = g.createRadialGradient(S / 2, S / 2, S * 0.05, S / 2, S / 2, S * 0.49);
  fill.addColorStop(0, base[0]);
  fill.addColorStop(0.72, base[1]);
  fill.addColorStop(0.96, base[1]);
  fill.addColorStop(1, base[2]);
  g.fillStyle = fill;
  g.fillRect(0, -S, S, S * 3);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const blot = (color, n, min, max, alpha) => {
    for (let i = 0; i < n; i++) {
      const x = rnd() * S;
      const y = rnd() * S;
      const r = min + rnd() * (max - min);
      const b = g.createRadialGradient(x, y, 0, x, y, r);
      b.addColorStop(0, color);
      b.addColorStop(1, 'transparent');
      g.globalAlpha = alpha * (0.4 + rnd() * 0.6);
      g.fillStyle = b;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  };
  blot(base[2], 26, 6, 22, 0.2);
  blot('#fff3c8', 60, 6, 24, 0.4);
  if (dust) blot(dust[0], 150, 14, 60, dust[1]);
  for (const [color, n, size] of flecks) {
    g.fillStyle = color;
    for (let i = 0; i < n; i++) {
      g.globalAlpha = 0.5 + rnd() * 0.5;
      g.save();
      g.translate(rnd() * S, rnd() * S);
      g.rotate(rnd() * 3);
      g.fillRect(0, 0, size * (0.5 + rnd()), size * (0.4 + rnd() * 0.6));
      g.restore();
    }
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function blisterTexture() {
  const S = 512;
  const rnd = random(9);
  const [c, g] = canvas(S, S);
  g.fillStyle = '#808080';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 520; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 2 + Math.pow(rnd(), 3) * 26;
    const b = g.createRadialGradient(x, y, 0, x, y, r);
    const up = rnd() > 0.35;
    b.addColorStop(0, up ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.4)');
    b.addColorStop(0.7, up ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.12)');
    b.addColorStop(1, 'rgba(128,128,128,0)');
    g.fillStyle = b;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return new CanvasTexture(c);
}

/** PATTERN the product shows the choice: the label is the recipe, one band per layer. Band edges follow the chip's rim, which rises and falls twice around the tube. */
function drawLabel(c, recipe, flavors) {
  const g = c.getContext('2d');
  const { width: W, height: H } = c;
  const padTop = H * 0.05;
  const band = (H - padTop * 2) / LAYERS;
  const wave = (x) => Math.cos((x / W) * Math.PI * 4) * band * 0.26;
  g.fillStyle = flavors[recipe[0]].color;
  g.fillRect(0, 0, W, H);
  recipe.forEach((id, i) => {
    if (!i) return;
    g.beginPath();
    g.moveTo(0, H);
    for (let x = 0; x <= W; x += 8) g.lineTo(x, padTop + band * i + wave(x));
    g.lineTo(W, H);
    g.closePath();
    g.fillStyle = flavors[id].color;
    g.fill();
  });
  for (const cx of [W * 0.25, W * 0.75]) {
    const w = W * 0.155;
    const h = H * 0.8;
    g.fillStyle = '#fffaf0';
    g.beginPath();
    g.roundRect(cx - w / 2, (H - h) / 2, w, h, w / 2);
    g.fill();
    g.save();
    g.translate(cx, H / 2);
    g.rotate(-Math.PI / 2);
    g.fillStyle = '#1c1712';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${w * 1.02}px "Gasoek One"`;
    g.fillText('Lapis', 0, w * 0.03);
    g.restore();
    g.textAlign = 'left';
    g.font = `600 ${band * 0.17}px Onest`;
    recipe.forEach((id, i) => {
      const x = cx + w * 0.72;
      g.fillStyle = flavors[id].on;
      g.fillText(flavors[id].name, x, padTop + band * (i + 0.5) + wave(x + W * 0.05));
    });
  }
}

export function createScene({ canvas: el, flavors, recipe, anchors, still }) {
  const context = el.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' });
  if (!context) throw new Error('WebGL2 unavailable');
  const renderer = new WebGLRenderer({ canvas: el, context, alpha: true, antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 0.98;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.62;
  const camera = new PerspectiveCamera(30, 1, 10, 10000);
  const sun = new DirectionalLight('#fff4e0', 1.95);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 1.1;
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target, new HemisphereLight('#ffffff', '#ffd98a', 1.25));

  // Chips: one instanced mesh per flavor, filled again every frame.
  const geometry = chipGeometry();
  const blister = blisterTexture();
  const meshes = {};
  for (const id of Object.keys(flavors)) {
    const m = new InstancedMesh(geometry, new MeshPhysicalMaterial({
      map: chipTexture(id), bumpMap: blister, bumpScale: 0.9, roughness: 0.52, clearcoat: 0.18, clearcoatRoughness: 0.45,
    }), CHIPS);
    m.castShadow = m.receiveShadow = true;
    m.frustumCulled = false;
    m.setColorAt(0, new Color());
    meshes[id] = m;
    scene.add(m);
  }

  // Tube
  const tube = new Group();
  const [labelCanvas] = canvas(2048, Math.round((2048 * TUBE_H) / (Math.PI * 2 * TUBE_R)));
  const label = new CanvasTexture(labelCanvas);
  label.colorSpace = SRGBColorSpace;
  label.wrapS = RepeatWrapping;
  label.anisotropy = 16;
  const shadowed = (mesh) => {
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  };
  const wall = shadowed(new Mesh(new CylinderGeometry(TUBE_R, TUBE_R, TUBE_H, 96, 1, true),
    new MeshPhysicalMaterial({ map: label, color: '#dcdcdc', roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.22 })));
  const inner = new Mesh(new CylinderGeometry(TUBE_R - 0.03, TUBE_R - 0.03, TUBE_H, 96, 1, true),
    new MeshStandardMaterial({ color: '#cfc8bb', metalness: 0.75, roughness: 0.42, side: BackSide }));
  inner.receiveShadow = true;
  const steel = new MeshStandardMaterial({ color: '#d9d6cf', metalness: 1, roughness: 0.24, side: DoubleSide });
  const ring = (y) => {
    const m = shadowed(new Mesh(new LatheGeometry([
      [TUBE_R - 0.05, -0.05], [TUBE_R + 0.025, -0.05], [TUBE_R + 0.045, 0], [TUBE_R + 0.025, 0.05], [TUBE_R - 0.05, 0.05],
    ].map(([x, y2]) => new Vector2(x, y2)), 96), steel));
    m.position.y = y;
    return m;
  };
  const base = shadowed(new Mesh(new CylinderGeometry(TUBE_R - 0.02, TUBE_R - 0.02, 0.04, 96), steel));
  base.position.y = -TUBE_H / 2 + 0.03;
  const lid = shadowed(new Mesh(new LatheGeometry([
    [0, 0.05], [TUBE_R - 0.16, 0.05], [TUBE_R - 0.12, 0.1], [TUBE_R + 0.05, 0.1], [TUBE_R + 0.085, 0.06], [TUBE_R + 0.085, -0.2], [TUBE_R + 0.06, -0.2],
  ].map(([x, y]) => new Vector2(x, y)).reverse(), 96),
  new MeshPhysicalMaterial({ color: '#fffaf0', roughness: 0.32, clearcoat: 0.4, side: DoubleSide })));
  tube.add(wall, inner, ring(-TUBE_H / 2), ring(TUBE_H / 2), base, lid);
  scene.add(tube);

  // Per-chip data
  const rnd = random(4);
  const chips = Array.from({ length: CHIPS }, (_, i) => ({
    layer: Math.floor(i / PER_LAYER),
    flavor: recipe[Math.floor(i / PER_LAYER)],
    yaw: (rnd() - 0.5) * 0.16,
    slip: [(rnd() - 0.5) * 0.05, (rnd() - 0.5) * 0.05],
    spin: new Quaternion().setFromAxisAngle(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), 0.7 + rnd() * 2.2),
    drift: [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5],
    phase: rnd() * 6.28,
    shade: new Color().setScalar(0.9 + rnd() * 0.13),
    flipAt: -1,
    next: null,
  }));
  const lift = new Array(LAYERS).fill(0);
  let hover = -1;
  let W = 0;
  let H = 0;
  let playing = true;
  let clock = 0;
  let last = 0;
  let frame = 0;
  let destroyed = false;
  let current = recipe.slice();

  const box = (node) => {
    const r = node.getBoundingClientRect();
    return { x: r.left + r.width / 2 - W / 2, y: H / 2 - (r.top + r.height / 2), w: r.width, h: r.height, top: r.top, bottom: r.bottom };
  };

  const FACE = quat(Y, -0.42);
  const pose = () => ({ p: new Vector3(), q: new Quaternion(), s: 1 });
  const A = pose();
  const B = pose();
  const v = new Vector3();
  const q = new Quaternion();
  const m4 = new Matrix4();
  const scale = new Vector3();

  function tubePose(b, lean, tilt, turn, fit) {
    const s = Math.min(b.w / (TUBE_R * 2.3), b.h / (TUBE_H + 0.9)) * fit;
    return { p: new Vector3(b.x, b.y, 0), q: quat(Z, lean).multiply(quat(X, tilt)).multiply(quat(Y, turn)), s };
  }

  /** Where chip i sits inside a tube, in tube units. 0 is the top chip. */
  const seat = (i) => -TUBE_H / 2 + 0.2 + (CHIPS - 1 - i) * PITCH;

  function inTube(out, t, i) {
    const c = chips[i];
    out.p.set(c.slip[0], seat(i), c.slip[1]).multiplyScalar(t.s).applyQuaternion(t.q).add(t.p);
    out.q.copy(t.q).multiply(quat(Y, c.yaw));
    out.s = t.s;
  }

  function inStack(out, b, i, tilt, size, offsetY) {
    const c = chips[i];
    q.copy(quat(X, tilt)).multiply(FACE);
    out.p.set(c.slip[0] * size, 0, c.slip[1] * size).applyQuaternion(q);
    out.p.x += b.x;
    out.p.y += b.y + offsetY * Math.cos(tilt);
    out.p.z += offsetY * Math.sin(tilt);
    out.q.copy(q).multiply(quat(Y, c.yaw));
    out.s = size;
  }

  const SPILL = 50; // chips that have left the tube in the hero
  function spill(out, curve, t, i) {
    const c = chips[i];
    if (i >= SPILL) return inTube(out, t, i);
    const d = Math.pow((i + 1) / SPILL, 0.92); // 1 at the mouth, 0 at the far end
    curve.getPoint(1 - d, out.p);
    const loose = smooth(clamp((1 - d) * 1.6));
    const wide = t.s * 0.42 * loose;
    out.p.x += c.drift[0] * wide;
    out.p.y += c.drift[1] * wide + Math.sin(clock * 0.9 + c.phase) * t.s * 0.05 * loose;
    out.p.z += c.drift[2] * wide;
    curve.getTangent(1 - d, v);
    out.q.setFromUnitVectors(Y, v).multiply(quat(Y, c.yaw + 0.5));
    q.identity().slerp(c.spin, loose * 0.3);
    out.q.multiply(q).multiply(quat(X, Math.sin(clock * 0.6 + c.phase) * 0.12 * loose));
    out.s = t.s;
    return undefined;
  }

  function draw(now) {
    frame = 0;
    if (destroyed || !W || !H) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    const hero = box(anchors.hero);
    const stack = box(anchors.stack);
    const build = box(anchors.build);
    const order = box(anchors.order);
    const sec = (n) => anchors[n].getBoundingClientRect();
    const s2 = sec('stackSection');
    const s3 = sec('buildSection');
    const s4 = sec('orderSection');
    const idle = playing && !still() && hero.bottom > -H * 0.2;
    if (idle) clock += dt;

    // 0 to 1 while each chapter comes in
    const toStack = clamp((H - s2.top) / (H * 0.95));
    const squeeze = smooth(clamp(-s2.top / Math.max(1, s2.height - H) / 0.82));
    const toBuild = clamp((H * 1.02 - s3.top) / (H * 0.8));
    const toOrder = clamp((H * 0.98 - s4.top) / (H * 0.85));

    const inHero = s2.top > H * -0.1;
    const narrow = W < 760;
    const heroTube = tubePose(hero, narrow ? 0.2 : 0.3, 0.42, -Math.PI / 2 + 0.25, 1);
    const orderTube = tubePose(order, 0, 0.2, -Math.PI / 2 - 0.3 + (still() ? 0 : (1 - smooth(toOrder)) * 1.6), 1);
    const t = inHero ? heroTube : orderTube;
    tube.position.copy(t.p);
    tube.quaternion.copy(t.q);
    tube.scale.setScalar(t.s);
    const closed = smooth(clamp((toOrder - 0.86) / 0.14));
    lid.visible = !inHero && closed > 0;
    lid.position.set(0, TUBE_H / 2 + 0.02 + (1 - closed) * 1.6, 0);
    lid.rotation.z = (1 - closed) * 0.5;

    // The spill: out of the mouth, up, then round the front of the tube
    const up = new Vector3(0, 1, 0).applyQuaternion(heroTube.q);
    const mouth = up.clone().multiplyScalar(seat(SPILL) * heroTube.s).add(heroTube.p);
    const R = heroTube.s;
    const at = (x, y, z) => new Vector3(heroTube.p.x + x * R, heroTube.p.y + y * R, z * R);
    const curve = new CatmullRomCurve3(narrow
      ? [mouth, mouth.clone().addScaledVector(up, 1.7 * R), at(-0.5, 4.1, 0.6), at(1.1, 4.1, 1.2), at(2.3, 2.6, 1.8), at(2.3, -0.2, 2.2), at(1.1, -2.7, 2.6)]
      : [mouth, mouth.clone().addScaledVector(up, 2.8 * R), at(-1.7, 4.35, 0.4), at(0.4, 4.75, 1), at(2.7, 3.7, 1.6), at(3.7, 1.1, 2.2), at(3.0, -1.6, 2.8), at(0.9, -3.3, 3.2), at(-2.6, -3.7, 3.6)]);

    const tightH = CHIPS * PITCH;
    const stackSize = Math.min(stack.w / 2.3, (stack.h / tightH) * 0.94);
    const pitch = lerp(PITCH * 4.25, PITCH, squeeze) * stackSize;
    const row = build.h / LAYERS;
    const buildTilt = 0.3;
    const buildSize = Math.min(build.w / 2.35, (row / (PER_LAYER * PITCH)) * 0.74);
    for (let k = 0; k < LAYERS; k++) {
      const goal = hover === k ? 1 : 0;
      lift[k] = still() ? goal : lerp(lift[k], goal, 1 - Math.exp(-dt * 16));
    }

    const counts = {};
    for (const id in meshes) counts[id] = 0;
    let busy = idle;
    for (let i = 0; i < CHIPS; i++) {
      const c = chips[i];
      const lag = i / CHIPS;
      if (toBuild <= 0) {
        spill(A, curve, heroTube, i);
        if (toStack > 0) {
          inStack(B, stack, i, 0.34, stackSize, ((CHIPS - 1) / 2 - i) * pitch);
          mix(A, B, smooth(clamp(toStack * 1.35 - (1 - lag) * 0.35)));
        }
      } else {
        const inRow = ((PER_LAYER - 1) / 2 - (i % PER_LAYER)) * PITCH * buildSize;
        const y = (((LAYERS - 1) / 2 - c.layer) * row) / Math.cos(buildTilt) + inRow;
        if (toOrder > 0) {
          inStack(A, build, i, buildTilt, buildSize, y);
          inTube(B, orderTube, i);
          mix(A, B, smooth(clamp(toOrder * 1.6 - (1 - lag) * 0.5)));
        } else {
          inStack(A, stack, i, 0.34, stackSize, ((CHIPS - 1) / 2 - i) * pitch);
          inStack(B, build, i, buildTilt, buildSize, y);
          mix(A, B, smooth(clamp(toBuild * 1.4 - lag * 0.4)));
        }
        A.p.x += lift[c.layer] * buildSize * 0.16 * (1 - toOrder);
      }
      if (c.flipAt >= 0) {
        const f = clamp((now - c.flipAt) / 460);
        if (f >= 0.5 && c.next) {
          c.flavor = c.next;
          c.next = null;
        }
        if (now > c.flipAt) A.q.multiply(quat(X, smooth(f) * Math.PI * 2));
        if (f >= 1) c.flipAt = -1;
        else busy = true;
      }
      const mesh = meshes[c.flavor];
      const n = counts[c.flavor]++;
      mesh.setMatrixAt(n, m4.compose(A.p, A.q, scale.setScalar(A.s)));
      mesh.setColorAt(n, c.shade);
    }
    for (const id in meshes) {
      const mesh = meshes[id];
      mesh.count = counts[id];
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
    if (lift.some((l, k) => Math.abs(l - (hover === k ? 1 : 0)) > 0.004)) busy = true;
    const visible = order.bottom > -100 && document.visibilityState === 'visible';
    renderer.render(scene, camera);
    if (busy && visible) request();
  }

  function mix(a, b, t) {
    a.p.lerp(b.p, t);
    a.q.slerp(b.q, t);
    a.s = lerp(a.s, b.s, t);
  }

  function request() {
    if (!destroyed && !frame) frame = requestAnimationFrame(draw);
  }

  function resize() {
    if (destroyed) return;
    W = el.clientWidth;
    H = el.clientHeight;
    if (!W || !H) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W, H, false);
    const far = H * 2.4;
    camera.fov = (2 * Math.atan(H / 2 / far) * 180) / Math.PI;
    camera.aspect = W / H;
    camera.position.z = far;
    camera.near = far * 0.2;
    camera.far = far * 2;
    camera.updateProjectionMatrix();
    sun.position.set(-W * 0.3, H * 0.75, H * 1.5);
    const c = sun.shadow.camera;
    const reach = Math.max(W, H) * 0.62;
    c.left = -reach;
    c.right = reach;
    c.top = reach;
    c.bottom = -reach;
    c.near = 1;
    c.far = H * 4;
    c.updateProjectionMatrix();
    request();
  }

  function relabel() {
    if (destroyed) return;
    drawLabel(labelCanvas, current, flavors);
    label.needsUpdate = true;
    request();
  }

  addEventListener('scroll', request, { passive: true });
  document.addEventListener('visibilitychange', request);
  const roCanvas = new ResizeObserver(resize);
  const roBody = new ResizeObserver(request);
  roCanvas.observe(el);
  roBody.observe(document.body);
  resize();
  Promise.all([document.fonts.load('100px "Gasoek One"'), document.fonts.load('600 20px Onest')]).then(relabel, relabel);

  return {
    setRecipe(next, { animate = true } = {}) {
      if (destroyed) return;
      const now = performance.now();
      next.forEach((id, layer) => {
        if (id === current[layer]) return;
        for (let k = 0; k < PER_LAYER; k++) {
          const c = chips[layer * PER_LAYER + k];
          if (still() || !animate) {
            c.flavor = id;
            c.next = null;
            c.flipAt = -1;
          } else {
            c.next = id;
            c.flipAt = now + k * 16;
          }
        }
      });
      current = next.slice();
      relabel();
    },
    setHover(layer) {
      hover = layer;
      request();
    },
    setPlaying(on) {
      playing = on;
      last = performance.now();
      request();
    },
    refresh: request,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      removeEventListener('scroll', request);
      document.removeEventListener('visibilitychange', request);
      roCanvas.disconnect();
      roBody.disconnect();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}

window.createLapisScene = createScene;
