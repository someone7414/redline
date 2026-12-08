// Redline: router and views.
import { api, live, fileTypeOf, MAX_BYTES } from "./api.js";
import { t, getLang, setLang, ago } from "./i18n.js";
import { html, raw, esc, icon, LOGO, GOOGLE_G, mount, $, $$, toast, sheet, errMsg } from "./ui.js";

const CFG = window.REDLINE_CONFIG || {};
const app = $("#app");
let viewer = null;          // active 3D/PDF viewer
let routeToken = 0;         // guards against stale async renders

const CRIT = [["s_mfg", "c_mfg", false], ["s_tol", "c_tol", true], ["s_drw", "c_drw", true], ["s_int", "c_int", false]];
const PROCESSES = ["fdm", "sla", "cnc", "sheet", "casting", "molding", "other"];
const TYPE_LABEL = { stl: "STL", step: "STEP", pdf: "PDF" };
const fmtSize = (b) => b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

// ------------------------------------------------------------------ chrome

function renderChrome() {
  const u = api.user();
  mount($("#chrome"), html`
    ${!live ? html`<div class="banner">${t("preview_banner")}</div>` : ""}
    <header class="bar">
      <div class="bar-in">
        <a class="brand" href="#/" aria-label="Redline">${LOGO}<span>Redline</span></a>
        <nav class="nav" aria-label="Main">
          <a href="#/" data-nav="home">${t("nav_queue")}</a>
          <a href="#/browse" data-nav="browse">${t("nav_browse")}</a>
          <a href="#/guide" data-nav="guide">${t("nav_guide")}</a>
          <a href="#/post" data-nav="post" class="show-sm">${t("nav_post")}</a>
          ${u?.isAdmin ? html`<a href="#/admin" data-nav="admin">${t("nav_admin")}</a>` : ""}
        </nav>
        <div class="bar-end">
          <div class="seg seg-sm" role="group" aria-label="Language">
            <button type="button" data-lang="zh" aria-pressed="${getLang() === "zh"}">中</button>
            <button type="button" data-lang="en" aria-pressed="${getLang() === "en"}">EN</button>
          </div>
          <a class="btn btn-accent btn-sm hide-sm" href="#/post">${icon("upload")}${t("nav_post")}</a>
          ${u ? html`<a class="avatar" href="#/me" title="${t("nav_mine")}">${(u.name || "?").trim().slice(0, 1).toUpperCase()}</a>`
              : html`<button class="btn btn-ghost btn-sm" type="button" data-signin>${t("sign_in")}</button>`}
        </div>
      </div>
    </header>`);
  $$("[data-lang]").forEach((b) => b.addEventListener("click", () => { setLang(b.dataset.lang); renderChrome(); renderFooter(); route(); }));
  $("[data-signin]")?.addEventListener("click", () => signIn());
  markNav();
  setChromeH();
}
function setChromeH() {
  document.documentElement.style.setProperty("--chrome-h", `${$("#chrome").offsetHeight}px`);
}
addEventListener("resize", setChromeH);

