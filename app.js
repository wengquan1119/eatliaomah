import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { t, getLang, setLang } from "./i18n.js";

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const app = document.getElementById("app");
setLang(getLang());

/* ================= helpers ================= */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const $ = (sel, root = document) => root.querySelector(sel);
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const safeHttps = (u) => (/^https:\/\//i.test(String(u || "")) ? String(u) : null);
function fmtDate(s) {
  if (!s) return "";
  const d = new Date(s + "T00:00:00");
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(getLang() === "zh" ? "zh-CN" : "en-MY", sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" }).format(d);
}
function mapsLink(r) {
  if (!r) return "#";
  return safeHttps(r.map_url)
    || (r.lat != null ? `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}`
    : "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent([r.name, r.area].filter(Boolean).join(" ")));
}
function starsEl(v, size) {
  const el = h("span", { class: "stars", "aria-label": `${v} / 5` });
  for (let i = 1; i <= 5; i++) el.append(h("span", { class: "s" + (v >= i ? " on" : v >= i - 0.5 ? " half" : ""), "aria-hidden": "true" }, "★"));
  if (size) el.style.fontSize = size;
  return el;
}
const HIDDEN_CUISINES = ["cafe", "hawker"]; // moved to venue type; kept for old reviews
const labelOf = (group, v) => { const d = t(group); return d && typeof d === "object" && v in d ? d[v] : v; };
const fmtScore = (v) => (Math.round(v * 10) / 10).toFixed(1);
const AV_COLORS = ["#21704A", "#C2412B", "#2D6CB5", "#8A4FB5", "#C98A0B", "#1F8A8A", "#B5446E", "#5B6B2F"];
function avatar(uid) {
  const p = S.profiles.get(uid);
  const name = p ? p.display_name : "?";
  let hsh = 0; for (const c of String(uid)) hsh = (hsh * 31 + c.charCodeAt(0)) >>> 0;
  return h("span", { class: "av", style: `background:${AV_COLORS[hsh % AV_COLORS.length]}`, title: name, "aria-hidden": "true" }, [...name][0] || "?");
}
const userHref = (uid) => "#/u/" + uid;
const ulink = (uid, ...kids) => h("a", { class: "ulink", href: userHref(uid) }, ...kids);
const nameOf = (uid) => (S.profiles.get(uid) || {}).display_name || "?";
const isMine = (uid) => S.me && uid === S.me.id;
const canManage = (uid) => S.me && (uid === S.me.id || S.me.is_admin);

/* ================= state ================= */
const S = {
  session: null, me: null, loaded: false, err: null,
  profiles: new Map(), restaurants: new Map(), reviews: [], likes: new Map(), ccount: new Map(), stars: [],
  urls: new Map(), comments: new Map(), openComments: new Set(),
  q: "", who: "", sort: "recent",
};

async function loadAll() {
  S.err = null;
  const [p, r, v, l, c, s] = await Promise.all([
    sb.from("profiles").select("id,username,display_name,is_admin,created_at"),
    sb.from("restaurants").select("*"),
    sb.from("reviews").select("*").order("visited_on", { ascending: false }).limit(2000),
    sb.from("likes").select("review_id,user_id"),
    sb.from("comments").select("review_id"),
    sb.from("stars").select("*"),
  ]);
  const bad = [p, r, v, l, c, s].find((x) => x.error);
  if (bad) { S.err = t("loadFail"); S.loaded = true; console.error(bad.error); return; }
  S.profiles = new Map(p.data.map((x) => [x.id, x]));
  S.me = S.profiles.get(S.session.user.id) || null;
  S.restaurants = new Map(r.data.map((x) => [x.id, x]));
  S.reviews = v.data;
  S.likes = new Map(); l.data.forEach((x) => { if (!S.likes.has(x.review_id)) S.likes.set(x.review_id, new Set()); S.likes.get(x.review_id).add(x.user_id); });
  S.ccount = new Map(); c.data.forEach((x) => S.ccount.set(x.review_id, (S.ccount.get(x.review_id) || 0) + 1));
  S.stars = s.data;
  await signPhotos(S.reviews.flatMap((x) => x.photos || []));
  S.loaded = true;
}
async function signPhotos(paths) {
  const need = [...new Set(paths)].filter((p) => !S.urls.has(p));
  for (let i = 0; i < need.length; i += 100) {
    const { data } = await sb.storage.from("photos").createSignedUrls(need.slice(i, i + 100), 60 * 60 * 12);
    (data || []).forEach((d) => { if (d.signedUrl) S.urls.set(d.path, d.signedUrl); });
  }
}
async function refresh() { await loadAll(); renderMain(); }

/* ================= derived ================= */
function restLabel(r) { return r ? r.name : "?"; }
function searchHay(rv) {
  const r = S.restaurants.get(rv.restaurant_id) || {};
  const a = S.profiles.get(rv.author_id) || {};
  return norm([r.name, r.area, rv.dishes, rv.notes, a.display_name, a.username, rv.cuisine && labelOf("cuisines", rv.cuisine), rv.venue && labelOf("venues", rv.venue)].join(" "));
}
function filteredReviews() {
  const terms = norm(S.q).split(" ").filter(Boolean);
  return S.reviews.filter((rv) => (!S.who || rv.author_id === S.who) && terms.every((tm) => searchHay(rv).includes(tm)))
    .sort((a, b) => b.visited_on.localeCompare(a.visited_on) || b.created_at.localeCompare(a.created_at));
}
function groupPlaces(list) {
  const map = new Map();
  for (const rv of list) {
    let g = map.get(rv.restaurant_id);
    if (!g) { g = { r: S.restaurants.get(rv.restaurant_id), reviews: [], authors: new Map() }; if (!g.r) continue; map.set(rv.restaurant_id, g); }
    g.reviews.push(rv);
    const prev = g.authors.get(rv.author_id);
    if (!prev || rv.visited_on > prev) g.authors.set(rv.author_id, rv.visited_on);
  }
  return [...map.values()].map((g) => {
    g.avg = g.reviews.reduce((s, x) => s + Number(x.rating), 0) / g.reviews.length;
    g.last = g.reviews.reduce((m, x) => (x.visited_on > m ? x.visited_on : m), "");
    const withPhoto = g.reviews.find((x) => (x.photos || []).length);
    g.photo = withPhoto ? withPhoto.photos[0] : null;
    return g;
  });
}
function placeFacts(reviews) {
  const sorted = reviews.slice().sort((a, b) => b.visited_on.localeCompare(a.visited_on));
  const pick = (k) => (sorted.find((x) => x[k]) || {})[k];
  return { venue: pick("venue"), cuisine: pick("cuisine"), halal: pick("halal"), reservation: pick("reservation") };
}
const iStarred = (rid) => S.stars.some((s) => s.restaurant_id === rid && s.user_id === S.me.id);

/* ================= auth screen ================= */
function renderAuth(mode = "login") {
  const err = h("div", { class: "err", role: "alert" });
  const f = (id, label, type = "text", hint, extra = {}) => h("div", { class: "field" },
    h("label", { for: id }, label), h("input", Object.assign({ id, type, autocomplete: "off" }, extra)), hint ? h("span", { class: "hint" }, hint) : null);
  const isLogin = mode === "login";
  const form = h("form", { class: "authcard", novalidate: true },
    isLogin ? [
      f("aId", t("idLabel"), "text", null, { autocomplete: "username", autocapitalize: "off" }),
      f("aPw", t("password"), "password", null, { autocomplete: "current-password" }),
    ] : [
      f("aUser", t("username"), "text", t("usernameHint"), { autocomplete: "username", autocapitalize: "off", maxlength: 20 }),
      f("aName", t("displayName"), "text", t("displayNameHint"), { maxlength: 30 }),
      f("aEmail", t("email"), "email", null, { autocomplete: "email" }),
      f("aPw", t("password"), "password", t("passwordHint"), { autocomplete: "new-password" }),
      f("aCode", t("inviteCode"), "text", t("inviteHint"), { autocapitalize: "off" }),
    ],
    err,
    h("button", { class: "btn", type: "submit" }, isLogin ? t("login") : t("register")));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); err.textContent = "";
    const btn = $("button[type=submit]", form); btn.disabled = true;
    try {
      if (isLogin) {
        const id = $("#aId").value.trim(), pw = $("#aPw").value;
        if (!id || !pw) { err.textContent = t("errFill"); return; }
        let email = id;
        if (!id.includes("@")) {
          const { data } = await sb.rpc("email_for_username", { p_username: id });
          if (!data) { err.textContent = t("errLogin"); return; }
          email = data;
        }
        const { error } = await sb.auth.signInWithPassword({ email, password: pw });
        if (error) err.textContent = t("errLogin");
      } else {
        const username = $("#aUser").value.trim().toLowerCase(), display = $("#aName").value.trim(),
          email = $("#aEmail").value.trim(), pw = $("#aPw").value, code = $("#aCode").value.trim();
        if (!username || !email || !pw || !code) { err.textContent = t("errFill"); return; }
        if (pw.length < 6) { err.textContent = t("errPassword"); return; }
        const { data: chk, error: chkErr } = await sb.rpc("signup_precheck", { p_username: username, p_code: code });
        if (chkErr) { err.textContent = t("errGeneric"); return; }
        if (chk !== "ok") { err.textContent = t({ bad_code: "errBadCode", bad_username: "errBadUsername", username_taken: "errTaken" }[chk] || "errGeneric"); return; }
        const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: { username, display_name: display || username, invite_code: code } } });
        if (error) { err.textContent = /registered|exists/i.test(error.message) ? t("errEmailTaken") : /password/i.test(error.message) ? t("errPassword") : t("errGeneric"); return; }
        if (!data.session) { err.className = "ok"; err.textContent = t("errConfirm"); }
      }
    } finally { btn.disabled = false; }
  });
  app.replaceChildren(h("div", { class: "auth wrap" }, h("div", { class: "authbox" },
    h("div", { style: "display:flex;justify-content:flex-end" }, langBtn(() => renderAuth(mode))),
    logo(), h("div", { class: "tag" }, t("tagline")),
    form,
    h("div", { class: "switch" }, isLogin ? t("noAccount") : t("haveAccount"), " ",
      h("button", { type: "button", onclick: () => renderAuth(isLogin ? "register" : "login") }, isLogin ? t("register") : t("login"))))));
}
function logo() {
  return h("h1", { class: "logo" },
    h("span", { class: "bowl", "aria-hidden": "true" }, bowlSvg(16)),
    h("span", null, "eat", h("span", { class: "lah" }, "liao"), "mah"));
}
function bowlSvg(sz) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", sz); svg.setAttribute("height", sz); svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "2.2"); svg.setAttribute("stroke-linecap", "round");
  for (const d of ["M3 11h18a9 9 0 0 1-18 0Z", "M8 7l2-4M13 7l1-3"]) { const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); svg.append(p); }
  return svg;
}
function langBtn(after) {
  return h("button", { class: "langbtn", type: "button", onclick: () => { setLang(getLang() === "zh" ? "en" : "zh"); after(); } }, getLang() === "zh" ? "EN" : "中文");
}

