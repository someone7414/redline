// PDF drawing viewer with pinned comments. Pins are stored as page number
// plus x/y as fractions of the page, so they survive any zoom level.
import { t } from "./i18n.js";

const BASE = new URL("../", import.meta.url).href;
let lib;
async function pdfjs() {
  if (!lib) {
    lib = await import(BASE + "vendor/pdfjs/pdf.min.mjs");
    lib.GlobalWorkerOptions.workerSrc = BASE + "vendor/pdfjs/pdf.worker.min.mjs";
  }
  return lib;
}

export async function createPdfViewer(host, { url, onPick, onPinClick, onStatus }) {
  host.classList.add("viewer", "viewer-pdf");
  const scroller = document.createElement("div");
  scroller.className = "pdf-scroll";
  host.append(scroller);
  onStatus?.(t("loading_model"));

  const { getDocument } = await pdfjs();
  const task = getDocument({ url, isEvalSupported: false });
  const doc = await task.promise;
  const pages = [];
  let zoom = 1;
  let pinMode = false;
  let pins = [];
  let draft = null;

  for (let i = 1; i <= Math.min(doc.numPages, 30); i++) {
    const page = await doc.getPage(i);
    const wrap = document.createElement("div");
    wrap.className = "pdf-page";
    const canvas = document.createElement("canvas");
    const layer = document.createElement("div");
    layer.className = "pin-layer";
    wrap.append(canvas, layer);
    scroller.append(wrap);
    const entry = { n: i, page, wrap, canvas, layer, task: null, renderedAt: 0 };
    wrap.addEventListener("click", (e) => {
      if (!pinMode || e.target.closest(".pin")) return;
      const r = wrap.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      const r4 = (v) => Math.round(v * 10000) / 10000;
      onPick?.({ k: "pdf", page: i, x: r4(x), y: r4(y) });
    });
    pages.push(entry);
  }

  async function render(entry) {
    const base = entry.page.getViewport({ scale: 1 });
    const cssW = Math.max(scroller.clientWidth - 32, 200) * zoom;
    const scale = cssW / base.width;
    const vp = entry.page.getViewport({ scale: scale * Math.min(devicePixelRatio, 2) });
    entry.wrap.style.width = `${cssW}px`;
    entry.wrap.style.aspectRatio = `${base.width} / ${base.height}`;
    if (entry.renderedAt === vp.width) return;
    entry.task?.cancel();
    const c = document.createElement("canvas");
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    entry.task = entry.page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: vp });
    try {
      await entry.task.promise;
      entry.canvas.replaceWith(c);
      entry.canvas = c;
      entry.renderedAt = vp.width;
    } catch { /* cancelled by a newer render */ }
  }
  const renderAll = () => Promise.all(pages.map(render));
  await renderAll();
  let rt;
  const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(renderAll, 120); });
  ro.observe(scroller);

  function pinEl(p) {
    const entry = pages[p.pin.page - 1];
    if (!entry) return null;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pin" + (p.draft ? " pin-draft" : "");
    b.textContent = p.draft ? "+" : p.n;
    b.style.left = `${p.pin.x * 100}%`;
    b.style.top = `${p.pin.y * 100}%`;
    b.setAttribute("aria-label", `${t("pinned")} ${p.n || ""}`);
    if (!p.draft) b.addEventListener("click", (e) => { e.stopPropagation(); onPinClick?.(p.id); });
    entry.layer.append(b);
    return b;
  }
  function setPins(list) {
    pins.forEach((p) => p.el?.remove());
    pins = list.filter((p) => p.pin?.k === "pdf").map((p) => ({ ...p }));
    pins.forEach((p) => { p.el = pinEl(p); p.el?.classList.toggle("pin-active", !!p.active); });
  }
  function setDraft(pin) {
    draft?.el?.remove();
    draft = pin ? { pin, draft: true } : null;
    if (draft) draft.el = pinEl(draft);
  }
  function focus(id) {
    const p = pins.find((x) => x.id === id);
    if (!p?.el) return;
    pins.forEach((x) => x.el?.classList.toggle("pin-active", x.id === id));
    const entry = pages[p.pin.page - 1];
    const top = entry.wrap.offsetTop + p.pin.y * entry.wrap.clientHeight - scroller.clientHeight / 2;
    const left = entry.wrap.offsetLeft + p.pin.x * entry.wrap.clientWidth - scroller.clientWidth / 2;
    scroller.scrollTo({ top, left, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  function setZoom(z) {
    const s = scroller;
    const fx = (s.scrollLeft + s.clientWidth / 2) / Math.max(s.scrollWidth, 1);
    const fy = (s.scrollTop + s.clientHeight / 2) / Math.max(s.scrollHeight, 1);
    zoom = Math.min(Math.max(z, 1), 4);
    renderAll();
    requestAnimationFrame(() => {
      s.scrollLeft = fx * s.scrollWidth - s.clientWidth / 2;
      s.scrollTop = fy * s.scrollHeight - s.clientHeight / 2;
    });
  }

  return {
    kind: "pdf",
    pageCount: doc.numPages,
    fit: () => setZoom(1),
    zoomIn: () => setZoom(zoom * 1.5),
    zoomOut: () => setZoom(zoom / 1.5),
    setPins, setDraft, focus,
    setPinMode(on) { pinMode = on; host.classList.toggle("is-picking", on); },
    dispose() { ro.disconnect(); task.destroy?.(); host.replaceChildren(); },
  };
}