function markNav() {
  const r = (location.hash.split("#")[1]?.split("/")[1] || "home").replace(/\?.*/, "");
  $$("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === r || (r === "" && a.dataset.nav === "home")));
}

function renderFooter() {
  mount($("#foot"), html`
    <div class="foot-in">
      <div class="foot-brand">${LOGO}<span>Redline</span></div>
      <p>${t("footer_about")}</p>
      <nav class="foot-links">
        <a href="#/guide">${t("nav_guide")}</a>
        <a href="#/guide#privacy">${t("privacy")}</a>
        ${CFG.bmcId ? html`<a href="https://www.buymeacoffee.com/${CFG.bmcId}" target="_blank" rel="noopener">${t("support")}</a>` : ""}
      </nav>
    </div>`);
}

// ------------------------------------------------------------------ auth

function signIn() {
  sessionStorage.setItem("redline-return", location.hash || "#/");
  const d = sheet(html`
    <form method="dialog" class="sheet-body signin">
      <button class="icon-btn sheet-x" type="button" data-close aria-label="${t("close")}">${icon("x")}</button>
      <div class="signin-mark">${LOGO}</div>
      <h2>${t("signin_title")}</h2>
      <p class="muted">${t("signin_sub")}</p>
      ${live ? html`
        ${CFG.google ? html`<button class="btn btn-wide btn-plain" type="button" data-google>${GOOGLE_G}${t("google")}</button>
          <div class="or"><span>${t("or")}</span></div>` : ""}
        <label class="field"><span>${t("email_label")}</span>
          <input type="email" name="email" required autocomplete="email" placeholder="${t("email_ph")}"></label>
        <button class="btn btn-wide btn-accent" type="submit" data-email>${icon("mail")}${t("send_link")}</button>
        <p class="note" data-sent hidden>${t("link_sent")}</p>`
      : html`<button class="btn btn-wide btn-accent" type="button" data-demo>${t("sign_in")}</button>`}
    </form>`);
  $("[data-google]", d)?.addEventListener("click", async () => {
    try { await api.signInGoogle(); } catch (e) { toast(errMsg(e), "bad"); }
  });
  $("[data-demo]", d)?.addEventListener("click", async () => { await api.signInEmail(); d.close(); });
  $("form", d).addEventListener("submit", async (e) => {
    if (!live) return;
    e.preventDefault();
    const btn = $("[data-email]", d);
    btn.disabled = true;
    try {
      await api.signInEmail($("[name=email]", d).value.trim());
      $("[data-sent]", d).hidden = false;
    } catch (err) { toast(errMsg(err), "bad"); }
    btn.disabled = false;
  });
}

function needSignIn() {
  if (api.user()) return false;
  signIn();
  return true;
}

// ------------------------------------------------------------------ cards

function card(d) {
  const needs = d.review_count === 0;
  return html`
    <a class="card" href="#/d/${d.id}">
      <div class="card-top">
        <span class="ftype ftype-${d.file_type}">${icon(d.file_type === "pdf" ? "file" : "box")}${TYPE_LABEL[d.file_type]}</span>
        ${d.visibility === "unlisted" ? html`<span class="tag">${icon("lock")}${t("unlisted")}</span>` : ""}
        ${d.hidden ? html`<span class="tag tag-warn">${t("hidden_badge")}</span>` : ""}
      </div>
      <h3>${d.title}</h3>
      <p class="card-sub">${[t("p_" + d.process), d.material, d.course].filter(Boolean).join(" · ")}</p>
      <div class="card-foot">
        <span class="muted">${d.author_name} · ${ago(d.created_at)}</span>
        <span class="count ${needs ? "count-needs" : ""}">${t("reviews_n", d.review_count)}</span>
      </div>
    </a>`;
}

function skeletonCards(n = 3) {
  return html`${Array.from({ length: n }, () => html`<div class="card card-skel"><i></i><i></i><i></i></div>`)}`;
}

// ------------------------------------------------------------------ home

async function viewHome(tok) {
  mount(app, html`
    <section class="hero">
      <div class="hero-copy">
        <h1>${t("hero_title")}</h1>
        <p class="lede">${t("hero_sub")}</p>
        <div class="hero-cta">
          <a class="btn btn-accent" href="#queue">${t("hero_cta_review")}${icon("arrow")}</a>
          <a class="btn btn-plain" href="#/post">${icon("upload")}${t("hero_cta_post")}</a>
        </div>
        <dl class="stats" data-stats></dl>
      </div>
      <div class="hero-art" aria-hidden="true">${heroArt()}</div>
    </section>
    <section class="how">
      ${[1, 2, 3].map((n) => html`<div class="how-step"><span class="how-n">${n}</span><div><h3>${t(`how_${n}_t`)}</h3><p>${t(`how_${n}`)}</p></div></div>`)}
    </section>
    <section class="section" id="queue">
      <div class="section-head">
        <div><h2>${t("queue_title")}</h2><p class="muted">${t("queue_sub")}</p></div>
        <div data-status></div>
      </div>
      <div class="grid" data-queue>${skeletonCards()}</div>
    </section>`);
  $("a[href='#queue']", app).addEventListener("click", (e) => { e.preventDefault(); $("#queue").scrollIntoView({ behavior: "smooth" }); });

  const [stats, queue, status] = await Promise.all([api.stats().catch(() => null), api.queue(12).catch(() => []), api.status().catch(() => null)]);
  if (tok !== routeToken) return;
  if (stats) mount($("[data-stats]"), html`
    <div><dt>${stats.designs}</dt><dd>${t("stat_designs")}</dd></div>
    <div><dt>${stats.reviews}</dt><dd>${t("stat_reviews")}</dd></div>
    <div><dt>${stats.people}</dt><dd>${t("stat_people")}</dd></div>`);
  if (status) mount($("[data-status]"), html`<p class="pill-note">${t("my_counts", status.reviews, status.designs, status.thanks)}</p>`);
  mount($("[data-queue]"), queue.length ? html`${queue.map(card)}` : html`<p class="empty">${t("queue_empty")}</p>`);
}

function heroArt() {
  // A drafting-style sketch of a flanged part with a redline correction.
  return raw(`<svg viewBox="0 0 420 320" class="sketch">
    <defs><pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20 0H0V20" fill="none" stroke="currentColor" stroke-opacity=".09"/></pattern></defs>
    <rect width="420" height="320" fill="url(#g)"/>
    <g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
      <path d="M90 230V120l60-34h150v110l-60 34H90z"/><path d="M90 120h150l60-34M240 120v110"/>
      <ellipse cx="165" cy="175" rx="30" ry="30"/><ellipse cx="165" cy="175" rx="13" ry="13"/>
      <circle cx="270" cy="128" r="9"/><circle cx="285" cy="170" r="9"/>
    </g>
    <g stroke="currentColor" stroke-width="1" stroke-opacity=".7" fill="currentColor" font-family="ui-monospace,monospace" font-size="11">
      <path d="M90 258h150M90 250v16M240 250v16" fill="none"/><text x="150" y="276" stroke="none">60.00 ±0.1</text>
      <path d="M62 120v110M54 120h16M54 230h16" fill="none"/><text x="20" y="180" stroke="none">45</text>
    </g>
    <g stroke="var(--accent)" fill="none" stroke-width="2.2" stroke-linecap="round">
      <circle cx="240" cy="230" r="17"/><path d="M254 242l38 30"/>
      <path d="M135 175c0-20 10-30 30-30" stroke-dasharray="4 5"/>
    </g>
    <g font-family="ui-sans-serif,system-ui" font-size="12.5" fill="var(--accent)" font-weight="600">
      <text x="296" y="286">${esc(t("sketch_note"))}</text>
    </g>
    <g class="sketch-pin"><circle cx="270" cy="128" r="12" fill="var(--accent)"/><text x="270" y="132.5" text-anchor="middle" font-size="12" font-weight="600" fill="#fff" font-family="ui-sans-serif,system-ui">1</text></g>
  </svg>`);
}

// ------------------------------------------------------------------ browse

async function viewBrowse(tok, params) {
  const state = { type: params.get("type") || "", sort: params.get("sort") || "new", q: params.get("q") || "", offset: 0 };
  mount(app, html`
    <section class="section">
      <div class="section-head"><h1 class="h-page">${t("browse_title")}</h1></div>
      <div class="filters">
        <label class="search">${icon("search")}<input type="search" placeholder="${t("search_ph")}" value="${state.q}" data-q></label>
        <div class="seg" role="group" data-type>
          ${[["", t("f_all")], ["stl", "STL"], ["step", "STEP"], ["pdf", "PDF"]].map(([v, l]) =>
            html`<button type="button" data-v="${v}" aria-pressed="${state.type === v}">${l}</button>`)}
        </div>
        <div class="seg" role="group" data-sort>
          ${[["new", t("sort_new")], ["needs", t("sort_needs")]].map(([v, l]) =>
            html`<button type="button" data-v="${v}" aria-pressed="${state.sort === v}">${l}</button>`)}
        </div>
      </div>
      <div class="grid" data-list>${skeletonCards(6)}</div>
      <div class="center"><button class="btn btn-plain" type="button" data-more hidden>${t("load_more")}</button></div>
    </section>`);
  const list = $("[data-list]"), more = $("[data-more]");
  async function load(reset) {
    if (reset) { state.offset = 0; mount(list, skeletonCards(6)); }
    const rows = await api.list({ ...state, limit: 24 }).catch((e) => { toast(errMsg(e), "bad"); return []; });
    if (tok !== routeToken) return;
    if (reset) list.innerHTML = "";
    list.insertAdjacentHTML("beforeend", html`${rows.map(card)}`.__raw);
    if (!list.children.length) mount(list, html`<p class="empty">${t("no_results")}</p>`);
    state.offset += rows.length;
    more.hidden = rows.length < 24;
  }
  const seg = (sel, key) => $$(`${sel} button`).forEach((b) => b.addEventListener("click", () => {
    state[key] = b.dataset.v;
    $$(`${sel} button`).forEach((x) => x.setAttribute("aria-pressed", x === b));
    load(true);
  }));
  seg("[data-type]", "type"); seg("[data-sort]", "sort");
  let qt;
  $("[data-q]").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { state.q = e.target.value; load(true); }, 250); });
  more.addEventListener("click", () => load(false));
  load(true);
}