/* ================= app shell ================= */
let shellBuilt = false;
function buildShell() {
  shellBuilt = true;
  const q = h("input", { id: "q", type: "text", placeholder: t("search"), autocomplete: "off", enterkeyhint: "search", value: S.q });
  let timer;
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { S.q = q.value; if (route().name === "r") location.hash = "#/"; else renderMain(); }, 150); });
  app.replaceChildren(
    h("header", { class: "top" }, h("div", { class: "wrap" },
      h("div", { class: "brand" }, h("a", { class: "logolink", href: "#/", "aria-label": t("tabFeed"), onclick: () => {
        S.q = ""; S.who = ""; q.value = "";
        if (route().name === "feed") { renderMain(); window.scrollTo({ top: 0, behavior: "smooth" }); }
      } }, logo()), langBtn(() => { shellBuilt = false; buildShell(); })),
      h("div", { class: "search" },
        searchIcon(), q,
        h("button", { class: "clr", type: "button", "aria-label": "clear", onclick: () => { q.value = ""; S.q = ""; renderMain(); q.focus(); } }, "✕")),
      h("nav", { class: "tabs", id: "tabs" }))),
    h("main", { class: "wrap", id: "main" }),
    h("button", { class: "fab", type: "button", onclick: () => openForm() }, "＋ " + t("write")));
  renderMain();
}
function searchIcon() {
  const ns = "http://www.w3.org/2000/svg"; const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "18"); svg.setAttribute("height", "18"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "2");
  const c = document.createElementNS(ns, "circle"); c.setAttribute("cx", "11"); c.setAttribute("cy", "11"); c.setAttribute("r", "7");
  const p = document.createElementNS(ns, "path"); p.setAttribute("d", "m20 20-4-4"); svg.append(c, p); return svg;
}
function route() {
  const hsh = location.hash.replace(/^#\/?/, "");
  const [name, id] = hsh.split("/");
  return { name: name || "feed", id };
}
function renderTabs() {
  const r = route().name;
  const list = filteredReviews();
  const mine = S.stars.filter((s) => S.me && s.user_id === S.me.id).length;
  const tab = (key, href, label, n) => h("a", { class: "tab", href, "aria-current": r === key ? "page" : null }, label, n != null ? h("span", { class: "n" }, n) : null);
  $("#tabs").replaceChildren(
    tab("feed", "#/", t("tabFeed"), S.loaded ? list.length : null),
    tab("places", "#/places", t("tabPlaces"), S.loaded ? groupPlaces(list).length : null),
    tab("want", "#/want", "☆ " + t("tabWant"), S.loaded ? mine : null),
    tab("me", "#/me", t("tabMe")));
}
function renderMain() {
  if (!shellBuilt) return buildShell();
  renderTabs();
  const main = $("#main");
  if (!S.loaded) { main.replaceChildren(h("div", { class: "empty" }, t("loading"))); return; }
  if (S.err) { main.replaceChildren(h("div", { class: "empty" }, h("div", null, S.err), h("button", { class: "btn", onclick: () => refresh() }, t("retry")))); return; }
  const r = route();
  const views = { feed: viewFeed, places: viewPlaces, want: viewWant, me: viewMe, r: () => viewRestaurant(r.id), u: () => viewUser(r.id) };
  main.replaceChildren(...[].concat((views[r.name] || viewFeed)()));
}
window.addEventListener("hashchange", () => { renderMain(); window.scrollTo({ top: 0 }); });

/* ================= views ================= */
function whoFilter() {
  const authors = [...new Set(S.reviews.map((x) => x.author_id))];
  if (authors.length < 2) return null;
  const sel = h("select", { "aria-label": t("allPeople"), onchange: (e) => { S.who = e.target.value; renderMain(); } },
    h("option", { value: "" }, t("allPeople")),
    authors.map((a) => h("option", { value: a }, nameOf(a) + (isMine(a) ? ` (${t("you")})` : ""))));
  sel.value = S.who;
  return sel;
}
function emptyState(icon, title, body, btn) {
  return h("div", { class: "empty" }, h("div", { class: "ic" }, icon), h("div", { class: "big" }, title), body ? h("div", null, body) : null, btn);
}
function viewFeed() {
  const list = filteredReviews();
  if (!S.reviews.length) return emptyState("🍜", t("emptyTitle"), t("emptyBody"), h("button", { class: "btn", onclick: () => openForm() }, t("writeFirst")));
  if (S.q && !list.length) return noResult();
  const out = [];
  const wf = whoFilter();
  if (S.q) {
    const groups = groupPlaces(list);
    out.push(h("div", { class: "notice warn" }, groups.length === 1
      ? [h("b", null, groups[0].r.name), " · ", t("eatenBy", [...groups[0].authors.keys()].slice(0, 3).map(nameOf).join(", "), groups[0].authors.size), " · ", fmtScore(groups[0].avg), " ★"]
      : t("foundSummary", list.length, groups.length)));
  }
  if (wf) out.push(h("div", { class: "toolbar" }, h("span"), wf));
  list.forEach((rv) => out.push(reviewCard(rv)));
  return out;
}
function noResult() {
  return emptyState("🔍", t("noResultTitle", S.q.trim()), t("noResultBody"), h("button", { class: "btn", onclick: () => openForm({ name: S.q.trim() }) }, t("iWent")));
}
function viewPlaces() {
  const list = filteredReviews();
  if (!S.reviews.length) return emptyState("🍽", t("emptyTitle"), t("emptyBody"), h("button", { class: "btn", onclick: () => openForm() }, t("writeFirst")));
  if (S.q && !list.length) return noResult();
  const groups = groupPlaces(list);
  const sorters = { recent: (a, b) => b.last.localeCompare(a.last), rating: (a, b) => b.avg - a.avg || b.reviews.length - a.reviews.length, count: (a, b) => b.authors.size - a.authors.size || b.avg - a.avg };
  groups.sort(sorters[S.sort] || sorters.recent);
  const sel = h("select", { "aria-label": t("placesSort"), onchange: (e) => { S.sort = e.target.value; renderMain(); } },
    h("option", { value: "recent" }, t("sortRecent")), h("option", { value: "rating" }, t("sortRating")), h("option", { value: "count" }, t("sortCount")));
  sel.value = S.sort;
  return [h("div", { class: "toolbar" }, whoFilter() || h("span"), sel), ...groups.map(placeRow)];
}
function placeRow(g) {
  const names = [...g.authors.keys()].slice(0, 3).map(nameOf).join(", ");
  return h("a", { class: "place", href: "#/r/" + g.r.id },
    h("div", { class: "thumb" }, g.photo && S.urls.get(g.photo) ? h("img", { src: S.urls.get(g.photo), alt: "", loading: "lazy" }) : "🍽"),
    h("div", { class: "info" },
      h("strong", null, g.r.name),
      h("span", { class: "sub" }, g.r.area || t("noArea")),
      h("span", { class: "sub" }, t("eatenBy", names, g.authors.size), " · ", t("lastAte"), " ", fmtDate(g.last))),
    h("div", { class: "score" }, h("span", { class: "num" }, fmtScore(g.avg)), starsEl(g.avg, "12px"), h("span", { class: "cnt" }, t("reviewsN", g.reviews.length))));
}
function viewWant() {
  const mine = S.stars.filter((s) => s.user_id === S.me.id).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const groups = new Map(groupPlaces(S.reviews).map((g) => [g.r.id, g]));
  const addBtn = h("button", { class: "btn sec", onclick: () => openWantForm() }, "＋ " + t("wantToGo"));
  if (!mine.length) return emptyState("☆", t("wantEmpty"), t("wantEmptyBody"), addBtn);
  return [h("div", { class: "toolbar" }, h("span"), addBtn), ...mine.map((s) => {
    const r = S.restaurants.get(s.restaurant_id); if (!r) return null;
    const saved = s.review_id && S.reviews.find((x) => x.id === s.review_id);
    if (saved) return reviewCard(saved);
    const g = groups.get(r.id);
    if (g) return placeRow(g);
    return h("a", { class: "place", href: "#/r/" + r.id },
      h("div", { class: "thumb" }, "☆"),
      h("div", { class: "info" }, h("strong", null, r.name), h("span", { class: "sub" }, r.area || t("noArea"))),
      h("div", { class: "score" }, h("span", { class: "cnt" }, t("reviewsN", 0))));
  })];
}
function viewRestaurant(id) {
  const r = S.restaurants.get(id);
  if (!r) return emptyState("🍽", "404", null, h("a", { class: "btn", href: "#/" }, t("tabFeed")));
  const reviews = S.reviews.filter((x) => x.restaurant_id === id).sort((a, b) => b.visited_on.localeCompare(a.visited_on));
  const g = groupPlaces(reviews)[0];
  const facts = placeFacts(reviews);
  const wanters = S.stars.filter((s) => s.restaurant_id === id).map((s) => s.user_id);
  const starred = iStarred(id);
  const chips = [];
  if (facts.venue) chips.push(h("span", { class: "chip" }, labelOf("venues", facts.venue)));
  if (facts.cuisine) chips.push(h("span", { class: "chip" }, labelOf("cuisines", facts.cuisine)));
  if (facts.halal) chips.push(h("span", { class: "chip" }, t("halal." + facts.halal)));
  if (facts.reservation) chips.push(h("span", { class: "chip" }, t("reservation." + facts.reservation)));
  if (r.lat != null) chips.push(h("span", { class: "chip go" }, "📍 " + t("hasLocation")));
  const locMsg = h("span", { class: "hint" });
  const head = h("section", { class: "rpage" },
    h("h2", null, r.name),
    r.area ? h("div", { class: "who" }, "📍 " + r.area) : null,
    g ? h("div", { class: "sumrow" }, h("span", { class: "num" }, fmtScore(g.avg)),
      h("div", null, starsEl(g.avg, "18px"), h("div", { class: "who" }, t("ratingN", reviews.length)))) : null,
    chips.length ? h("div", { class: "chips" }, chips) : null,
    h("div", { class: "btnrow" },
      h("button", { class: "btn" + (starred ? " on" : " sec"), onclick: () => toggleStar(id) }, starred ? "★ " + t("wanted") : "☆ " + t("wantToGo")),
      h("a", { class: "btn sec", href: mapsLink(r), target: "_blank", rel: "noopener noreferrer" }, t("openMaps") + " ↗"),
      h("button", { class: "btn", onclick: () => openForm({ restaurant: r }) }, t("meToo"))),
    h("div", { class: "btnrow" },
      h("button", { class: "ghost", onclick: async (e) => {
        e.target.disabled = true; locMsg.textContent = "…";
        try { const pos = await getPos(); const { error } = await sb.from("restaurants").update({ lat: pos.lat, lng: pos.lng }).eq("id", id); if (error) throw error; r.lat = pos.lat; r.lng = pos.lng; locMsg.textContent = t("locationSaved"); }
        catch (err) { locMsg.textContent = t("locationFail"); } finally { e.target.disabled = false; }
      } }, "📍 " + t("setLocation")),
      h("button", { class: "ghost", onclick: () => openRestEdit(r) }, "✎ " + t("editRest")), locMsg));
  const out = [h("a", { class: "back", href: "javascript:history.back()" }, "← " + t("tabPlaces")), head];
  if (g) {
    out.push(h("div", { class: "h2" }, t("whoAte")));
    out.push(h("section", { class: "panel people" }, [...g.authors.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([uid, last]) => {
      const theirs = reviews.filter((x) => x.author_id === uid);
      return h("a", { class: "person ulink", href: userHref(uid) }, avatar(uid), h("span", { class: "nm" }, nameOf(uid), isMine(uid) ? ` (${t("you")})` : ""),
        starsEl(theirs[0].rating, "12px"), h("span", { class: "dt" }, theirs.length > 1 ? `${theirs.length}× · ` : "", fmtDate(last)));
    })));
  }
  if (wanters.length) out.push(h("div", { class: "h2" }, t("whoWants")), h("div", { class: "avrow" }, wanters.map((u) => h("a", { class: "ulink", href: userHref(u), style: "display:inline-flex;align-items:center;gap:6px;font-size:13px" }, avatar(u), nameOf(u)))));
  reviews.forEach((rv) => out.push(reviewCard(rv, { hideName: true })));
  return out;
}
function viewUser(uid) {
  const p = S.profiles.get(uid);
  if (!p) return emptyState("🙂", "404", null, h("a", { class: "btn", href: "#/" }, t("tabFeed")));
  const theirs = S.reviews.filter((x) => x.author_id === uid).sort((a, b) => b.visited_on.localeCompare(a.visited_on) || b.created_at.localeCompare(a.created_at));
  const places = new Set(theirs.map((x) => x.restaurant_id)).size;
  const avg = theirs.length ? theirs.reduce((s, x) => s + Number(x.rating), 0) / theirs.length : 0;
  const likesGot = theirs.reduce((s, x) => s + ((S.likes.get(x.id) || new Set()).size), 0);
  const wants = S.stars.filter((s) => s.user_id === uid).map((s) => S.restaurants.get(s.restaurant_id)).filter(Boolean);
  const big = avatar(uid); big.classList.add("av-lg");
  const stat = (n, label) => h("div", { class: "stat" }, h("b", null, n), h("span", null, label));
  const out = [
    h("a", { class: "back", href: "javascript:history.back()" }, "← " + t("back")),
    h("section", { class: "rpage" },
      h("div", { class: "person" }, big, h("div", { style: "min-width:0" },
        h("h2", null, p.display_name, isMine(uid) ? ` (${t("you")})` : ""),
        h("div", { class: "who" }, "@" + p.username, p.is_admin ? " · " : "", p.is_admin ? h("span", { class: "badge" }, t("adminBadge")) : null))),
      h("div", { class: "stats" }, stat(theirs.length, t("statReviews")), stat(places, t("statPlaces")), stat(theirs.length ? fmtScore(avg) : "–", t("statAvg")), stat(likesGot, t("statLikes")))),
  ];
  if (wants.length) out.push(h("div", { class: "h2" }, "☆ " + t("tabWant")), h("div", { class: "chips" }, wants.map((r) => h("a", { class: "chip", href: "#/r/" + r.id, style: "text-decoration:none" }, r.name))));
  if (!theirs.length) out.push(emptyState("🍜", t("noPostsYet"), null, null));
  theirs.forEach((rv) => out.push(reviewCard(rv)));
  return out;
}
function viewMe() {
  const myReviews = S.reviews.filter((x) => x.author_id === S.me.id);
  const nameIn = h("input", { id: "meName", value: S.me.display_name, maxlength: 30 });
  const nameMsg = h("span", { class: "hint" });
  const out = [
    h("section", { class: "panel" },
      h("div", { class: "person" }, avatar(S.me.id), h("span", { class: "nm" }, h("b", null, S.me.display_name), " @" + S.me.username), S.me.is_admin ? h("span", { class: "badge" }, t("adminBadge")) : null),
      h("div", { class: "who" }, t("myStats", myReviews.length, new Set(myReviews.map((x) => x.restaurant_id)).size), " · ", h("a", { href: userHref(S.me.id) }, t("viewProfile"))),
      h("label", { for: "meName", class: "label" }, t("myName")),
      h("div", { class: "inline" }, nameIn, h("button", { class: "btn sec", onclick: async () => {
        const v = nameIn.value.trim(); if (!v) return;
        const { error } = await sb.from("profiles").update({ display_name: v }).eq("id", S.me.id);
        nameMsg.textContent = error ? t("errGeneric") : t("saved"); if (!error) { S.me.display_name = v; }
      } }, t("save")), nameMsg),
      h("div", { class: "inline" }, h("span", { class: "label" }, t("language")), langBtn(() => { shellBuilt = false; buildShell(); })),
      h("div", null, h("button", { class: "btn sec", onclick: () => sb.auth.signOut() }, t("logout")))),
  ];
  if (S.me.is_admin) out.push(adminPanel());
  return out;
}
function adminPanel() {
  const codeEl = h("span", { class: "code" }, "…");
  const codeIn = h("input", { id: "newCode", placeholder: t("adminInvite"), maxlength: 40 });
  const msg = h("span", { class: "hint" });
  sb.rpc("get_invite_code").then(({ data }) => { codeEl.textContent = data || "?"; });
  const members = [...S.profiles.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return h("section", { class: "panel" },
    h("h3", null, t("admin")),
    h("div", { class: "label" }, t("adminInvite")),
    h("div", { class: "inline" }, codeEl, h("button", { class: "ghost", onclick: async () => {
      const text = `eatliaomah: ${location.origin}\n${t("inviteCode")}: ${codeEl.textContent}`;
      try { await navigator.clipboard.writeText(text); msg.textContent = t("copied"); } catch (e) { msg.textContent = text; }
    } }, t("copy")), msg),
    h("span", { class: "hint" }, t("adminInviteHint")),
    h("div", { class: "inline" }, codeIn, h("button", { class: "btn sec", onclick: async () => {
      const v = codeIn.value.trim(); if (v.length < 4) return;
      const { error } = await sb.rpc("set_invite_code", { p_code: v });
      if (error) msg.textContent = t("errGeneric"); else { codeEl.textContent = v; codeIn.value = ""; msg.textContent = t("saved"); }
    } }, t("change"))),
    h("div", { class: "label" }, t("members") + ` (${members.length})`),
    h("div", { class: "people" }, members.map((p) => h("div", { class: "person" }, ulink(p.id, avatar(p.id)),
      h("span", { class: "nm" }, ulink(p.id, p.display_name), h("span", { class: "who" }, " @" + p.username)),
      p.is_admin ? h("span", { class: "badge" }, t("adminBadge")) : null,
      p.id !== S.me.id ? h("button", { class: "ghost", onclick: async () => {
        const { error } = await sb.rpc("set_admin", { p_user: p.id, p_admin: !p.is_admin });
        if (!error) refresh();
      } }, p.is_admin ? t("removeAdmin") : t("makeAdmin")) : null))));
}

/* ================= review card ================= */
function photoGrid(paths, caption) {
  if (!paths || !paths.length) return null;
  const show = paths.slice(0, 4);
  return h("div", { class: "photos n" + show.length }, show.map((p, i) => h("button", { type: "button", "aria-label": "photo", onclick: () => openLb(paths, i, caption) },
    h("img", { src: S.urls.get(p) || "", alt: "", loading: "lazy" }),
    i === 3 && paths.length > 4 ? h("span", { class: "plus" }, "+" + (paths.length - 4)) : null)));
}
function reviewCard(rv, opts = {}) {
  const r = S.restaurants.get(rv.restaurant_id) || {};
  const longNotes = rv.notes && rv.notes.length > 220;
  const notes = rv.notes ? h("p", { class: "notes" + (longNotes ? " clamp" : "") }, rv.notes) : null;
  const chips = [];
  if (rv.revisit) chips.push(h("span", { class: "chip" + (rv.revisit === "yes" ? " go" : "") }, t("revisit." + rv.revisit)));
  if (rv.price_per_person) chips.push(h("span", { class: "chip" }, t("perPax", Number(rv.price_per_person))));
  if (rv.reservation) chips.push(h("span", { class: "chip" }, t("reservation." + rv.reservation)));
  if (rv.venue) chips.push(h("span", { class: "chip" }, labelOf("venues", rv.venue)));
  if (rv.cuisine) chips.push(h("span", { class: "chip" }, labelOf("cuisines", rv.cuisine)));
  if (rv.halal) chips.push(h("span", { class: "chip" }, t("halal." + rv.halal)));
  const likers = S.likes.get(rv.id) || new Set();
  const liked = likers.has(S.me.id);
  const ccount = S.ccount.get(rv.id) || 0;
  const cbox = h("div", { class: "comments" });
  const card = h("article", { class: "card" },
    photoGrid(rv.photos, r.name),
    h("div", { class: "body" },
      h("div", { class: "rhead" },
        h("div", { class: "l" },
          opts.hideName ? null : h("h3", { class: "rname" }, h("a", { href: "#/r/" + r.id }, r.name)),
          h("div", { class: "meta" },
            h("span", null, "🗓 " + fmtDate(rv.visited_on)),
            !opts.hideName && r.area ? h("span", null, "📍 " + r.area) : null,
            h("a", { href: mapsLink(r), target: "_blank", rel: "noopener noreferrer" }, t("map") + " ↗"))),
        h("div", { class: "score" }, h("span", { class: "num" }, String(Number(rv.rating))), starsEl(Number(rv.rating)))),
      rv.dishes ? h("div", { class: "dishes" }, h("span", { class: "label" }, t("ate")), rv.dishes) : null,
      notes,
      longNotes ? h("button", { class: "more", type: "button", onclick: (e) => { notes.classList.remove("clamp"); e.target.remove(); } }, "…") : null,
      chips.length ? h("div", { class: "chips" }, chips) : null,
      h("div", { class: "who", style: "display:flex;align-items:center;gap:8px" }, ulink(rv.author_id, avatar(rv.author_id), h("span", null, h("b", null, nameOf(rv.author_id)), isMine(rv.author_id) ? ` (${t("you")})` : ""))),
      h("div", { class: "actions" },
        h("button", { class: "ghost" + (liked ? " liked" : ""), type: "button", title: [...likers].map(nameOf).join(", "), onclick: () => toggleLike(rv.id) }, liked ? "♥" : "♡", " ", t("like"), " ", t("likes", likers.size)),
        h("button", { class: "ghost", type: "button", onclick: () => { if (S.openComments.has(rv.id)) S.openComments.delete(rv.id); else S.openComments.add(rv.id); drawComments(rv, cbox); } }, "💬 ", t("comments"), ccount ? " " + ccount : ""),
        !isMine(rv.author_id) ? (() => { const on = iStarred(rv.restaurant_id);
          return h("button", { class: "ghost" + (on ? " wanted" : ""), type: "button", "aria-pressed": String(on), onclick: () => toggleStar(rv.restaurant_id, rv.id) }, on ? "★" : "☆", " ", t("wantToGo")); })() : null,
        h("span", { class: "sp" }),
        canManage(rv.author_id) ? [
          h("button", { class: "ghost", type: "button", onclick: () => openForm({ review: rv }) }, t("edit")),
          h("button", { class: "ghost danger", type: "button", onclick: () => askDelete(rv) }, t("del"))] : null),
      cbox));
  if (S.openComments.has(rv.id)) drawComments(rv, cbox);
  return card;
}
async function toggleLike(rid) {
  const set = S.likes.get(rid) || new Set(); S.likes.set(rid, set);
  const had = set.has(S.me.id);
  if (had) set.delete(S.me.id); else set.add(S.me.id);
  renderMain();
  const { error } = had ? await sb.from("likes").delete().match({ review_id: rid, user_id: S.me.id }) : await sb.from("likes").insert({ review_id: rid });
  if (error) { if (had) set.add(S.me.id); else set.delete(S.me.id); renderMain(); }
}
// "想去": saves a restaurant to my list; from a post, it also remembers which post (review_id)
async function toggleStar(rid, reviewId) {
  const had = iStarred(rid);
  if (had) S.stars = S.stars.filter((s) => !(s.restaurant_id === rid && s.user_id === S.me.id));
  else S.stars.push({ user_id: S.me.id, restaurant_id: rid, review_id: reviewId || null, created_at: new Date().toISOString() });
  renderMain();
  let res;
  if (had) res = await sb.from("stars").delete().match({ restaurant_id: rid, user_id: S.me.id });
  else {
    res = await sb.from("stars").insert(reviewId ? { restaurant_id: rid, review_id: reviewId } : { restaurant_id: rid });
    if (res.error && reviewId) res = await sb.from("stars").insert({ restaurant_id: rid }); // database not updated yet
  }
  if (res.error) refresh();
}
async function drawComments(rv, box) {
  if (!S.openComments.has(rv.id)) { box.replaceChildren(); return; }
  if (!S.comments.has(rv.id)) {
    box.replaceChildren(h("div", { class: "hint" }, t("loading")));
    const { data } = await sb.from("comments").select("*").eq("review_id", rv.id).order("created_at");
    S.comments.set(rv.id, data || []);
  }
  const list = S.comments.get(rv.id);
  const input = h("input", { placeholder: t("commentPh"), maxlength: 1000, "aria-label": t("commentPh") });
  const form = h("form", { class: "cform" }, input, h("button", { type: "submit" }, t("send")));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); const body = input.value.trim(); if (!body) return;
    input.disabled = true;
    const { data, error } = await sb.from("comments").insert({ review_id: rv.id, body }).select().single();
    input.disabled = false;
    if (!error) { list.push(data); S.ccount.set(rv.id, (S.ccount.get(rv.id) || 0) + 1); renderMain(); }
  });
  box.replaceChildren(
    ...(list.length ? list.map((c) => h("div", { class: "cmt" },
      ulink(c.author_id, avatar(c.author_id)),
      h("span", { class: "t" }, ulink(c.author_id, h("b", null, nameOf(c.author_id))), c.body),
      canManage(c.author_id) ? h("button", { class: "x2", type: "button", "aria-label": t("del"), onclick: async () => {
        const { error } = await sb.from("comments").delete().eq("id", c.id);
        if (!error) { S.comments.set(rv.id, list.filter((x) => x.id !== c.id)); S.ccount.set(rv.id, Math.max(0, (S.ccount.get(rv.id) || 1) - 1)); renderMain(); }
      } }, "✕") : null)) : [h("div", { class: "hint" }, t("noComments"))]),
    form);
}

