// 3D viewer for STL and STEP, with pinned comments.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { t } from "./i18n.js";

const BASE = new URL("../", import.meta.url).href;

function readStep(buffer) {
  return new Promise((resolve, reject) => {
    const w = new Worker(BASE + "vendor/occt/occt-import-js-worker.js");
    w.onmessage = (e) => { w.terminate(); e.data?.success ? resolve(e.data) : reject(new Error("STEP import failed")); };
    w.onerror = (e) => { w.terminate(); reject(e.error || new Error(e.message)); };
    w.postMessage({ format: "step", buffer: new Uint8Array(buffer), params: null }, [buffer]);
  });
}

function stepToGeometries(result) {
  return result.meshes.map((m) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
    if (m.attributes.normal) g.setAttribute("normal", new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
    if (m.index) g.setIndex(m.index.array);
    if (!m.attributes.normal) g.computeVertexNormals();
    return g;
  });
}

// Critically damped spring toward a target vector (Apple-style default: no overshoot).
function springTo(state, target, dt, response = 0.45) {
  const w = (2 * Math.PI) / response;
  for (const k of ["x", "y", "z"]) {
    const x = state.pos[k] - target[k];
    const a = -w * w * x - 2 * w * state.vel[k];
    state.vel[k] += a * dt;
    state.pos[k] += state.vel[k] * dt;
  }
}