// ------------------------------------------------------------------ design page

async function viewDesign(tok, id) {
  mount(app, html`<div class="page-loading"><span class="spinner"></span></div>`);
  let bundle;
  try { bundle = await api.bundle(id); } catch (e) { bundle = null; console.error(e); }
  if (tok !== routeToken) return;
  if (!bundle) {
    mount(app, html`<section class="section empty-state"><h1 class="h-page">${t("not_found")}</h1><a class="btn btn-plain" href="#/">${t("back_home")}</a></section>`);
    return;
  }
  const d = bundle.design;
  const me = api.user();
  const isOwner = me && me.id === d.owner;
  document.title = `${d.title} · Redline`;

  const ui = { tab: "comments", draftPin: null, replyTo: null, pinMode: false };

  mount(app, html`
    <div class="design">
      <div class="stage">
        <div class="stage-view" data-view><div class="stage-status"><span class="spinner"></span><span data-vstatus>${t("loading_model")}</span></div></div>
        <div class="toolbar" data-toolbar hidden>
          <button type="button" class="tb tb-pin" data-pinmode>${icon("pin")}<span>${t("pin_mode")}</span></button>
          <span class="tb-sep"></span>
          <button type="button" class="tb" data-fit title="${t("fit")}">${icon("fit")}<span class="tb-l">${t("fit")}</span></button>
          ${d.file_type === "pdf" ? html`
            <button type="button" class="tb" data-zout title="−">${icon("minus")}</button>
            <button type="button" class="tb" data-zin title="+">${icon("plus")}</button>`
          : html`
            <button type="button" class="tb" data-edges aria-pressed="true" title="${t("edges")}">${icon("edges")}<span class="tb-l">${t("edges")}</span></button>
            <button type="button" class="tb" data-xray aria-pressed="false" title="${t("xray")}">${icon("eye")}<span class="tb-l">${t("xray")}</span></button>
            <span class="tb-dims" data-dims></span>`}
        </div>
      </div>
      <aside class="panel">
        <header class="d-head">
          <div class="d-tags">
            <span class="ftype ftype-${d.file_type}">${icon(d.file_type === "pdf" ? "file" : "box")}${TYPE_LABEL[d.file_type]}</span>
            ${d.visibility === "unlisted" ? html`<span class="tag">${icon("lock")}${t("unlisted")}</span>` : ""}
            ${d.hidden ? html`<span class="tag tag-warn">${t("hidden_badge")}</span>` : ""}
          </div>
          <h1>${d.title}</h1>
          <p class="muted">${d.author_name} · ${ago(d.created_at)}</p>
          <dl class="facts">
            <div><dt>${t("process")}</dt><dd>${t("p_" + d.process)}</dd></div>
            ${d.material ? html`<div><dt>${t("material")}</dt><dd>${d.material}</dd></div>` : ""}
            ${d.course ? html`<div><dt>${t("course")}</dt><dd>${d.course}</dd></div>` : ""}
            <div><dt>${t("file")}</dt><dd class="mono">${fmtSize(d.file_size)}</dd></div>
          </dl>
          ${d.ask ? html`<div class="ask"><span>${t("ask_label")}</span><p>${d.ask}</p></div>` : ""}
          ${d.description ? html`<p class="desc">${d.description}</p>` : ""}
          <div class="d-actions">
            <button class="btn btn-plain btn-sm" type="button" data-share>${icon("link")}${t("copy_link")}</button>
            <a class="btn btn-plain btn-sm" href="${api.fileUrl(d)}" download="${d.file_name}" target="_blank" rel="noopener">${icon("download")}${t("download")}</a>
            ${isOwner ? html`
              <button class="btn btn-plain btn-sm" type="button" data-edit>${icon("pencil")}${t("edit")}</button>
              <button class="btn btn-plain btn-sm btn-danger" type="button" data-del>${icon("trash")}${t("delete")}</button>`
            : html`<button class="btn btn-quiet btn-sm" type="button" data-report="design:${d.id}">${icon("flag")}${t("report")}</button>`}
          </div>
        </header>
        <div class="tabs seg" role="tablist">
          <button type="button" role="tab" data-tab="comments" aria-selected="true">${icon("msg")}${t("tab_comments")} <b data-ncom></b></button>
          <button type="button" role="tab" data-tab="reviews" aria-selected="false">${icon("check")}${t("tab_reviews")} <b data-nrev></b></button>
        </div>
        <div class="tab-body" data-body></div>
      </aside>
    </div>`);

  // ---- viewer
  const host = $("[data-view]");
  const onPick = (pin) => {
    ui.draftPin = pin;
    setPinMode(false);
    viewer?.setDraft(pin);
    if (ui.tab !== "comments") switchTab("comments");
    renderComposer();
    $("[data-compose] textarea")?.focus();
  };
  const onPinClick = (cid) => {
    if (ui.tab !== "comments") switchTab("comments");
    const el = $(`[data-cid="${cid}"]`);
    if (el) { el.scrollIntoView({ block: "nearest", behavior: "smooth" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1200); }
    viewer?.focus(cid);
  };
  const onStatus = (s) => { const el = $("[data-vstatus]"); if (el) el.textContent = s; };
  try {
    const mod = d.file_type === "pdf" ? await import("./viewerpdf.js") : await import("./viewer3d.js");
    const make = d.file_type === "pdf" ? mod.createPdfViewer : mod.create3DViewer;
    const v = await make(host, { url: api.fileUrl(d), type: d.file_type, onPick, onPinClick, onStatus });
    if (tok !== routeToken) { v.dispose(); return; }
    viewer = v;
    $(".stage-status", host)?.remove();
    $("[data-toolbar]").hidden = false;
    if (v.size) $("[data-dims]").innerHTML = html`${icon("ruler")}<span class="mono">${v.size.map((x) => x.toFixed(1)).join(" × ")} mm</span>`.__raw;
    refreshPins();
  } catch (e) {
    console.error(e);
    if (tok !== routeToken) return;
    mount(host, html`<div class="stage-status stage-err">${t("load_failed")}<a class="btn btn-plain btn-sm" href="${api.fileUrl(d)}" download>${icon("download")}${t("download")}</a></div>`);
  }

  function setPinMode(on) {
    ui.pinMode = on;
    viewer?.setPinMode(on);
    const b = $("[data-pinmode]");
    b.classList.toggle("on", on);
    $("span", b).textContent = on ? (d.file_type === "pdf" ? t("pin_mode_pdf") : t("pin_mode_on")) : t("pin_mode");
  }
  $("[data-pinmode]").addEventListener("click", () => {
    if (needSignIn()) return;
    setPinMode(!ui.pinMode);
  });
  addEventListener("keydown", function esc(e) {
    if (tok !== routeToken) return removeEventListener("keydown", esc);
    if (e.key === "Escape" && ui.pinMode) setPinMode(false);
  });
  $("[data-fit]").addEventListener("click", () => viewer?.fit());
  $("[data-zin]")?.addEventListener("click", () => viewer?.zoomIn());
  $("[data-zout]")?.addEventListener("click", () => viewer?.zoomOut());
  const toggle = (sel, fn) => $(sel)?.addEventListener("click", (e) => {
    const b = e.currentTarget, on = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", on); viewer?.[fn](on);
  });
  toggle("[data-edges]", "setEdges"); toggle("[data-xray]", "setXray");

  // ---- header actions
  $("[data-share]").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(location.href); toast(t("copied")); } catch { prompt(t("copy_link"), location.href); }
  });
  $("[data-del]")?.addEventListener("click", async () => {
    if (!confirm(t("delete_confirm"))) return;
    try { await api.deleteDesign(d); go("#/me"); } catch (e) { toast(errMsg(e), "bad"); }
  });
  $("[data-edit]")?.addEventListener("click", () => editDesign(d, () => route()));
  bindReports(app);

  // ---- tabs
  function switchTab(name) {
    ui.tab = name;
    $$("[data-tab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
    renderBody();
  }
  $$("[data-tab]").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));

  async function reload() {
    const nb = await api.bundle(id).catch(() => null);
    if (!nb || tok !== routeToken) return;
    bundle = nb;
    refreshPins();
    renderBody();
  }

  function pinOrder() {
    const map = new Map();
    bundle.comments.filter((c) => c.pin && !c.parent_id).forEach((c, i) => map.set(c.id, i + 1));
    return map;
  }
  function refreshPins() {
    const order = pinOrder();
    viewer?.setPins(bundle.comments.filter((c) => c.pin && order.has(c.id)).map((c) => ({ id: c.id, n: order.get(c.id), pin: c.pin })));
    $("[data-ncom]").textContent = bundle.comments.length || "";
    $("[data-nrev]").textContent = bundle.reviews.length || "";
  }

  function renderBody() {
    const body = $("[data-body]");
    if (ui.tab === "comments") renderComments(body); else renderReviews(body);
    bindReports(body);
  }

  // ---- comments
  function renderComposer() {
    const box = $("[data-compose]");
    if (!box) return;
    if (!api.user()) {
      mount(box, html`<button class="signin-prompt" type="button" data-si>${icon("msg")}${t("sign_in_to_comment")}</button>`);
      $("[data-si]", box).addEventListener("click", signIn);
      return;
    }
    mount(box, html`
      <form class="composer">
        ${ui.draftPin ? html`<div class="chip-pin">${icon("pin")}${t("pinned")}<button type="button" data-unpin aria-label="${t("remove_pin")}">${icon("x")}</button></div>` : ""}
        <textarea name="body" rows="3" maxlength="4000" required placeholder="${t("comment_ph")}"></textarea>
        <div class="composer-foot">
          ${!ui.draftPin && viewer ? html`<button type="button" class="btn btn-quiet btn-sm" data-pinhint>${icon("pin")}${t("pin_mode")}</button>` : html`<span></span>`}
          <button class="btn btn-accent btn-sm" type="submit">${t("comment_post")}</button>
        </div>
      </form>`);
    $("[data-unpin]", box)?.addEventListener("click", () => { ui.draftPin = null; viewer?.setDraft(null); renderComposer(); });
    $("[data-pinhint]", box)?.addEventListener("click", () => setPinMode(true));
    $("form", box).addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = e.target.body.value.trim();
      if (!text) return;
      const btn = $("[type=submit]", e.target); btn.disabled = true;
      try {
        await api.addComment(d.id, text, ui.draftPin, null);
        ui.draftPin = null; viewer?.setDraft(null);
        await reload();
      } catch (err) { toast(errMsg(err), "bad"); btn.disabled = false; }
    });
  }

  function renderComments(body) {
    const order = pinOrder();
    const tops = bundle.comments.filter((c) => !c.parent_id);
    const kids = (pid) => bundle.comments.filter((c) => c.parent_id === pid);
    const one = (c, isReply) => html`
      <article class="comment ${isReply ? "reply" : ""} ${c.hidden ? "is-hidden" : ""}" data-cid="${c.id}">
        <header>
          ${order.has(c.id) ? html`<button type="button" class="pin pin-inline" data-goto="${c.id}" aria-label="${t("pinned")} ${order.get(c.id)}">${order.get(c.id)}</button>` : ""}
          <b>${c.author_name}</b><span class="muted">${ago(c.created_at)}</span>
          ${c.author === d.owner ? html`<span class="tag tag-owner">OP</span>` : ""}
        </header>
        <p>${c.body}</p>
        <footer>
          ${!isReply && api.user() ? html`<button type="button" class="link" data-reply="${c.id}">${icon("reply")}${t("reply")}</button>` : ""}
          ${api.user()?.id === c.author ? html`<button type="button" class="link" data-delc="${c.id}">${icon("trash")}${t("delete")}</button>`
            : api.user() ? html`<button type="button" class="link" data-report="comment:${c.id}">${icon("flag")}${t("report")}</button>` : ""}
        </footer>
        ${!isReply ? html`<div class="replies">${kids(c.id).map((k) => one(k, true))}</div>
          ${ui.replyTo === c.id ? html`<form class="reply-form" data-replyform="${c.id}">
            <textarea name="body" rows="2" maxlength="4000" required placeholder="${t("reply_ph")}"></textarea>
            <button class="btn btn-accent btn-sm" type="submit">${t("reply")}</button></form>` : ""}` : ""}
      </article>`;
    mount(body, html`
      <div data-compose></div>
      <div class="comments">${tops.length ? tops.map((c) => one(c, false)) : html`<p class="empty">${t("no_comments")}</p>`}</div>`);
    renderComposer();
    $$("[data-goto]", body).forEach((b) => b.addEventListener("click", () => viewer?.focus(b.dataset.goto)));
    $$("[data-reply]", body).forEach((b) => b.addEventListener("click", () => {
      ui.replyTo = ui.replyTo === b.dataset.reply ? null : b.dataset.reply;
      renderBody();
      $(`[data-replyform] textarea`)?.focus();
    }));
    $$("[data-delc]", body).forEach((b) => b.addEventListener("click", async () => {
      try { await api.deleteComment(b.dataset.delc); await reload(); } catch (e) { toast(errMsg(e), "bad"); }
    }));
    $$("[data-replyform]", body).forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = f.body.value.trim(); if (!text) return;
      try { await api.addComment(d.id, text, null, f.dataset.replyform); ui.replyTo = null; await reload(); }
      catch (err) { toast(errMsg(err), "bad"); }
    }));
  }

  // ---- reviews
  function renderReviews(body) {
    const revs = bundle.reviews;
    const mine = me && revs.find((r) => r.reviewer === me.id);
    const avg = (k) => { const v = revs.map((r) => r[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const meter = (v) => html`<span class="meter" aria-hidden="true">${[1, 2, 3, 4, 5].map((i) => html`<i class="${v != null && i <= Math.round(v) ? "on" : ""}"></i>`)}</span>`;
    const canWrite = api.user() && !isOwner && !mine;
    mount(body, html`
      ${revs.length ? html`<section class="avg">
        <h3>${t("rubric_avg")}</h3>
        ${CRIT.map(([k, label]) => { const a = avg(k); return html`<div class="avg-row"><span>${t(label)}</span>${meter(a)}<b class="mono">${a == null ? "–" : a.toFixed(1)}</b></div>`; })}
      </section>` : ""}
      ${isOwner ? html`<p class="note">${t("own_design")}</p>` : ""}
      ${!api.user() ? html`<button class="signin-prompt" type="button" data-si>${icon("check")}${t("sign_in_to_comment")}</button>` : ""}
      ${canWrite ? reviewForm() : ""}
      <div class="reviews">
        ${revs.length ? revs.map((r) => html`
          <article class="review ${r.hidden ? "is-hidden" : ""}" data-rid="${r.id}">
            <header><b>${r.reviewer_name}</b><span class="muted">${ago(r.created_at)}</span>
              ${r.thanked ? html`<span class="tag tag-good">${icon("thumb")}${t("thanked")}</span>` : ""}</header>
            <div class="scores">${CRIT.map(([k, label]) => html`<span class="score"><span>${t(label)}</span><b class="mono">${r[k] ?? t("na")}</b></span>`)}</div>
            ${r.strengths ? html`<h4>${t("strengths")}</h4><p>${r.strengths}</p>` : ""}
            <h4>${t("improve")}</h4><p>${r.improve}</p>
            <footer>
              ${isOwner && !r.thanked ? html`<button type="button" class="link" data-thank="${r.id}">${icon("thumb")}${t("thank")}</button>` : ""}
              ${me?.id === r.reviewer ? html`<button type="button" class="link" data-delr="${r.id}">${icon("trash")}${t("delete")}</button>`
                : api.user() ? html`<button type="button" class="link" data-report="review:${r.id}">${icon("flag")}${t("report")}</button>` : ""}
            </footer>
          </article>`) : (!canWrite ? html`<p class="empty">${t("no_reviews")}</p>` : "")}
      </div>`);
    $("[data-si]", body)?.addEventListener("click", signIn);
    $$("[data-thank]", body).forEach((b) => b.addEventListener("click", async () => {
      try { await api.thank(b.dataset.thank); await reload(); } catch (e) { toast(errMsg(e), "bad"); }
    }));
    $$("[data-delr]", body).forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("delete") + "?")) return;
      try { await api.deleteReview(b.dataset.delr); await reload(); } catch (e) { toast(errMsg(e), "bad"); }
    }));
    const f = $("[data-review]", body);
    if (f) bindReviewForm(f);
  }

  function reviewForm() {
    return html`
      <form class="review-form" data-review>
        <h3>${t("write_review")}</h3>
        ${CRIT.map(([k, label, optional]) => html`
          <fieldset class="crit">
            <legend>${t(label)}</legend>
            <p class="hint">${t(label + "_h")}</p>
            <div class="seg seg-score" role="radiogroup" aria-label="${t(label)}">
              ${[1, 2, 3, 4, 5].map((n) => html`<label><input type="radio" name="${k}" value="${n}"><span title="${t("s" + n)}">${n}</span></label>`)}
              ${optional ? html`<label><input type="radio" name="${k}" value=""><span>${t("na")}</span></label>` : ""}
            </div>
            <p class="score-word" data-word="${k}"></p>
          </fieldset>`)}
        <label class="field"><span>${t("strengths")}</span><textarea name="strengths" rows="2" maxlength="2000" placeholder="${t("strengths_ph")}"></textarea></label>
        <label class="field"><span>${t("improve")}</span><textarea name="improve" rows="5" maxlength="4000" placeholder="${t("improve_ph")}"></textarea>
          <small class="counter" data-counter>0 / 30</small></label>
        <button class="btn btn-accent btn-wide" type="submit">${t("submit_review")}</button>
      </form>`;
  }

  function bindReviewForm(f) {
    f.addEventListener("change", (e) => {
      if (e.target.type === "radio") {
        const w = $(`[data-word="${e.target.name}"]`, f);
        w.textContent = e.target.value ? t("s" + e.target.value) : t("na");
      }
    });
    const imp = f.improve, counter = $("[data-counter]", f);
    imp.addEventListener("input", () => {
      const n = imp.value.trim().length;
      counter.textContent = n >= 30 ? `${n}` : `${n} / 30`;
      counter.classList.toggle("ok", n >= 30);
    });
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = (k) => { const r = f.querySelector(`[name=${k}]:checked`); return r ? (r.value ? +r.value : null) : undefined; };
      const r = { s_mfg: val("s_mfg"), s_tol: val("s_tol") ?? null, s_drw: val("s_drw") ?? null, s_int: val("s_int"),
        strengths: f.strengths.value.trim(), improve: imp.value.trim() };
      if (!r.s_mfg || !r.s_int) return toast(t("need_scores"), "bad");
      if (r.improve.length < 30) { imp.focus(); return toast(t("need_improve"), "bad"); }
      const btn = $("[type=submit]", f); btn.disabled = true;
      try { await api.addReview(d.id, r); toast(t("review_thanks"), "good"); await reload(); }
      catch (err) { toast(errMsg(err), "bad"); btn.disabled = false; }
    });
  }

  renderBody();
}

