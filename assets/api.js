// Data layer. Two backends with the same shape:
//  - Supabase (live), when assets/config.js has a URL and key
//  - Demo, which keeps sample data in localStorage so the site can be tried before setup.
import { DEMO_SEED } from "./demo-seed.js";

const CFG = window.REDLINE_CONFIG || {};
const MAX = 20 * 1024 * 1024;
export const MAX_BYTES = MAX;

export function fileTypeOf(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (ext === "stl") return "stl";
  if (ext === "step" || ext === "stp") return "step";
  if (ext === "pdf") return "pdf";
  return null;
}

function cleanName(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const base = name.slice(0, -(ext.length + 1)).normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").slice(0, 80) || "design";
  return `${base}.${ext}`;
}

// ------------------------------------------------------------------ Supabase

function makeLive() {
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
    auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true },
  });
  let me = null;
  const listeners = new Set();

  async function loadMe(session) {
    if (!session?.user) { me = null; return; }
    const { data } = await sb.from("profiles").select("id, display_name, is_admin").eq("id", session.user.id).maybeSingle();
    me = { id: session.user.id, email: session.user.email, name: data?.display_name || session.user.email, isAdmin: !!data?.is_admin };
  }
  const ready = sb.auth.getSession().then(({ data }) => loadMe(data.session));
  sb.auth.onAuthStateChange((evt, session) => {
    if (evt === "INITIAL_SESSION") return;
    setTimeout(async () => { await loadMe(session); listeners.forEach((f) => f(me)); }, 0);
  });

  const ok = ({ data, error }) => { if (error) throw error; return data; };
  const cols = "id, owner, title, course, process, material, file_type, visibility, review_count, comment_count, hidden, created_at, author:profiles!designs_owner_fkey(display_name)";
  const flat = (d) => ({ ...d, author_name: d.author?.display_name || d.author_name });

  return {
    mode: "live",
    ready,
    user: () => me,
    onAuth: (f) => listeners.add(f),
    async signInGoogle() {
      ok(await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } }));
    },
    async signInEmail(email) {
      ok(await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } }));
    },
    async signOut() { await sb.auth.signOut(); me = null; listeners.forEach((f) => f(me)); },
    async stats() { return ok(await sb.rpc("site_stats")); },
    async status() { return me ? ok(await sb.rpc("my_status")) : null; },
    async queue(limit = 12) { return ok(await sb.rpc("review_queue", { p_limit: limit })); },
    async list({ type = "", q = "", sort = "new", offset = 0, limit = 24 } = {}) {
      let query = sb.from("designs").select(cols).eq("visibility", "public").eq("hidden", false);
      if (type) query = query.eq("file_type", type);
      if (q) {
        const s = q.replace(/[%,()*.:"\\]/g, " ").trim();
        if (s) query = query.or(`title.ilike.*${s}*,course.ilike.*${s}*,material.ilike.*${s}*`);
      }
      query = sort === "needs" ? query.order("review_count").order("created_at") : query.order("created_at", { ascending: false });
      return ok(await query.range(offset, offset + limit - 1)).map(flat);
    },
    async mine() {
      if (!me) return [];
      return ok(await sb.from("designs").select(cols).eq("owner", me.id).order("created_at", { ascending: false })).map(flat);
    },
    async bundle(id) { return ok(await sb.rpc("design_bundle", { p_id: id })); },
    fileUrl(d) { return sb.storage.from("designs").getPublicUrl(d.file_path).data.publicUrl; },
    async createDesign(fields, file) {
      const id = crypto.randomUUID();
      const type = fileTypeOf(file.name);
      const path = `${me.id}/${id}/${cleanName(file.name)}`;
      ok(await sb.storage.from("designs").upload(path, file, {
        contentType: type === "pdf" ? "application/pdf" : "application/octet-stream", upsert: false,
      }));
      const { error } = await sb.from("designs").insert({
        id, ...fields, file_path: path, file_name: file.name.slice(0, 200), file_type: type, file_size: file.size,
      });
      if (error) { await sb.storage.from("designs").remove([path]); throw error; }
      return id;
    },
    async updateDesign(id, fields) { ok(await sb.from("designs").update(fields).eq("id", id)); },
    async deleteDesign(d) {
      ok(await sb.from("designs").delete().eq("id", d.id));
      if (d.owner === me?.id) await sb.storage.from("designs").remove([d.file_path]);
    },
    async addComment(design_id, body, pin = null, parent_id = null) {
      ok(await sb.from("comments").insert({ design_id, body, pin, parent_id }));
    },
    async deleteComment(id) { ok(await sb.from("comments").delete().eq("id", id)); },
    async addReview(design_id, r) { ok(await sb.from("reviews").insert({ design_id, ...r })); },
    async deleteReview(id) { ok(await sb.from("reviews").delete().eq("id", id)); },
    async thank(id) { ok(await sb.rpc("thank_review", { p_id: id })); },
    async report(kind, target, reason, note) {
      const { error } = await sb.from("reports").insert({ kind, target, reason, note });
      if (error && error.code !== "23505") throw error; // already reported by you: fine
    },
    async updateName(name) {
      ok(await sb.from("profiles").update({ display_name: name }).eq("id", me.id));
      me.name = name;
    },
    async adminReports() { return ok(await sb.rpc("admin_reports")); },
    async adminAct(kind, target, action) { ok(await sb.rpc("admin_act", { p_kind: kind, p_target: target, p_action: action })); },
  };
}