export async function create3DViewer(host, { url, type, onPick, onPinClick, onStatus }) {
  host.classList.add("viewer", "viewer-3d");
  const canvasWrap = document.createElement("div");
  canvasWrap.className = "viewer-canvas";
  const overlay = document.createElement("div");
  overlay.className = "pin-layer";
  host.append(canvasWrap, overlay);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  canvasWrap.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  camera.up.set(0, 0, 1);
  scene.add(camera);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x1c3a63, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(0.6, 1, 1.4);
  camera.add(key);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;

  // ---- load geometry
  onStatus?.(type === "step" ? t("loading_step") : t("loading_model"));
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const buffer = await resp.arrayBuffer();
  let geometries;
  if (type === "step") geometries = stepToGeometries(await readStep(buffer));
  else geometries = [new STLLoader().parse(buffer)];
  if (!geometries.length) throw new Error("empty model");

  const mat = new THREE.MeshStandardMaterial({
    color: 0xdfe8f5, roughness: 0.55, metalness: 0.08, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x0b2747, transparent: true, opacity: 0.55 });
  const model = new THREE.Group();
  const meshes = [];
  let triCount = 0;
  for (const g of geometries) {
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    meshes.push(m);
    model.add(m);
    triCount += (g.index ? g.index.count : g.getAttribute("position").count) / 3;
  }
  // Feature edges: skip on very heavy meshes, they cost more than they show.
  const edges = new THREE.Group();
  if (triCount < 300000) {
    for (const g of geometries) edges.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 28), edgeMat));
    model.add(edges);
  }
  scene.add(model);

  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1e-3);

  // ---- camera fitting with a spring
  const fly = { active: false, pos: { pos: camera.position.clone(), vel: new THREE.Vector3() },
    tgt: { pos: controls.target.clone(), vel: new THREE.Vector3() }, toPos: new THREE.Vector3(), toTgt: new THREE.Vector3() };
  function viewFor(target, dir, dist) {
    return target.clone().add(dir.clone().normalize().multiplyScalar(dist));
  }
  function flyTo(tgt, camPos, instant = false) {
    fly.toTgt.copy(tgt); fly.toPos.copy(camPos);
    if (instant || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      camera.position.copy(camPos); controls.target.copy(tgt); fly.active = false; controls.update(); return;
    }
    fly.pos.pos.copy(camera.position); fly.pos.vel.set(0, 0, 0);
    fly.tgt.pos.copy(controls.target); fly.tgt.vel.set(0, 0, 0);
    fly.active = true;
  }
  const fitDist = () => radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * (camera.aspect < 1 ? 1.25 / camera.aspect : 1.1);
  function fit(instant = false) {
    camera.near = radius / 100; camera.far = radius * 100; camera.updateProjectionMatrix();
    flyTo(center, viewFor(center, new THREE.Vector3(1, -1.2, 0.9), fitDist()), instant);
  }
  // interrupt a fly as soon as the user grabs the model
  controls.addEventListener("start", () => { fly.active = false; });

  // ---- pins
  let pins = [];
  let draft = null;
  let pinMode = false;
  const v = new THREE.Vector3();
  const toCam = new THREE.Vector3();
  function pinEl(p) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pin" + (p.draft ? " pin-draft" : "");
    b.textContent = p.draft ? "+" : p.n;
    b.setAttribute("aria-label", p.draft ? t("pinned") : `${t("pinned")} ${p.n}`);
    if (!p.draft) b.addEventListener("click", (e) => { e.stopPropagation(); onPinClick?.(p.id); });
    overlay.append(b);
    return b;
  }
  function placePins() {
    const w = host.clientWidth, h = host.clientHeight;
    for (const p of draft ? [...pins, draft] : pins) {
      v.fromArray(p.pin.p).project(camera);
      const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
      p.el.style.transform = `translate(${x}px, ${y}px)`;
      p.el.hidden = v.z > 1;
      const n = p.pin.n || [0, 0, 1];
      toCam.copy(camera.position).sub(v.fromArray(p.pin.p));
      p.el.classList.toggle("pin-behind", toCam.dot(new THREE.Vector3().fromArray(n)) < 0 && !xray);
    }
  }
  function setPins(list) {
    pins.forEach((p) => p.el.remove());
    pins = list.filter((p) => p.pin?.k === "3d").map((p) => ({ ...p, el: null }));
    pins.forEach((p) => { p.el = pinEl(p); p.el.classList.toggle("pin-active", !!p.active); });
    dirty = true;
  }
  function setDraft(pin) {
    draft?.el.remove();
    draft = pin ? { pin, draft: true } : null;
    if (draft) draft.el = pinEl(draft);
    dirty = true;
  }
  function focus(id) {
    const p = pins.find((x) => x.id === id);
    if (!p) return;
    pins.forEach((x) => x.el.classList.toggle("pin-active", x.id === id));
    const at = new THREE.Vector3().fromArray(p.pin.p);
    const n = new THREE.Vector3().fromArray(p.pin.n || [0, 0, 1]);
    const dir = camera.position.clone().sub(controls.target).normalize().multiplyScalar(1).add(n.multiplyScalar(1.2));
    flyTo(at, viewFor(at, dir, fitDist() * 0.55));
  }

  // ---- picking
  const ray = new THREE.Raycaster();
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!pinMode || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(meshes, false)[0];
    if (!hit) return;
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 0, 1);
    if (n.dot(ray.ray.direction) > 0) n.negate();
    const r3 = (x) => Math.round(x * 1000) / 1000;
    onPick?.({ k: "3d", p: hit.point.toArray().map(r3), n: n.toArray().map(r3) });
  });

  // ---- display toggles
  let xray = false;
  function setXray(on) {
    xray = on;
    mat.transparent = on; mat.opacity = on ? 0.28 : 1; mat.depthWrite = !on; mat.needsUpdate = true;
    edgeMat.opacity = on ? 0.9 : 0.55;
    dirty = true;
  }
  function setEdges(on) { edges.visible = on; dirty = true; }
  function setPinMode(on) { pinMode = on; host.classList.toggle("is-picking", on); }

  // ---- loop
  let dirty = true;
  let raf = 0;
  let last = performance.now();
  const ro = new ResizeObserver(() => {
    const w = host.clientWidth, h = host.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    dirty = true;
  });
  ro.observe(host);
  controls.addEventListener("change", () => { dirty = true; });
  function tick(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    if (fly.active) {
      springTo(fly.pos, fly.toPos, dt);
      springTo(fly.tgt, fly.toTgt, dt);
      camera.position.copy(fly.pos.pos);
      controls.target.copy(fly.tgt.pos);
      if (fly.pos.pos.distanceTo(fly.toPos) < radius * 1e-4 && fly.pos.vel.length() < radius * 1e-3) fly.active = false;
      dirty = true;
    }
    controls.update();
    if (dirty) {
      renderer.render(scene, camera);
      placePins();
      dirty = false;
    }
    raf = requestAnimationFrame(tick);
  }
  ro.disconnect(); ro.observe(host);
  camera.aspect = host.clientWidth / Math.max(host.clientHeight, 1);
  renderer.setSize(host.clientWidth, host.clientHeight, false);
  fit(true);
  raf = requestAnimationFrame(tick);

  return {
    kind: "3d",
    size: [size.x, size.y, size.z],
    triangles: Math.round(triCount),
    fit: () => fit(false),
    setPins, setDraft, focus, setPinMode, setXray, setEdges,
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); renderer.dispose();
      geometries.forEach((g) => g.dispose());
      host.replaceChildren();
    },
  };
}