function editDesign(d, done) {
  const dlg = sheet(html`
    <form method="dialog" class="sheet-body">
      <button class="icon-btn sheet-x" type="button" data-close aria-label="${t("close")}">${icon("x")}</button>
      <h2>${t("edit")}</h2>
      ${designFields(d)}
      <button class="btn btn-accent btn-wide" type="submit">${t("save")}</button>
    </form>`);
  $("form", dlg).addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api.updateDesign(d.id, readFields(e.target)); dlg.close(); toast(t("saved")); done(); }
    catch (err) { toast(errMsg(err), "bad"); }
  });
}

function bindReports(root) {
  $$("[data-report]", root).forEach((b) => {
    if (b.dataset.bound) return;
    b.dataset.bound = 1;
    b.addEventListener("click", () => {
      if (needSignIn()) return;
      const [kind, target] = b.dataset.report.split(":");
      const dlg = sheet(html`
        <form method="dialog" class="sheet-body">
          <button class="icon-btn sheet-x" type="button" data-close aria-label="${t("close")}">${icon("x")}</button>
          <h2>${t("report_title")}</h2>
          <fieldset class="radios"><legend>${t("report_reason")}</legend>
            ${["spam", "plagiarism", "offensive", "other"].map((r, i) => html`<label><input type="radio" name="reason" value="${r}" ${raw(i === 0 ? "checked" : "")}>${t("r_" + r)}</label>`)}
          </fieldset>
          <label class="field"><span>${t("report_note")}</span><textarea name="note" rows="2" maxlength="500"></textarea></label>
          <button class="btn btn-accent btn-wide" type="submit">${icon("flag")}${t("report_send")}</button>
        </form>`);
      $("form", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        try { await api.report(kind, target, e.target.reason.value, e.target.note.value.trim()); dlg.close(); toast(t("report_done")); }
        catch (err) { toast(errMsg(err), "bad"); }
      });
    });
  });
}