/* ================= dialogs ================= */
function dialog(title, body, foot, cls) {
  const d = h("dialog", { class: cls || "" });
  const close = () => d.close();
  d.append(h("div", { class: "dlg" },
    h("div", { class: "dlg-h" }, h("h2", null, title), h("button", { type: "button", class: "x", "aria-label": t("close"), onclick: close }, "×")),
    h("div", { class: "dlg-b" }, body), foot ? h("div", { class: "dlg-f" }, foot) : null));
  d.addEventListener("close", () => d.remove());
  document.body.append(d); d.showModal();
  return d;
}
function getPos() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error("no geo"));
    navigator.geolocation.getCurrentPosition((p) => res({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) }), rej, { enableHighAccuracy: true, timeout: 15000 });
  });
}
function askDelete(rv) {
  const err = h("div", { class: "err" });
  const btn = h("button", { class: "btn danger", type: "button" }, t("del"));
  const d = dialog(t("confirmDel"), [h("p", { style: "margin:0" }, t("confirmDelBody")), err], [h("button", { class: "btn sec", type: "button", onclick: () => d.close() }, t("cancel")), btn]);
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const { error } = await sb.from("reviews").delete().eq("id", rv.id);
    if (error) { err.textContent = t("errGeneric"); btn.disabled = false; return; }
    if (rv.photos && rv.photos.length) await sb.storage.from("photos").remove(rv.photos);
    d.close(); refresh();
  });
}
function openRestEdit(r) {
  const name = h("input", { id: "reName", value: r.name, maxlength: 100 });
  const area = h("input", { id: "reArea", value: r.area || "", maxlength: 150 });
  const map = h("input", { id: "reMap", value: r.map_url || "", type: "url", maxlength: 500, placeholder: t("fMapPh") });
  const err = h("div", { class: "err" });
  const btn = h("button", { class: "btn", type: "button" }, t("save"));
  const d = dialog(t("restInfo"), [
    h("div", { class: "field" }, h("label", { for: "reName" }, t("fRestaurant")), name),
    h("div", { class: "field" }, h("label", { for: "reArea" }, t("fArea")), area),
    h("div", { class: "field" }, h("label", { for: "reMap" }, t("fMap")), map), err],
    [h("button", { class: "btn sec", type: "button", onclick: () => d.close() }, t("cancel")), btn]);
  btn.addEventListener("click", async () => {
    const m = map.value.trim();
    if (!name.value.trim()) { err.textContent = t("errName"); return; }
    if (m && !safeHttps(m)) { err.textContent = t("errMapUrl"); return; }
    btn.disabled = true;
    const { error } = await sb.from("restaurants").update({ name: name.value.trim(), area: area.value.trim() || null, map_url: m || null }).eq("id", r.id);
    btn.disabled = false;
    if (error) { err.textContent = t("errGeneric"); return; }
    d.close(); refresh();
  });
}
function openWantForm() {
  const picker = restaurantPicker(null);
  const err = h("div", { class: "err" });
  const btn = h("button", { class: "btn", type: "button" }, t("save"));
  const d = dialog("☆ " + t("wantToGo"), [picker.el, err], [h("button", { class: "btn sec", type: "button", onclick: () => d.close() }, t("cancel")), btn]);
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const rid = await picker.resolve();
      if (!iStarred(rid)) await sb.from("stars").insert({ restaurant_id: rid });
      d.close(); refresh();
    } catch (e) { err.textContent = e.message || t("errGeneric"); btn.disabled = false; }
  });
}