// ------------------------------------------------------------------ Demo

function makeDemo() {
  const KEY = "redline-demo-v1";
  const blobs = new Map(); // uploaded files live only for this tab
  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)); } catch { db = null; }
  if (!db) db = structuredClone(DEMO_SEED);
  const save = () => localStorage.setItem(KEY, JSON.stringify(db));
  const ME = { id: "demo-me", name: "You (preview)", isAdmin: true };
  let me = db.signedIn ? ME : null;
  const listeners = new Set();
  const now = () => new Date().toISOString();
  const name = (id) => db.people[id] || "Student";
  const nap = (ms = 120) => new Promise((r) => setTimeout(r, ms));
  const recount = (d) => {
    d.review_count = db.reviews.filter((r) => r.design_id === d.id && !r.hidden).length;
    d.comment_count = db.comments.filter((c) => c.design_id === d.id && !c.hidden).length;
  };
  const withName = (d) => ({ ...d, author_name: name(d.owner) });
  const status = () => {
    const reviews = db.reviews.filter((r) => r.reviewer === ME.id).length;
    const designs = db.designs.filter((d) => d.owner === ME.id).length;
    const left = db.designs.some((d) => d.owner !== ME.id && d.visibility === "public" && !d.hidden &&
      !db.reviews.some((r) => r.design_id === d.id && r.reviewer === ME.id));
    return { reviews, designs, thanks: db.reviews.filter((r) => r.reviewer === ME.id && r.thanked).length,
      can_post: reviews > designs || !left, is_admin: true };
  };
  db.people[ME.id] = ME.name;

  return {
    mode: "demo",
    ready: Promise.resolve(),
    user: () => me,
    onAuth: (f) => listeners.add(f),
    async signInGoogle() { return this.signInEmail(); },
    async signInEmail() { db.signedIn = true; save(); me = ME; listeners.forEach((f) => f(me)); return "instant"; },
    async signOut() { db.signedIn = false; save(); me = null; listeners.forEach((f) => f(me)); },
    async stats() {
      return { designs: db.designs.filter((d) => d.visibility === "public" && !d.hidden).length,
        reviews: db.reviews.length, people: Object.keys(db.people).length };
    },
    async status() { return me ? status() : null; },
    async queue(limit = 12) {
      await nap();
      return db.designs.filter((d) => d.visibility === "public" && !d.hidden && d.owner !== me?.id &&
        !db.reviews.some((r) => r.design_id === d.id && r.reviewer === me?.id))
        .sort((a, b) => a.review_count - b.review_count || a.created_at.localeCompare(b.created_at))
        .slice(0, limit).map(withName);
    },
    async list({ type = "", q = "", sort = "new", offset = 0, limit = 24 } = {}) {
      await nap();
      const s = q.trim().toLowerCase();
      return db.designs.filter((d) => d.visibility === "public" && !d.hidden && (!type || d.file_type === type) &&
        (!s || [d.title, d.course, d.material].some((x) => x.toLowerCase().includes(s))))
        .sort(sort === "needs" ? (a, b) => a.review_count - b.review_count || a.created_at.localeCompare(b.created_at)
          : (a, b) => b.created_at.localeCompare(a.created_at))
        .slice(offset, offset + limit).map(withName);
    },
    async mine() { return db.designs.filter((d) => d.owner === me?.id).map(withName); },
    async bundle(id) {
      await nap();
      const d = db.designs.find((x) => x.id === id);
      if (!d || (d.hidden && d.owner !== me?.id)) return null;
      return {
        design: withName(d),
        comments: db.comments.filter((c) => c.design_id === id).map((c) => ({ ...c, author_name: name(c.author) }))
          .sort((a, b) => a.created_at.localeCompare(b.created_at)),
        reviews: db.reviews.filter((r) => r.design_id === id).map((r) => ({ ...r, reviewer_name: name(r.reviewer) }))
          .sort((a, b) => b.created_at.localeCompare(a.created_at)),
      };
    },
    fileUrl(d) { return blobs.get(d.file_path) || new URL(d.file_path, document.baseURI).href; },
    async createDesign(fields, file) {
      if (!status().can_post) throw new Error("Review one design first.");
      await nap(500);
      const id = crypto.randomUUID();
      const path = `demo/${id}/${cleanName(file.name)}`;
      blobs.set(path, URL.createObjectURL(file));
      db.designs.push({ id, owner: ME.id, ...fields, file_path: path, file_name: file.name, file_type: fileTypeOf(file.name),
        file_size: file.size, review_count: 0, comment_count: 0, report_count: 0, hidden: false, created_at: now(), session_only: true });
      save();
      return id;
    },
    async updateDesign(id, fields) { Object.assign(db.designs.find((d) => d.id === id), fields); save(); },
    async deleteDesign(d) {
      db.designs = db.designs.filter((x) => x.id !== d.id);
      db.comments = db.comments.filter((c) => c.design_id !== d.id);
      db.reviews = db.reviews.filter((r) => r.design_id !== d.id);
      save();
    },
    async addComment(design_id, body, pin = null, parent_id = null) {
      db.comments.push({ id: crypto.randomUUID(), design_id, author: ME.id, parent_id, body, pin, hidden: false, created_at: now() });
      recount(db.designs.find((d) => d.id === design_id)); save();
    },
    async deleteComment(id) {
      const c = db.comments.find((x) => x.id === id);
      db.comments = db.comments.filter((x) => x.id !== id && x.parent_id !== id);
      recount(db.designs.find((d) => d.id === c.design_id)); save();
    },
    async addReview(design_id, r) {
      if (db.reviews.some((x) => x.design_id === design_id && x.reviewer === ME.id)) throw new Error("Already reviewed.");
      db.reviews.push({ id: crypto.randomUUID(), design_id, reviewer: ME.id, ...r, thanked: false, hidden: false, created_at: now() });
      recount(db.designs.find((d) => d.id === design_id)); save();
    },
    async deleteReview(id) {
      const r = db.reviews.find((x) => x.id === id);
      db.reviews = db.reviews.filter((x) => x.id !== id);
      recount(db.designs.find((d) => d.id === r.design_id)); save();
    },
    async thank(id) { db.reviews.find((r) => r.id === id).thanked = true; save(); },
    async report(kind, target, reason, note) {
      db.reports.push({ kind, target, reason, note, by: ME.name, created_at: now() }); save();
    },
    async updateName(n) { ME.name = n; db.people[ME.id] = n; save(); },
    async adminReports() {
      const groups = new Map();
      for (const r of db.reports) {
        const k = r.kind + r.target;
        if (!groups.has(k)) {
          const item = r.kind === "design" ? db.designs.find((d) => d.id === r.target)
            : (r.kind === "comment" ? db.comments : db.reviews).find((x) => x.id === r.target);
          groups.set(k, { kind: r.kind, target: r.target, count: 0, last: r.created_at, reasons: [],
            design_id: r.kind === "design" ? r.target : item?.design_id,
            preview: item ? (item.title || item.body || item.improve || "").slice(0, 280) : "(deleted)", hidden: item?.hidden });
        }
        const g = groups.get(k); g.count++; g.reasons.push({ reason: r.reason, note: r.note, by: r.by });
      }
      return [...groups.values()];
    },
    async adminAct(kind, target, action) {
      const list = kind === "design" ? db.designs : kind === "comment" ? db.comments : db.reviews;
      if (action === "delete") {
        if (kind === "design") await this.deleteDesign({ id: target });
        else { const i = list.findIndex((x) => x.id === target); if (i >= 0) list.splice(i, 1); }
      } else {
        const it = list.find((x) => x.id === target); if (it) it.hidden = action === "hide";
      }
      db.reports = db.reports.filter((r) => !(r.kind === kind && r.target === target));
      save();
    },
    resetDemo() { localStorage.removeItem(KEY); location.reload(); },
  };
}

export const live = !!(CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase);
export const api = live ? makeLive() : makeDemo();