// ------------------------------------------------------------------ post

function designFields(d = {}) {
  return html`
    <label class="field"><span>${t("f_title")}</span><input name="title" required minlength="3" maxlength="120" value="${d.title || ""}" placeholder="${t("f_title_ph")}"></label>
    <label class="field"><span>${t("f_ask")}</span><input name="ask" maxlength="600" value="${d.ask || ""}" placeholder="${t("f_ask_ph")}"></label>
    <div class="field-row">
      <label class="field"><span>${t("f_process")}</span><select name="process">
        ${PROCESSES.map((p) => html`<option value="${p}" ${raw(p === (d.process || "fdm") ? "selected" : "")}>${t("p_" + p)}</option>`)}
      </select></label>
      <label class="field"><span>${t("f_material")}</span><input name="material" maxlength="60" value="${d.material || ""}" placeholder="${t("f_material_ph")}"></label>
    </div>
    <label class="field"><span>${t("f_course")}</span><input name="course" maxlength="80" value="${d.course || ""}" placeholder="${t("f_course_ph")}"></label>
    <label class="field"><span>${t("f_desc")}</span><textarea name="description" rows="3" maxlength="4000" placeholder="${t("f_desc_ph")}">${d.description || ""}</textarea></label>
    <fieldset class="vis"><legend>${t("f_vis")}</legend>
      ${[["public", "globe"], ["unlisted", "lock"]].map(([v, ic]) => html`
        <label class="vis-opt"><input type="radio" name="visibility" value="${v}" ${raw((d.visibility || "public") === v ? "checked" : "")}>
          <span>${icon(ic)}<b>${t("vis_" + v)}</b><small>${t("vis_" + v + "_h")}</small></span></label>`)}
    </fieldset>`;
}
function readFields(f) {
  return {
    title: f.title.value.trim(), ask: f.ask.value.trim(), process: f.process.value, material: f.material.value.trim(),
    course: f.course.value.trim(), description: f.description.value.trim(), visibility: f.visibility.value,
  };
}