/* restaurant picker: search existing places or create a new one */
function restaurantPicker(initial, prefillName) {
  let picked = initial || null;
  let loc = null;
  const wrap = h("div", { style: "display:flex;flex-direction:column;gap:12px" });
  const nameIn = h("input", { id: "fName", maxlength: 100, placeholder: t("fRestaurantPh"), autocomplete: "off", value: prefillName || "" });
  const sugg = h("div", { class: "sugg", hidden: true });
  const areaIn = h("input", { id: "fArea", maxlength: 150, placeholder: t("fAreaPh") });
  const mapIn = h("input", { id: "fMap", type: "url", inputmode: "url", maxlength: 500, placeholder: t("fMapPh") });
  const locMsg = h("span", { class: "hint" });
  const locBtn = h("button", { class: "ghost", type: "button", onclick: async () => {
    locMsg.textContent = "…";
    try { loc = await getPos(); locMsg.textContent = t("fLocOk"); } catch (e) { locMsg.textContent = t("locationFail"); }
  } }, "📍 " + t("fUseLoc"));
  const newBox = h("div", { class: "newrest" },
    h("div", { class: "hint" }, t("fNewRest")),
    h("div", { class: "field" }, h("label", { for: "fArea" }, t("fArea")), areaIn),
    h("div", { class: "field" }, h("label", { for: "fMap" }, t("fMap")), mapIn),
    h("div", { class: "inline" }, locBtn, locMsg));
  function showSugg() {
    const q = norm(nameIn.value);
    const all = [...S.restaurants.values()];
    const hits = (q ? all.filter((r) => norm(r.name + " " + (r.area || "")).includes(q)) : []).slice(0, 8);
    sugg.replaceChildren(...hits.map((r) => h("button", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => { picked = r; draw(); } }, r.name, r.area ? h("small", null, r.area) : null)));
    sugg.hidden = !hits.length;
    newBox.hidden = !q;
  }
  nameIn.addEventListener("input", showSugg);
  nameIn.addEventListener("focus", showSugg);
  nameIn.addEventListener("blur", () => setTimeout(() => { sugg.hidden = true; }, 150));
  function draw() {
    if (picked) {
      wrap.replaceChildren(h("div", { class: "field" }, h("span", { class: "lab" }, t("fRestaurant")),
        h("div", { class: "picked" }, h("span", null, h("b", null, picked.name), picked.area ? " · " + picked.area : ""),
          h("button", { class: "ghost", type: "button", onclick: () => { nameIn.value = picked.name; picked = null; draw(); nameIn.focus(); } }, t("change")))));
    } else {
      wrap.replaceChildren(h("div", { class: "field" }, h("label", { for: "fName" }, t("fRestaurant") + " *"), nameIn, sugg, h("span", { class: "hint" }, t("fPickHint"))), newBox);
      newBox.hidden = !nameIn.value.trim();
    }
  }
  draw();
  return {
    el: wrap,
    async resolve() {
      if (picked) return picked.id;
      const name = nameIn.value.trim();
      if (!name) throw new Error(t("errName"));
      const area = areaIn.value.trim() || null;
      const exact = [...S.restaurants.values()].find((r) => norm(r.name) === norm(name) && norm(r.area) === norm(area));
      if (exact) return exact.id;
      const m = mapIn.value.trim();
      if (m && !safeHttps(m)) throw new Error(t("errMapUrl"));
      const { data, error } = await sb.from("restaurants").insert({ name, area, map_url: m || null, lat: loc && loc.lat, lng: loc && loc.lng }).select().single();
      if (error) {
        if (error.code === "23505") { await loadAll(); const again = [...S.restaurants.values()].find((r) => norm(r.name) === norm(name) && norm(r.area) === norm(area)); if (again) return again.id; }
        throw new Error(t("errGeneric"));
      }
      S.restaurants.set(data.id, data);
      return data.id;
    },
  };
}

/* ================= review form ================= */
async function compress(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const max = 1600, sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.82));
    return blob || file;
  } catch (e) { return file; }
}
function seg(options, value, onChange) {
  const el = h("div", { class: "seg" });
  const draw = () => el.replaceChildren(...options.map(([v, label]) => h("button", { type: "button", "aria-pressed": String(value === v), onclick: () => { value = value === v ? null : v; onChange(value); draw(); } }, label)));
  draw(); return el;
}
function openForm(opts = {}) {
  const rv = opts.review || null;
  const st = { rating: rv ? Number(rv.rating) : 0, revisit: rv ? rv.revisit : null, reservation: rv ? rv.reservation : null, halal: rv ? rv.halal : null,
    photos: (rv ? rv.photos : []).map((p) => ({ path: p, url: S.urls.get(p) })) };
  const picker = restaurantPicker(rv ? S.restaurants.get(rv.restaurant_id) : opts.restaurant || null, opts.name);
  const date = h("input", { id: "fDate", type: "date", value: rv ? rv.visited_on : today(), max: today() });
  const dishes = h("input", { id: "fDishes", maxlength: 300, placeholder: t("fDishesPh"), value: rv ? rv.dishes || "" : "" });
  const notes = h("textarea", { id: "fNotes", maxlength: 5000, placeholder: t("fNotesPh") }); notes.value = rv ? rv.notes || "" : "";
  const price = h("input", { id: "fPrice", type: "number", inputmode: "decimal", min: 0, step: "0.5", placeholder: "25", value: rv && rv.price_per_person ? Number(rv.price_per_person) : "" });
  // select + optional "other" text box; a value that isn't a preset key is stored as the typed text
  function pickWithOther(id, group, current, hidden = []) {
    const keys = Object.keys(t(group)).filter((k) => !hidden.includes(k) || k === current);
    const sel = h("select", { id }, h("option", { value: "" }, t("none")), keys.map((k) => h("option", { value: k }, t(group + "." + k))));
    const other = h("input", { id: id + "Other", maxlength: 30, placeholder: t("otherPh"), "aria-label": t("otherPh") });
    if (current && keys.includes(current)) sel.value = current;
    else if (current) { sel.value = "other"; other.value = current; }
    const sync = () => { other.hidden = sel.value !== "other"; };
    sel.addEventListener("change", () => { sync(); if (!other.hidden) other.focus(); }); sync();
    return { el: h("div", { style: "display:flex;flex-direction:column;gap:8px" }, sel, other),
      value: () => (sel.value === "other" && other.value.trim() ? other.value.trim() : sel.value || null) };
  }
  const cuisine = pickWithOther("fCuisine", "cuisines", rv && rv.cuisine, HIDDEN_CUISINES);
  const venue = pickWithOther("fVenue", "venues", rv && rv.venue);

  // half-star picker
  const starBox = h("div", { class: "starpick", role: "slider", tabindex: 0, "aria-valuemin": 0.5, "aria-valuemax": 5, "aria-label": t("fRating") });
  const drawStars = () => {
    starBox.setAttribute("aria-valuenow", st.rating || 0);
    starBox.replaceChildren(...[1, 2, 3, 4, 5].map((i) => h("span", { class: "s" + (st.rating >= i ? " on" : st.rating >= i - 0.5 ? " half" : ""), onclick: (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      st.rating = e.clientX - rect.left < rect.width / 2 ? i - 0.5 : i; drawStars();
    } }, "★")), h("span", { class: "say" }, st.rating ? `${st.rating} · ${t("rateSay")[Math.ceil(st.rating)]}` : t("fRatingHint")));
  };
  starBox.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowUp") { st.rating = Math.min(5, (st.rating || 0) + 0.5); drawStars(); e.preventDefault(); }
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") { st.rating = Math.max(0.5, (st.rating || 1) - 0.5); drawStars(); e.preventDefault(); }
  });
  drawStars();

  // photos
  const pgrid = h("div", { class: "pgrid" });
  const fileIn = h("input", { id: "fPhotos", type: "file", accept: "image/*", multiple: true, hidden: true });
  const err = h("div", { class: "err", role: "alert" });
  const drawPhotos = () => {
    pgrid.replaceChildren(...st.photos.map((p, i) => h("div", { class: "p" },
      h("img", { src: p.preview || p.url || "", alt: "" }),
      p.busy ? h("span", { class: "busy" }, t("uploading")) : null,
      p.error ? h("span", { class: "busy" }, "✕") : null,
      h("button", { type: "button", class: "rm", "aria-label": t("del"), onclick: () => { st.photos.splice(i, 1); drawPhotos(); } }, "×"))),
      st.photos.length < 8 ? h("label", { class: "add", for: "fPhotos" }, t("addPhoto")) : null);
  };
  fileIn.addEventListener("change", () => {
    const files = [...fileIn.files].slice(0, 8 - st.photos.length); fileIn.value = "";
    for (const f of files) {
      const item = { busy: true, preview: URL.createObjectURL(f) };
      st.photos.push(item); drawPhotos();
      (async () => {
        try {
          const blob = await compress(f);
          const type = blob.type || f.type || "image/jpeg";
          const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
          const path = `${S.me.id}/${newId()}.${ext}`;
          const { error } = await sb.storage.from("photos").upload(path, blob, { contentType: type, cacheControl: "31536000" });
          if (error) throw error;
          item.path = path;
        } catch (e) { item.error = true; err.textContent = t("photoFail"); }
        item.busy = false; drawPhotos();
      })();
    }
  });
  drawPhotos();

  const field = (id, label, input, hint) => h("div", { class: "field" }, id ? h("label", { for: id }, label) : h("span", { class: "lab" }, label), input, hint ? h("span", { class: "hint" }, hint) : null);
  let saved = false;
  const save = h("button", { class: "btn", type: "submit" }, rv ? t("save") : t("publish"));
  const form = h("form", { class: "dlg", novalidate: true });
  const d = h("dialog");
  form.append(
    h("div", { class: "dlg-h" }, h("h2", null, rv ? t("formEdit") : t("formNew")), h("button", { type: "button", class: "x", "aria-label": t("close"), onclick: () => d.close() }, "×")),
    h("div", { class: "dlg-b" },
      picker.el,
      h("div", { class: "row2" }, field("fDate", t("fDate") + " *", date), field("fVenue", t("fVenue"), venue.el)),
      h("div", { class: "row2" }, field("fCuisine", t("fCuisine"), cuisine.el), h("div")),
      field(null, t("fRating") + " *", starBox),
      field("fDishes", t("fDishes"), dishes),
      field("fNotes", t("fNotes"), notes),
      h("div", { class: "row2" }, field("fPrice", t("fPrice"), price),
        field(null, t("fRevisit"), seg([["yes", t("revisit.yes")], ["maybe", t("revisit.maybe")], ["no", t("revisit.no")]], st.revisit, (v) => { st.revisit = v; }))),
      field(null, t("fReservation"), seg(Object.keys(t("reservation")).map((k) => [k, t("reservation." + k)]), st.reservation, (v) => { st.reservation = v; })),
      field(null, t("fHalal"), seg(Object.keys(t("halal")).map((k) => [k, t("halal." + k)]), st.halal, (v) => { st.halal = v; })),
      field(null, t("fPhotos"), [pgrid, fileIn]),
      err),
    h("div", { class: "dlg-f" }, h("button", { class: "btn sec", type: "button", onclick: () => d.close() }, t("cancel")), save));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); err.textContent = "";
    if (!date.value) { err.textContent = t("errDate"); return; }
    if (!st.rating) { err.textContent = t("errRating"); return; }
    if (st.photos.some((p) => p.busy)) { err.textContent = t("photoWait"); return; }
    save.disabled = true;
    try {
      const restaurant_id = await picker.resolve();
      const row = {
        restaurant_id, visited_on: date.value, rating: st.rating,
        dishes: dishes.value.trim() || null, notes: notes.value.trim() || null,
        price_per_person: price.value ? Math.max(0, Number(price.value)) : null,
        revisit: st.revisit, reservation: st.reservation, halal: st.halal, cuisine: cuisine.value(), venue: venue.value(),
        photos: st.photos.filter((p) => p.path && !p.error).map((p) => p.path),
      };
      const { error } = rv ? await sb.from("reviews").update(row).eq("id", rv.id) : await sb.from("reviews").insert(row);
      if (error) throw error;
      saved = true;
      if (rv) {
        const removed = (rv.photos || []).filter((p) => !row.photos.includes(p));
        if (removed.length) await sb.storage.from("photos").remove(removed);
      }
      d.close();
      if (!rv) { S.q = ""; const q = $("#q"); if (q) q.value = ""; if (route().name !== "r") location.hash = "#/"; }
      refresh();
    } catch (ex) { err.textContent = ex && ex.message && !ex.code ? ex.message : t("errGeneric"); console.error(ex); }
    finally { save.disabled = false; }
  });
  d.append(form);
  d.addEventListener("close", () => {
    d.remove();
    if (saved) return;
    // remove photos uploaded in this form that were never saved
    const keep = new Set(rv ? rv.photos : []);
    const orphan = st.photos.filter((p) => p.path && !keep.has(p.path)).map((p) => p.path);
    if (orphan.length) sb.storage.from("photos").remove(orphan);
  });
  document.body.append(d); d.showModal();
}