async function viewPost(tok) {
  if (!api.user()) {
    mount(app, html`<section class="section narrow empty-state"><h1 class="h-page">${t("post_title")}</h1>
      <p class="muted">${t("signin_sub")}</p><button class="btn btn-accent" type="button" data-si>${t("sign_in")}</button></section>`);
    $("[data-si]").addEventListener("click", signIn);
    return;
  }
  mount(app, html`<div class="page-loading"><span class="spinner"></span></div>`);
  const st = await api.status().catch(() => null);
  if (tok !== routeToken) return;
  if (st && !st.can_post) {
    mount(app, html`<section class="section narrow gate">
      <div class="gate-mark">1 : 1</div>
      <h1 class="h-page">${t("post_gate_t")}</h1>
      <p class="lede">${t("post_gate", st.reviews, st.designs)}</p>
      <a class="btn btn-accent" href="#/">${t("post_gate_cta")}${icon("arrow")}</a></section>`);
    return;
  }
  let file = null, preview = null;
  mount(app, html`
    <section class="section post">
      <h1 class="h-page">${t("post_title")}</h1>
      <div class="post-grid">
        <div class="post-file">
          <label class="drop" data-drop>
            <input type="file" accept=".stl,.step,.stp,.pdf" hidden data-file>
            ${icon("upload", "i-lg")}<b>${t("drop")}</b><span class="link">${t("drop_or")}</span><small>${t("drop_hint")}</small>
          </label>
          <div class="post-preview" data-preview hidden></div>
          <p class="file-line" data-fileline hidden></p>
        </div>
        <form class="post-form" data-form>
          ${designFields()}
          <label class="check"><input type="checkbox" name="rules" required><span>${t("f_rules")}</span></label>
          <button class="btn btn-accent btn-wide" type="submit" disabled data-submit>${icon("upload")}${t("publish")}</button>
        </form>
      </div>
    </section>`);
  const drop = $("[data-drop]"), input = $("[data-file]"), form = $("[data-form]");
  async function pick(f) {
    if (!f) return;
    const type = fileTypeOf(f.name);
    if (!type) return toast(t("bad_type"), "bad");
    if (f.size > MAX_BYTES) return toast(t("too_big"), "bad");
    file = f;
    if (!form.title.value) form.title.value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 120);
    $("[data-fileline]").hidden = false;
    mount($("[data-fileline]"), html`<span class="ftype ftype-${type}">${TYPE_LABEL[type]}</span><span class="mono">${f.name}</span><span class="muted">${fmtSize(f.size)}</span><button type="button" class="link" data-change>${t("edit")}</button>`);
    $("[data-change]").addEventListener("click", () => input.click());
    drop.hidden = true;
    const box = $("[data-preview]");
    box.hidden = false;
    preview?.dispose(); box.replaceChildren();
    const url = URL.createObjectURL(f);
    try {
      const mod = type === "pdf" ? await import("./viewerpdf.js") : await import("./viewer3d.js");
      preview = await (type === "pdf" ? mod.createPdfViewer : mod.create3DViewer)(box, { url, type });
    } catch (e) { console.error(e); mount(box, html`<div class="stage-status stage-err">${t("load_failed")}</div>`); }
    validate();
  }
  input.addEventListener("change", () => pick(input.files[0]));
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => pick(e.dataTransfer.files[0]));
  const validate = () => { $("[data-submit]").disabled = !(file && form.checkValidity()); };
  form.addEventListener("input", validate);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!file) return;
    const btn = $("[data-submit]");
    btn.disabled = true;
    btn.innerHTML = html`<span class="spinner spinner-sm"></span>${t("uploading")}`.__raw;
    try {
      const id = await api.createDesign(readFields(form), file);
      preview?.dispose(); preview = null;
      go(`#/d/${id}`);
    } catch (err) {
      toast(`${t("post_failed")} ${errMsg(err)}`, "bad");
      btn.disabled = false;
      btn.innerHTML = html`${icon("upload")}${t("publish")}`.__raw;
    }
  });
  cleanup = () => preview?.dispose();
}