/* ================= lightbox ================= */
function openLb(paths, start, caption) {
  let i = start;
  const img = h("img", { alt: "" });
  const cap = h("div", { class: "cap" });
  const draw = () => { img.src = S.urls.get(paths[i]) || ""; cap.textContent = `${caption || ""} · ${i + 1}/${paths.length}`; };
  const d = h("dialog", { class: "lb" });
  const stage = h("div", { class: "stage" }, img,
    paths.length > 1 ? h("button", { class: "nav prev", type: "button", "aria-label": "prev", onclick: () => { i = (i - 1 + paths.length) % paths.length; draw(); } }, "‹") : null,
    paths.length > 1 ? h("button", { class: "nav next", type: "button", "aria-label": "next", onclick: () => { i = (i + 1) % paths.length; draw(); } }, "›") : null,
    h("button", { class: "x", type: "button", "aria-label": t("close"), onclick: () => d.close() }, "×"), cap);
  stage.addEventListener("click", (e) => { if (e.target === stage) d.close(); });
  d.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") $(".prev", d)?.click(); if (e.key === "ArrowRight") $(".next", d)?.click(); });
  d.addEventListener("close", () => d.remove());
  d.append(stage); document.body.append(d); draw(); d.showModal();
}

/* ================= boot ================= */
async function onSession(session) {
  const changedUser = (S.session && S.session.user.id) !== (session && session.user.id);
  S.session = session;
  if (!session) { S.me = null; S.loaded = false; shellBuilt = false; renderAuth(); return; }
  if (changedUser || !S.loaded) {
    S.loaded = false; shellBuilt = false; buildShell();
    await loadAll();
    renderMain();
  }
}
if (SUPABASE_URL.includes("YOUR-PROJECT")) {
  app.replaceChildren(h("div", { class: "empty" }, h("div", { class: "big" }, "Setup needed"), h("div", null, "Fill in config.js with your Supabase URL and key.")));
} else {
  sb.auth.getSession().then(({ data }) => onSession(data.session));
  sb.auth.onAuthStateChange((_evt, session) => { setTimeout(() => onSession(session), 0); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.session && S.loaded) refresh(); });
}