// ------------------------------------------------------------------ me

async function viewMe(tok) {
  const u = api.user();
  if (!u) { go("#/"); signIn(); return; }
  mount(app, html`<div class="page-loading"><span class="spinner"></span></div>`);
  const [mine, st] = await Promise.all([api.mine(), api.status()]);
  if (tok !== routeToken) return;
  mount(app, html`
    <section class="section">
      <div class="section-head">
        <div><h1 class="h-page">${t("mine_title")}</h1>
          ${st ? html`<p class="muted">${t("my_counts", st.reviews, st.designs, st.thanks)}</p>` : ""}</div>
        <a class="btn btn-accent" href="#/post">${icon("upload")}${t("nav_post")}</a>
      </div>
      <div class="grid">${mine.length ? mine.map(card) : html`<p class="empty">${t("mine_empty")}</p>`}</div>
    </section>
    <section class="section narrow">
      <form class="profile" data-profile>
        <p class="muted">${t("signed_in_as")} ${u.email || u.name}</p>
        <label class="field"><span>${t("display_name")}</span><input name="name" required maxlength="40" value="${u.name}"></label>
        <div class="row"><button class="btn btn-plain" type="submit">${t("save")}</button>
          <button class="btn btn-quiet" type="button" data-out>${icon("out")}${t("sign_out")}</button>
          ${!live ? html`<button class="btn btn-quiet" type="button" data-reset>Reset preview data</button>` : ""}</div>
      </form>
    </section>`);
  $("[data-profile]").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api.updateName(e.target.name.value.trim()); toast(t("saved")); renderChrome(); } catch (err) { toast(errMsg(err), "bad"); }
  });
  $("[data-out]").addEventListener("click", async () => { await api.signOut(); go("#/"); });
  $("[data-reset]")?.addEventListener("click", () => api.resetDemo());
}

// ------------------------------------------------------------------ admin

async function viewAdmin(tok) {
  if (!api.user()?.isAdmin) { go("#/"); return; }
  mount(app, html`<div class="page-loading"><span class="spinner"></span></div>`);
  const rows = await api.adminReports().catch((e) => { toast(errMsg(e), "bad"); return []; });
  if (tok !== routeToken) return;
  mount(app, html`
    <section class="section narrow">
      <h1 class="h-page">${t("admin_title")}</h1>
      ${rows.length ? rows.map((r) => html`
        <article class="report-row">
          <header><span class="tag">${t("k_" + r.kind)}</span><b>${r.count}×</b>
            ${r.hidden ? html`<span class="tag tag-warn">${t("hidden_badge")}</span>` : ""}<span class="muted">${ago(r.last)}</span></header>
          <p class="quote">${r.preview || "—"}</p>
          <ul class="reasons">${r.reasons.map((x) => html`<li>${t("r_" + x.reason)}${x.note ? html`: ${x.note}` : ""} <span class="muted">· ${x.by}</span></li>`)}</ul>
          <div class="row">
            ${r.design_id ? html`<a class="btn btn-plain btn-sm" href="#/d/${r.design_id}">${t("open")}</a>` : ""}
            <button class="btn btn-plain btn-sm" type="button" data-act="restore" data-k="${r.kind}" data-t="${r.target}">${t("a_restore")}</button>
            <button class="btn btn-plain btn-sm" type="button" data-act="hide" data-k="${r.kind}" data-t="${r.target}">${t("a_hide")}</button>
            <button class="btn btn-plain btn-sm btn-danger" type="button" data-act="delete" data-k="${r.kind}" data-t="${r.target}">${t("a_delete")}</button>
          </div>
        </article>`) : html`<p class="empty">${t("admin_empty")}</p>`}
    </section>`);
  $$("[data-act]").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.act === "delete" && !confirm(t("a_delete") + "?")) return;
    try { await api.adminAct(b.dataset.k, b.dataset.t, b.dataset.act); route(); } catch (e) { toast(errMsg(e), "bad"); }
  }));
}

// ------------------------------------------------------------------ guide

function viewGuide() {
  const zh = getLang() === "zh";
  const anchors = [1, 2, 3, 4, 5].map((n) => html`<li><b class="mono">${n}</b> ${t("s" + n)}</li>`);
  mount(app, html`
    <article class="section narrow prose">
      <h1 class="h-page">${t("guide_title")}</h1>
      ${zh ? html`
        <p class="lede">好的審查會讓設計者知道<b>要改什麼、改在哪裡、為什麼</b>。「看起來不錯」對誰都沒有幫助。</p>
        <ol class="steps">
          <li><b>先讀設計者的問題。</b>頁面上方的「想要回饋的地方」是他們最在意的事，先回答它。</li>
          <li><b>把問題釘在幾何上。</b>按「釘一則留言」再點模型或圖面。一個問題一根釘子。</li>
          <li><b>給數字。</b>「壁太薄」不如「壁厚 0.8 mm，FDM 0.4 mm 噴嘴建議至少 1.2 mm」。</li>
          <li><b>說明原因。</b>引用製程限制、標準（ISO 2768、ISO 286、ASME Y14.5）或計算。</li>
          <li><b>最後打分數。</b>四項指標各 1 到 5 分；沒有工程圖時，圖面標準選「不適用」。</li>
        </ol>`
      : html`
        <p class="lede">A good review tells the designer <b>what to change, where, and why</b>. "Looks good" helps nobody.</p>
        <ol class="steps">
          <li><b>Read their question first.</b> "Looking for feedback on" is what they care about most. Answer it.</li>
          <li><b>Pin problems to the geometry.</b> Press "Pin a comment" and click the model or drawing. One pin per issue.</li>
          <li><b>Give numbers.</b> Not "wall too thin" but "wall is 0.8 mm; with a 0.4 mm nozzle keep it at 1.2 mm or more".</li>
          <li><b>Say why.</b> Cite the process limit, the standard (ISO 2768, ISO 286, ASME Y14.5) or a quick calculation.</li>
          <li><b>Score it last.</b> Four criteria, 1 to 5 each. Pick N/A for drawing standards when there is no drawing.</li>
        </ol>`}
      <h2>${zh ? "評分指標" : "The rubric"}</h2>
      <div class="rubric">${CRIT.map(([, label]) => html`<div><h3>${t(label)}</h3><p>${t(label + "_h")}</p></div>`)}</div>
      <ul class="anchors">${anchors}</ul>
      <h2>${zh ? "審一份，上傳一份" : "Give one, get one"}</h2>
      <p>${zh ? "每上傳一份設計之前，需要先替別人寫一份審查（「該修改的地方」至少 30 字）。這讓每份設計都能得到回饋。待審清單會把審查數最少的設計排在最前面。"
        : "Before each design you post, you write one review for someone else, with at least 30 characters on what to change. That's how every design gets feedback. The queue puts designs with the fewest reviews first."}</p>
      <h2>${zh ? "社群規則" : "Community rules"}</h2>
      <ul>
        ${zh ? html`<li>批評設計，不批評人。</li><li>只上傳你自己的作品，或你有權分享的檔案。</li><li>不要上傳機密、受保密協議約束或未公開的公司檔案。</li><li>作業：先確認老師允許同儕回饋。</li><li>三位不同使用者檢舉後，內容會先被隱藏，等待管理員確認。</li>`
          : html`<li>Critique the design, not the person.</li><li>Only post your own work, or files you have the right to share.</li><li>No confidential, NDA or unreleased company files.</li><li>Coursework: check that your instructor allows peer feedback.</li><li>After reports from three different people, an item is hidden until the admin checks it.</li>`}
      </ul>
      <h2 id="privacy">${t("privacy")}</h2>
      <ul>
        ${zh ? html`<li><b>公開</b>的設計會出現在清單和搜尋中，任何人都能下載。</li><li><b>僅限連結</b>的設計不會被列出，但拿到連結的人都能檢視、下載和留言。這不是加密，不要拿來放機密檔案。</li><li>檔案存放在 Supabase（美國），你可以隨時刪除自己的設計，檔案會一起刪除。</li><li>我們只保存你的 email（用於登入）和你設定的顯示名稱。網站不使用廣告追蹤。</li>`
          : html`<li><b>Public</b> designs are listed and searchable, and anyone can download them.</li><li><b>Link-only</b> designs are not listed, but anyone with the link can view, download and comment. It's not encryption; don't use it for confidential files.</li><li>Files are stored with Supabase (US). Delete your design any time and its file goes with it.</li><li>We keep your email (for sign-in) and the display name you choose. No ad tracking.</li>`}
      </ul>
    </article>`);
  if (location.hash.includes("#privacy")) setTimeout(() => $("#privacy")?.scrollIntoView(), 50);
}

// ------------------------------------------------------------------ router

let cleanup = null;
async function route() {
  const tok = ++routeToken;
  try { viewer?.dispose(); } catch (e) { console.warn(e); }
  try { cleanup?.(); } catch (e) { console.warn(e); }
  viewer = null; cleanup = null;
  $$("dialog.sheet").forEach((d) => d.close());
  const hash = location.hash.replace(/^#/, "").split("#")[0] || "/";
  const [path, query] = hash.split("?");
  const parts = path.split("/").filter(Boolean);
  const params = new URLSearchParams(query || "");
  document.title = "Redline · CAD peer review for engineering students";
  document.body.dataset.route = parts[0] || "home";
  markNav();
  scrollTo(0, 0);
  try {
    switch (parts[0]) {
      case undefined: return await viewHome(tok);
      case "browse": return await viewBrowse(tok, params);
      case "d": return await viewDesign(tok, parts[1]);
      case "post": return await viewPost(tok);
      case "me": return await viewMe(tok);
      case "admin": return await viewAdmin(tok);
      case "guide": return viewGuide();
      default: return await viewHome(tok);
    }
  } catch (e) {
    console.error(e);
    mount(app, html`<section class="section empty-state"><h1 class="h-page">${t("error")}</h1><p class="muted">${errMsg(e)}</p>
      <button class="btn btn-plain" type="button" onclick="location.reload()">${t("try_again")}</button></section>`);
  }
}

addEventListener("hashchange", () => route());

(async function start() {
  await api.ready.catch(() => {});
  // Back from a sign-in link: drop ?code= from the address bar and return to where they were.
  if (location.search.includes("code=") || location.search.includes("error")) {
    const back = sessionStorage.getItem("redline-return") || "#/";
    history.replaceState(null, "", location.pathname + back);
  }
  api.onAuth(() => { renderChrome(); route(); });
  renderChrome();
  renderFooter();
  route();
})();
