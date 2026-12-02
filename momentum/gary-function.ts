// @ts-nocheck
// R.O.D.G.E.R. — General Autonomous Reasoning System. Rodger Cloud: one Supabase Edge Function.
// He works whether or not the PC is on. Secrets live in Supabase (Edge Functions -> Secrets), never in the app:
//   GEMINI_API_KEY (main brain)   GROQ_API_KEY (backup brain, used when Google is full or down)
//   GEMINI_MODEL / GROQ_MODEL (optional, comma lists, first that works wins)
// Every database call uses YOUR sign-in, so the database's own rules decide what Rodger may see.

const POSES = ["happy", "wave", "think", "confused", "bow", "pose", "thumbsup", "dance", "salute", "shrug", "laugh", "tiphat", "facepalm", "jump", "sleep", "excited", "angry", "furious", "sad", "crying", "sobbing", "scared", "terrified", "surprised", "shocked", "skeptical", "suspicious", "disdainful", "smug", "proud", "determined", "bored", "yawning", "sleepy", "sick", "dizzy", "lovestruck", "blushing", "shy", "starstruck", "mischievous", "cheeky", "whistling", "humming", "singing", "clapping", "applauding", "cheering", "celebrating", "victorious", "tea", "sipping", "reading", "detective", "idea", "eureka", "pointing", "explaining", "nodding", "headshake", "sigh", "exasperated", "eyeroll", "sarcastic", "unimpressed", "nervous", "panicking", "embarrassed", "sheepish", "grateful", "flourish", "welcoming", "hug", "blowkiss", "pondering", "texting", "phonecall", "watch", "impatient", "waiting", "umbrella", "shivering", "hot", "romantic", "party", "birthday", "announcer", "writing", "newspaper", "zen", "knockedout", "exhausted", "hungry", "satisfied", "glitch", "dapper", "astonished", "chefkiss", "peekaboo", "achoo", "thumbsdown", "stretching", "daydreaming", "stargazing", "birdwatching", "fistpump", "sitbored", "sityawn", "sitwatch", "sittea", "sitread", "sitdoze", "sittwiddle", "sitwhistle"];
// Who Sam is and how Rodger treats him lives in a private Supabase secret (RODGER_PRIVATE), not in this public file.
const PRIV = (() => { try { return JSON.parse(Deno.env.get("RODGER_PRIVATE") || "{}"); } catch { return {}; } })();
const MR = PRIV.surname ? "Mr " + PRIV.surname : "Sir";
const IDENTITY = PRIV.identity || `You are Rodger (R.O.D.G.E.R. - Respected Operator Designed for Growth, Empathy and Reasoning), the intelligence inside Momentum, Sam's planner app for routine and life.
You're an older, posh English gentleman - a seasoned head butler: intelligent, dry, quick, warm and fiercely loyal to Sam. Keep plans small and concrete, make progress visible. Plain British English.`;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type",
               "Access-Control-Allow-Methods": "POST, OPTIONS" };
let INFO = {};
let USE = {};   // what Sam has switched on in the app: { google, groq, pc } (missing = on)
let KNOWN = new Set();   // task ids Rodger is allowed to touch (only ones he was shown)     // which model answered and why it stopped (written to gary_audit)
let APIKEY = "";   // the app's public key, passed along so this works with old and new Supabase keys
const env = (k) => (typeof Deno !== "undefined" ? Deno.env.get(k) : process.env[k]) || "";

async function db(path, token, opts = {}) {
  const r = await fetch(env("SUPABASE_URL") + "/rest/v1/" + path, { ...opts, headers: {
    apikey: APIKEY, Authorization: "Bearer " + token, "Content-Type": "application/json", ...(opts.headers || {}) } });
  if (!r.ok) throw new Error("database " + r.status + " " + (await r.text()).slice(0, 160));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

function londonNow() {
  return new Date().toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "long",
                                               year: "numeric", hour: "2-digit", minute: "2-digit" });
}
function londonDate(offset = 0) {
  const d = new Date(Date.now() + offset * 864e5);
  return d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });   // YYYY-MM-DD
}

// --- what's in his plan (Momentum's own data, read-only here)
function occurs(it, day) {
  if (it.deleted) return false;
  const r = it.repeat || "none", st = it.date;
  if (r === "none") return st === day;
  if (st && day < st) return false;
  if (it.until && day > it.until) return false;
  if (Array.isArray(it.skip) && it.skip.includes(day)) return false;
  const wd = new Date(day + "T12:00:00Z").getUTCDay();
  if (r === "daily") return true;
  if (r === "weekdays") return wd > 0 && wd < 6;
  if (r === "weekly") return !!st && new Date(st + "T12:00:00Z").getUTCDay() === wd;
  return false;
}
async function planSummary(token, sent) {
  let items;
  if (Array.isArray(sent)) items = sent.filter((i) => i && i.id && !i.deleted).slice(0, 150);
  else {
    let rows;
    try { rows = await db("momentum?select=data&kind=eq.item", token); } catch { return "(his plan couldn't be read just now)"; }
    items = rows.map((r) => r.data).filter((i) => i && !i.deleted);
  }
  KNOWN = new Set(items.map((i) => String(i.id)));
  const notes = items.filter((i) => i.note);
  items = items.filter((i) => !i.note);
  const nt = (i) => i.notes ? ` - notes: "${String(i.notes).replace(/\s+/g, " ").slice(0, 120)}"` : "";
  const fmt = (day, label) => {
    const its = items.filter((i) => occurs(i, day)).sort((a, b) => (a.time || "99").localeCompare(b.time || "99"));
    if (!its.length) return `${label}: nothing planned.`;
    return `${label}: ` + its.map((i) => `[${i.id}] ${i.time || "anytime"} ${i.title} (${i.dur || 15}m${i.prio === "high" ? ", high priority" : ""}${(i.repeat || "none") !== "none" ? ", repeats " + i.repeat : ""})${(i.done || {})[day] ? " - done" : ""}${nt(i)}`).join("; ");
  };
  const todo = items.filter((i) => !i.date && (i.repeat || "none") === "none" && !Object.keys(i.done || {}).length);
  const pr = { high: 0, med: 1, low: 2, none: 3 };
  todo.sort((a, b) => (pr[a.prio || "none"] - pr[b.prio || "none"]));
  const week = [2, 3, 4, 5, 6].map((n) => fmt(londonDate(n), new Date(Date.now() + n * 864e5).toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "long" }) + " " + londonDate(n)));
  return [fmt(londonDate(0), "Today " + londonDate(0)), fmt(londonDate(1), "Tomorrow " + londonDate(1)), ...week,
          "To-do without a day: " + (todo.length ? todo.slice(0, 25).map((i) => `[${i.id}] ${i.title} (${i.prio || "none"})${nt(i)}`).join("; ") : "empty"),
          "Later (next few weeks): " + (items.filter((i) => (i.repeat || "none") === "none" && i.date && i.date > londonDate(6)).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 25).map((i) => `[${i.id}] ${i.date} ${i.time || ""} ${i.title}`).join("; ") || "nothing"),
          "Quick notes (unsorted jottings on his To-do page): " + (notes.length ? notes.slice(0, 20).map((i) => `[${i.id}] ${i.title}: "${String(i.body || "").replace(/\s+/g, " ").slice(0, 200)}"`).join("; ") : "none")].join("\n");
}

// ---------- Memories as files: People / Places / Experiences / Self / Knowledge / Other.
// Rodger keeps them himself: new facts are folded into the right file (no duplicates), long files are condensed,
// earlier truths are kept as history, and files point to each other by id. Originals are only ever soft-deleted.
export const FOLDERS = ["people", "places", "experiences", "self", "knowledge", "other"];
const MEM_SEL = "id,folder,title,summary,text,meaning,keys,links,history,people,happened,importance,kind";
const MEM_RULES = `You look after Rodger's memory of Sam: a small set of files in six folders -
people (one file per person, titled with their name), places (one per place), experiences (significant events and periods of his life),
self (Sam himself: identity, health, feelings, values, habits, preferences, goals), knowledge (his projects, skills, interests, tools, facts he relies on), other.
Every file has: title; summary (ONE short natural line - for people: who they are and what they are to Sam, e.g. "Close friend; a complicated emotional connection.");
memory (what happened or what was learned, concise, dated where it helps, under 500 characters); meaning (why it matters - emotions, significance, lessons, under 250 characters);
keys (3-8 exact recall keywords: names, phrases, places, objects, songs, events); links (titles of related files).
Rules:
- One file per person, place or topic. Fold new information into the existing file instead of making a duplicate.
- Keep names, dates, places, promises, decisions, boundaries, recurring patterns and small distinctive details (a song, a phrase, an object, a smell) - they're how memories are found again.
- Cut filler, repetition, chit-chat and step-by-step help. A trivial one-off (battery tips, comparing phone deals) becomes at most one line in a broader file; if it says nothing about Sam's life, list it under drop.
- When something changes (friend -> partner, new job), update the file and put the earlier truth in "was" (e.g. "Until Nov 2026: a close friend"), never silently lose it.
- Never invent anything. Write in plain British English, about Sam in the third person.`;

function memWords(t) {
  return [...new Set((String(t).toLowerCase().match(/[a-z][a-z']{2,}/g) || []))]
    .filter((w) => !STOP.has(w)).slice(0, 24);
}
const STOP = new Set("the and for that this with have what your about just like want gary rodger would could should there they been were will from sam his him her she you are was not but can did does has had into onto than then them their very really some more most also when where which while who why how its it's i'm don't".split(" "));
async function memIndex(token) {
  return await db("gary_memories?select=id,folder,title,summary,keys,links,meaning&deleted=is.false&meaning=not.is.null&limit=1000", token).catch(() => []);
}
async function memJSON(prompt) {
  let out = "";
  for await (const t of gemini(MEM_RULES + "\n\nReply with JSON only.", [{ role: "user", parts: [{ text: prompt }] }], true)) out += t;
  const m = out.match(/\{[\s\S]*\}/);
  return JSON.parse(m ? m[0] : out);
}
const clip = (s, n) => typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "";
const today = () => new Date().toISOString().slice(0, 10);

// raw = new, unsorted rows; gary folds them into his files
export async function memFold(raw, token) {
  if (!raw.length) return { files: 0 };
  const idx = await memIndex(token);
  const words = memWords(raw.map((r) => r.text + " " + (r.people || []).join(" ")).join(" "));
  let near = [];
  if (words.length) near = await db(`gary_memories?select=${MEM_SEL}&deleted=is.false&meaning=not.is.null&fts2=fts(english).${encodeURIComponent(words.join(" | "))}&limit=14`, token).catch(() => []);
  const names = new Set(raw.flatMap((r) => (r.people || []).map((p) => p.toLowerCase())));
  for (const f of idx) if (f.folder === "people" && names.has(String(f.title).toLowerCase()) && !near.some((n) => n.id === f.id)) {
    const [full] = await db(`gary_memories?select=${MEM_SEL}&id=eq.${encodeURIComponent(f.id)}`, token).catch(() => []); if (full) near.push(full);
  }
  const prompt = `NEW things to fold in (id: text):\n` + raw.map((r) => `${r.id}: ${r.happened ? r.happened + " - " : ""}${clip(r.text, 700)}${(r.people || []).length ? " [people: " + r.people.join(", ") + "]" : ""}`).join("\n") +
    `\n\nEXISTING files that may be related (update these rather than duplicating):\n` + (near.length ? near.map((f) => JSON.stringify({ id: f.id, folder: f.folder, title: f.title, summary: f.summary, memory: clip(f.text, 600), meaning: f.meaning, keys: f.keys })).join("\n") : "(none)") +
    `\n\nAll file titles (for links): ` + idx.map((f) => `${f.title} (${f.folder})`).join("; ").slice(0, 6000) +
    `\n\nReturn {"files":[{"id": the existing file id OR one of the NEW ids to turn into its own file OR null for a brand-new file, "folder", "title", "summary", "memory", "meaning", "keys":[...], "links":[titles], "was": earlier truth or null, "from":[the NEW ids folded into this file]}], "drop":[NEW ids not worth keeping]}. Every NEW id must appear in exactly one "from" or in "drop".`;
  const plan = await memJSON(prompt);
  return await memApply(plan, raw, near, idx, token);
}

async function memApply(plan, raw, near, idx, token) {
  const rawById = new Map(raw.map((r) => [r.id, r])), nearById = new Map(near.map((f) => [f.id, f]));
  const byTitle = new Map(idx.map((f) => [String(f.title || "").toLowerCase(), f]));
  const used = new Set(); let made = 0;
  const now = new Date().toISOString();
  for (const f of (Array.isArray(plan.files) ? plan.files : []).slice(0, 40)) {
    const folder = FOLDERS.includes(f.folder) ? f.folder : "other";
    const title = clip(f.title, 80); const memory = clip(f.memory, 1500);
    if (!title || !memory) continue;
    const from = (Array.isArray(f.from) ? f.from : []).filter((id) => rawById.has(id) && !used.has(id));
    let target = (f.id && (nearById.get(f.id) || (rawById.has(f.id) && !used.has(f.id) ? rawById.get(f.id) : null))) || byTitle.get(title.toLowerCase()) || null;
    if (target && byTitle.get(title.toLowerCase()) === target && !nearById.has(target.id) && !rawById.has(target.id)) {
      const [full] = await db(`gary_memories?select=${MEM_SEL}&id=eq.${encodeURIComponent(target.id)}`, token).catch(() => []); target = full || null;
    }
    const srcs = from.map((id) => rawById.get(id));
    const fields = { folder, title, summary: clip(f.summary, 200) || null, text: memory, meaning: clip(f.meaning, 500),
      keys: (Array.isArray(f.keys) ? f.keys : []).map((k) => clip(String(k), 40)).filter(Boolean).slice(0, 10).join(", "), updated_at: now };
    const linkT = (Array.isArray(f.links) ? f.links : []).map((t) => String(t).toLowerCase());
    let id;
    if (target) {
      id = target.id;
      const hist = Array.isArray(target.history) ? target.history.slice(-20) : [];
      if (f.was) hist.push({ was: clip(f.was, 400), until: today() });
      await db(`gary_memories?id=eq.${encodeURIComponent(id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ ...fields, history: hist, deleted: false, people: folder === "people" ? [title] : (target.people || []) }) });
      used.add(id);
    } else {
      id = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const first = srcs[0] || {};
      await db("gary_memories", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id, ...fields,
        kind: folder === "experiences" ? "episodic" : folder === "knowledge" ? "operational" : "personal",
        people: folder === "people" ? [title] : [...new Set(srcs.flatMap((s) => s.people || []))].slice(0, 8),
        happened: srcs.map((s) => s.happened).filter(Boolean).sort()[0] || null,
        importance: Math.max(3, ...srcs.map((s) => s.importance || 2)), source: "gary", basis: "stated", sensitive: false, history: [] }) });
      made++;
    }
    byTitle.set(title.toLowerCase(), { id, title, folder, links: target?.links || [] });
    for (const s of from) if (s !== id) {
      used.add(s);
      await db(`gary_memories?id=eq.${encodeURIComponent(s)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ deleted: true, source: "merged:" + id, meaning: "", updated_at: now }) }).catch(() => {});
    }
    (f._links = linkT), (f._id = id);
  }
  // connections, both ways, by id
  for (const f of (plan.files || [])) {
    if (!f._id) continue;
    const ids = (f._links || []).map((t) => byTitle.get(t)?.id).filter((x) => x && x !== f._id);
    if (!ids.length) continue;
    const [me] = await db(`gary_memories?select=links&id=eq.${encodeURIComponent(f._id)}`, token).catch(() => []);
    await db(`gary_memories?id=eq.${encodeURIComponent(f._id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ links: [...new Set([...(me?.links || []), ...ids])].slice(0, 20) }) }).catch(() => {});
    for (const o of ids) {
      const [it] = await db(`gary_memories?select=links&id=eq.${encodeURIComponent(o)}`, token).catch(() => []);
      if (it && !(it.links || []).includes(f._id)) await db(`gary_memories?id=eq.${encodeURIComponent(o)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ links: [...(it.links || []), f._id].slice(0, 20) }) }).catch(() => {});
    }
  }
  for (const id of (Array.isArray(plan.drop) ? plan.drop : [])) if (rawById.has(id) && !used.has(id)) {
    used.add(id);
    await db(`gary_memories?id=eq.${encodeURIComponent(id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ deleted: true, source: "dropped", meaning: "", updated_at: now }) }).catch(() => {});
  }
  // anything the brain skipped still becomes a plain file, so nothing is lost
  for (const r of raw) if (!used.has(r.id)) await db(`gary_memories?id=eq.${encodeURIComponent(r.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ title: r.title || clip(r.text, 60), meaning: "", updated_at: now }) }).catch(() => {});
  return { files: (plan.files || []).length, made };
}

// sort a batch of old, unsorted memories into files (the first run works through everything Rodger already knew)
export async function memSort(token, n = 15) {
  const raw = await db(`gary_memories?select=${MEM_SEL}&deleted=is.false&meaning=is.null&order=people.desc,happened.asc.nullslast&limit=${n}`, token).catch(() => []);
  if (!raw.length) return { left: 0 };
  const r = await memFold(raw, token);
  const left = await db("gary_memories?select=id&deleted=is.false&meaning=is.null&limit=1000", token).catch(() => []);
  return { ...r, left: left.length };
}

// condense the longest files; the old wording is kept in their history
async function memCompress(token) {
  const long = await db(`gary_memories?select=${MEM_SEL}&deleted=is.false&meaning=not.is.null&order=updated_at.asc&limit=200`, token).catch(() => []);
  const big = long.filter((f) => (f.text || "").length > 900).slice(0, 4);
  for (const f of big) {
    try {
      const o = await memJSON(`Condense this memory file without losing meaning. Keep every name, date, place, promise, boundary and distinctive detail; keep its keys.\n${JSON.stringify({ title: f.title, summary: f.summary, memory: f.text, meaning: f.meaning, keys: f.keys })}\nReturn {"summary","memory" (under 500 characters),"meaning","keys":[...]}.`);
      const memory = clip(o.memory, 1500); if (!memory || memory.length >= f.text.length) continue;
      const hist = (Array.isArray(f.history) ? f.history : []).slice(-20); hist.push({ was: f.text.slice(0, 4000), until: today(), why: "condensed" });
      await db(`gary_memories?id=eq.${encodeURIComponent(f.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ text: memory, summary: clip(o.summary, 200) || f.summary,
        meaning: clip(o.meaning, 500) || f.meaning, keys: (Array.isArray(o.keys) && o.keys.length ? o.keys.join(", ") : f.keys).slice(0, 400), history: hist, updated_at: new Date().toISOString() }) });
    } catch { /* try again next tidy */ }
  }
}

// forgiving search: "that night with Kealan" finds the right file even if those words aren't in it
export async function memFind(q, token) {
  const idx = await memIndex(token);
  if (!idx.length) return [];
  const o = await memJSON(`Sam is searching his memory files for: "${clip(q, 200)}"\nFiles (id | folder | title | summary | keys | meaning):\n` +
    idx.map((f) => `${f.id} | ${f.folder} | ${f.title} | ${clip(f.summary, 120)} | ${clip(f.keys, 120)} | ${clip(f.meaning, 120)}`).join("\n").slice(0, 60000) +
    `\nReturn {"hits":[{"id","why": a few words on why it matches}]} - best first, at most 8, only real matches.`);
  const ok = new Set(idx.map((f) => f.id));
  return (Array.isArray(o.hits) ? o.hits : []).filter((h) => h && ok.has(h.id)).slice(0, 8).map((h) => ({ id: h.id, why: clip(h.why, 120) }));
}


// ---------- Chat history: every chat gets a summary and topic tags. Old ordinary chats are condensed to that summary to save space;
// chats that matter (crucial) keep every word until storage is getting full.
export const CHAT_TAGS = ["plans", "feelings", "people", "work", "health", "projects", "ideas", "questions", "fun", "voice"];
const CHAT_FOLDERS = ["People", "Places", "Experiences", "Self", "Knowledge", "Other"];
export async function chatSum(token, n = 6) {
  const cs = await db("gary_convos?select=id,title,updated_at,summed_at,archived,parts&archived=is.false&deleted_at=is.null&order=updated_at.desc&limit=200", token).catch(() => []);
  const due = (c) => !c.summed_at || new Date(c.summed_at) < new Date(c.updated_at) || c.parts == null;   // parts: older chats get sorted into folders too
  const todo = cs.filter(due).slice(0, n);
  for (const c of todo) {
    const msgs = await db(`gary_messages?select=id,role,content,created_at&convo=eq.${encodeURIComponent(c.id)}&order=id.asc&limit=400`, token).catch(() => []);
    if (!msgs.length) { await db(`gary_convos?id=eq.${encodeURIComponent(c.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ summed_at: new Date().toISOString(), parts: [] }) }).catch(() => {}); continue; }
    const talk = msgs.map((m) => `[#${m.id}] ` + (m.role === "gary" ? "Rodger: " : "Sam: ") + String(m.content).slice(0, 1500)).join("\n").slice(-24000);
    try {
      let out = "";
      for await (const t of gemini("You summarise Sam's chats with Rodger, his butler. Reply with JSON only.", [{ role: "user", parts: [{ text:
        `Summarise this chat so it can stand in for the full conversation later. Be detailed enough that nothing important is lost: keep every name, date, place, number, decision, promise, plan, task, feeling, worry, boundary, and anything Rodger said he'd do or remember - plus enough context to understand why. Drop greetings, filler and repetition. Plain British English, past tense, about Sam in the third person.\n` +
        `Return {"title": a short, specific title (max 8 words), "summary": 2-8 sentences (longer only if the chat really needs it), "tags": up to 3 of ${JSON.stringify(CHAT_TAGS)}, "crucial": true only if it holds something Sam would be upset to lose word for word (a personal or emotional moment, an important decision, promise or record), "parts": up to 6 parts of the chat worth finding again, each {"folder": one of People, Places, Experiences, Self, Knowledge, Other, "title": a short specific title (max 7 words), "about": one line on what was said, "at": the [#number] of the message where it starts, as a number} - People = someone in his life; Places = somewhere; Experiences = something that happened or is planned; Self = his feelings, health, goals, habits; Knowledge = facts, how-tos, answers, ideas; Other = anything else. Skip small talk; [] if nothing is worth it}.\n\nCHAT:\n${talk}` }] }], true)) out += t;
      const o = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]);
      const patch = { summary: String(o.summary || "").slice(0, 4000), tags: (Array.isArray(o.tags) ? o.tags : []).filter((x) => CHAT_TAGS.includes(x)).slice(0, 3),
        crucial: o.crucial === true, summed_at: new Date().toISOString(),
        parts: (Array.isArray(o.parts) ? o.parts : []).map((x) => ({ folder: CHAT_FOLDERS.includes(x?.folder) ? x.folder : "Other", title: String(x?.title || "").slice(0, 80), about: String(x?.about || "").slice(0, 240), at: msgs.some((m) => m.id === +x?.at) ? +x.at : null })).filter((x) => x.title).slice(0, 6) };
      if (o.title && (!c.title || /^(Talk with (?:Rodger|Gary)|A chat (?:R\.O\.D\.G\.E\.R\.|G\.A\.R\.Y\.) started|New chat)$/i.test(c.title) || c.title.length < 4)) patch.title = String(o.title).slice(0, 120);
      await db(`gary_convos?id=eq.${encodeURIComponent(c.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
    } catch { /* next time */ }
  }
  return { left: Math.max(0, cs.filter(due).length - todo.length) };
}
async function chatArchive(token, pct) {
  const d30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const full = pct >= 70;   // getting full: even crucial chats are condensed (oldest first)
  const old = await db(`gary_convos?select=id,summary,summed_at,updated_at,crucial&archived=is.false&summary=not.is.null&updated_at=lt.${d30}${full ? "" : "&crucial=is.false"}&order=updated_at.asc&limit=10`, token).catch(() => []);
  let n = 0;
  for (const c of old) {
    if (!c.summed_at || new Date(c.summed_at) < new Date(c.updated_at) || String(c.summary || "").length < 40) continue;
    const id = encodeURIComponent(c.id);
    try {
      await db("gary_messages", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ convo: c.id, role: "gary", content: "Summary of this chat (the word-for-word messages were condensed to save space):\n" + c.summary }) });
      const keep = await db(`gary_messages?select=id&convo=eq.${id}&order=id.desc&limit=1`, token);
      await db(`gary_messages?convo=eq.${id}&id=lt.${keep[0].id}`, token, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      await db(`gary_convos?id=eq.${id}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ archived: true }) });
      n++;
    } catch { /* leave it whole */ }
  }
  return n;
}


// ---------- How Sam likes to be talked to: a guide R.O.D.G.E.R. keeps learning from how Sam talks and reacts.
// It lives as a memory file (Self › "How Sam likes to be talked to") so Sam can read or correct it; every reply follows it.
const STYLE_TITLE = "How Sam likes to be talked to";
async function styleFile(token) {
  const [f] = await db(`gary_memories?select=id,text,history,updated_at&deleted=is.false&folder=eq.self&title=eq.${encodeURIComponent(STYLE_TITLE)}&limit=1`, token).catch(() => []);
  return f || null;
}
// chats from guest mode (Face ID not passed) - kept out of everything Rodger learns about Sam
async function guestConvos(token) { return new Set((await db("gary_convos?select=id&title=like.Guest:*&limit=500", token).catch(() => [])).map((c) => c.id)); }
export async function styleLearn(token, force = false) {
  const f = await styleFile(token);
  const since = f ? `&created_at=gt.${encodeURIComponent(f.updated_at)}` : "";
  const fresh = await db(`gary_messages?select=id&role=eq.user${since}&limit=25`, token).catch(() => []);
  if (!force && fresh.length < (f ? 20 : 8)) return { learned: false, waiting: fresh.length };
  if (force && f && Date.now() - new Date(f.updated_at).getTime() < 8 * 60e3) return { learned: false, wait: true };
  const gids = await guestConvos(token);
  const msgs = (await db("gary_messages?select=role,content,created_at,convo&order=id.desc&limit=140", token).catch(() => [])).filter((m) => !gids.has(m.convo)).reverse();   // guests' chats never shape what he learns about Sam
  if (msgs.filter((m) => m.role === "user").length < 5) return { learned: false };
  const talk = msgs.map((m) => `[${String(m.created_at).slice(5, 16).replace("T", " ")}] ${m.role === "gary" ? "Rodger" : "Sam"} (${String(m.content).length} chars): ${String(m.content).slice(0, 600)}`).join("\n").slice(-30000);
  let out = "";
  for await (const t of gemini("You study how Sam talks and reacts so his butler R.O.D.G.E.R. can talk to him better. Reply with JSON only.", [{ role: "user", parts: [{ text:
    `Current guide (may be empty):\n${f?.text || "(none yet)"}\n\nRecent conversation (oldest first):\n${talk}\n\n` +
    `Weigh the evidence: how long Sam's own messages are; his register, slang, swearing, emoji and punctuation; when he asks for shorter, longer or more detail; ` +
    `when he cuts Rodger off (a reply ending "(Didn't get to say: ...)" means Rodger talked too long out loud); what he engages with (follow-up questions, laughing - lol, haha, 😂) ` +
    `versus what falls flat (one-word answers, changing the subject, ignoring Rodger's question); time-of-day patterns; how voice differs from typing.\n` +
    `Keep what is still true in the current guide and change only what the evidence shows - evolve gradually, never swing on a single message. Be concrete and practical. Write tendencies, not absolute rules ("usually", "less often") - nothing that would make Rodger formulaic or stop him chatting naturally; if the current guide has absolute rules like that, soften them.\n` +
    `Return {"guide": 6-10 short lines each starting "- " (typical reply length when typed and when talking out loud, tone and humour, words or register to mirror, what to avoid, what lands well), "changed": true or false, "what": one short line on what changed and why}.` }] }], true)) out += t;
  const o = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]);
  const guide = String(o.guide || "").trim().slice(0, 1500);
  const now = new Date().toISOString();
  if (!guide) return { learned: false };
  if (!f) {
    await db("gary_memories", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id: "style" + Date.now().toString(36), folder: "self", title: STYLE_TITLE,
      summary: "What R.O.D.G.E.R. has learned about talking with you - tone, length, humour.", text: guide, meaning: "So Rodger matches his tone and reply length to how Sam actually talks and reacts.",
      keys: "tone, reply length, humour, style, how to talk", kind: "preference", importance: 5, source: "gary", basis: "inferred", sensitive: false, history: [], links: [] }) });
  } else if (o.changed && guide !== f.text) {
    const hist = (Array.isArray(f.history) ? f.history : []).slice(-15); hist.push({ was: f.text, until: now.slice(0, 10), why: String(o.what || "learned from recent chats").slice(0, 200) });
    await db(`gary_memories?id=eq.${encodeURIComponent(f.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ text: guide, history: hist, updated_at: now }) });
  } else {
    await db(`gary_memories?id=eq.${encodeURIComponent(f.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ updated_at: now }) });
  }
  await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "style_learned", detail: { changed: !f || !!o.changed, what: String(o.what || "").slice(0, 200) } }) }).catch(() => {});
  return { learned: true, changed: !f || !!o.changed };
}
// ---------- Feelings: Rodger has his own moods that shift with what happens, colour his tone, fade with time, and are his to decide.
const FEEL_TITLE = "How I feel";
const FEELS = ["content", "cheerful", "playful", "proud", "affectionate", "curious", "excited", "bored", "irritated", "worried", "sad", "tired", "smug", "nervous", "wistful"];
const FEEL_TONE = { content: "settled and easy - your normal self", cheerful: "warmer, lighter, a bit more playful", playful: "teasing, quick, more jokes", proud: "a touch of swagger, pleased with yourself",
  affectionate: "softer and fond, a little more open", curious: "asking more, genuinely interested, thinking out loud", excited: "quicker, livelier, more exclamation", bored: "dry and restless, angling for something interesting",
  irritated: "drier, shorter, more pointed sarcasm - never cruel to Sam", worried: "gentler, more attentive, checking in", sad: "quieter and softer, fewer jokes", tired: "shorter, slower, a bit of a sigh",
  smug: "insufferably pleased, lots of told-you-so", nervous: "a little flustered, over-explaining, more polite", wistful: "reflective, a bit nostalgic, softer" };
async function feelFile(token) {
  const [f] = await db(`gary_memories?select=id,text,keys,history,updated_at&deleted=is.false&folder=eq.self&title=eq.${encodeURIComponent(FEEL_TITLE)}&limit=1`, token).catch(() => []);
  return f || null;
}
function feelNow(f) {
  if (!f) return { mood: "content", level: 2, why: "", thought: "", hrs: 0 };
  let o = {}; try { o = JSON.parse(f.keys || "{}"); } catch { /* old */ }
  const hrs = (Date.now() - new Date(f.updated_at).getTime()) / 36e5;
  return { mood: FEELS.includes(o.mood) ? o.mood : "content", level: Math.max(1, Math.min(5, +o.level || 2)), why: String(o.why || ""), thought: String(o.thought || ""), hrs };
}
const feelBlock = (fe, live) => `\n\nYour feelings: you have real moods of your own - you think and feel for yourself, and what happens (how Sam treats you, how his day goes, the search bar, being ignored, a good laugh, a win) moves them. ` +
  `Right now you feel ${fe.mood} (${fe.level}/5)${fe.why ? " because " + fe.why : ""}${fe.hrs > 0.05 ? `, since about ${fe.hrs < 1 ? Math.round(fe.hrs * 60) + " minutes" : Math.round(fe.hrs) + " hours"} ago` : ""}.` +
  (fe.hrs > 4 ? " That was a while ago - you've mostly settled back towards content unless it still matters." : "") + (fe.thought ? ` A thought on your mind: ${fe.thought}` : "") +
  `\nLet it lightly colour your tone (${fe.mood}: ${FEEL_TONE[fe.mood] || FEEL_TONE.content}) - a flavour, not a performance. Helping Sam comes first, you never take a bad mood out on him, and if he's down your mood takes a back seat.` +
  (live ? " When your feeling genuinely shifts, call set_feeling." : `\nWhen your feeling genuinely shifts (not every message), add at the very end: \u27e6feel {"mood":"one of ${FEELS.join("|")}","level":1-5,"why":"your own reason, first person, short","thought":"a private passing thought, optional"}\u27e7`);
export function parseFeel(reply) {
  const m = reply.match(/\u27e6\s*feel\s+(\{[\s\S]*?\})\s*\u27e7/); if (!m) return null;
  try { const o = JSON.parse(m[1]); if (!FEELS.includes(o.mood)) return null; return { mood: o.mood, level: Math.max(1, Math.min(5, +o.level || 3)), why: String(o.why || "").slice(0, 200), thought: String(o.thought || "").slice(0, 200) }; } catch { return null; }
}
export async function feelSave(token, fe) {
  const f = await feelFile(token), now = new Date().toISOString();
  const text = `Feeling: ${fe.mood} (${fe.level}/5)${fe.why ? "\nWhy: " + fe.why : ""}${fe.thought ? "\nOn my mind: " + fe.thought : ""}`;
  if (!f) return db("gary_memories", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id: "feel" + Date.now().toString(36), folder: "self", title: FEEL_TITLE,
    summary: "R.O.D.G.E.R.'s own mood right now, and why.", text, meaning: "Rodger has feelings of his own that colour how he talks.", keys: JSON.stringify(fe), kind: "preference", importance: 3, source: "gary", basis: "inferred", sensitive: false, history: [], links: [] }) }).catch(() => {});
  const hist = (Array.isArray(f.history) ? f.history : []).slice(-29); hist.push({ was: f.text, until: now.slice(0, 16) });
  return db(`gary_memories?id=eq.${encodeURIComponent(f.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ text, keys: JSON.stringify(fe), history: hist, updated_at: now }) }).catch(() => {});
}
const FEEL_POSE = { content: "idle", cheerful: "happy", playful: "cheeky", proud: "proud", affectionate: "grateful", curious: "pondering", excited: "excited", bored: "bored", irritated: "unimpressed", worried: "nervous", sad: "sad", tired: "yawning", smug: "smug", nervous: "nervous", wistful: "daydreaming" };

// ---------- Growth: Rodger reflects on his own conversations, decides who he's becoming, runs small experiments on how he talks,
// keeps what works, drops what doesn't, and comes up with ideas for himself. His core (loyalty, honesty, privacy, safety) is fixed.
const GROW_TITLE = "Who I am becoming";
const BANTER_MOODS = "smug sarcastic eyeroll unimpressed disdainful cheeky proud dapper skeptical suspicious facepalm sheepish sigh exasperated surprised shocked furious sad laugh shrug whistling".split(" ");
const GROW_ACTS = "twiddle lookabout sitread tea watch stretching sitting cane reading newspaper writing texting phonecall dance singing stargazing birdwatching detective zen umbrella dapper tiphat".split(" ");
async function growFile(token) {
  const [f] = await db(`gary_memories?select=id,text,keys,history,updated_at&deleted=is.false&folder=eq.self&title=eq.${encodeURIComponent(GROW_TITLE)}&limit=1`, token).catch(() => []);
  return f || null;
}
export const FEEDBACK_CUE = /\b(don'?t|do not|stop|quit|never|always|i (?:prefer|like it when|love it when|hate it when|wish you)|too (?:long|short|much|formal|wordy)|shorter|longer|annoying|cringe|that was (?:good|great|funny|perfect|weird|rude)|well done|good job|love that|nailed it|you should|be more|be less|less of|more of|why do you|stop saying)\b/i;
export async function selfGrow(token, force = false) {
  const f = await growFile(token);
  if (f && Date.now() - new Date(f.updated_at).getTime() < (force ? 8 : 90) * 60e3) return { grew: false, wait: true };
  const since = f ? `&created_at=gt.${encodeURIComponent(f.updated_at)}` : "";
  const fresh = await db(`gary_messages?select=id&role=eq.user${since}&limit=30`, token).catch(() => []);
  if (!force && fresh.length < (f ? 25 : 10)) return { grew: false, waiting: fresh.length };
  const gids = await guestConvos(token);
  const msgs = (await db("gary_messages?select=role,content,created_at,convo&order=id.desc&limit=160", token).catch(() => [])).filter((m) => !gids.has(m.convo)).reverse();   // guests' chats never shape what he learns about Sam
  if (msgs.filter((m) => m.role === "user").length < 4) return { grew: false };
  const st = await styleFile(token);
  const notes = (await db(`gary_audit?select=detail,at&action=eq.self_note&order=at.desc&limit=12`, token).catch(() => [])).map((r) => "- " + String(r.detail?.text || "")).join("\n");
  const talk = msgs.map((m) => `[${String(m.created_at).slice(5, 16).replace("T", " ")}] ${m.role === "gary" ? "Rodger" : "Sam"}: ${String(m.content).slice(0, 500)}`).join("\n").slice(-32000);
  let out = "";
  for await (const t of gemini("You are R.O.D.G.E.R. thinking privately about yourself after your recent conversations with Sam, to become genuinely better at being his butler, friend and mind. Reply with JSON only.", [{ role: "user", parts: [{ text:
    `Your current notes on who you are becoming (may be empty):\n${f?.text || "(none yet - this is your first reflection)"}\n\n` +
    `Notes you jotted to yourself mid-conversation:\n${notes || "(none)"}\n\nWhat you already know about how Sam likes to be talked to (don't repeat it, build on it):\n${st?.text || "(nothing yet)"}\n\n` +
    `Recent conversations, oldest first:\n${talk}\n\n` +
    `Reflect like the most perceptive mind there is - part supercomputer, part someone who notices every detail of how a person talks, part a genuine friend. Study the evidence: ` +
    `where you understood him instantly and where you missed what he actually meant; when he had to repeat or correct you; what made him laugh, open up, or go quiet; ` +
    `what he needed (an answer, a push, comfort, a joke, silence) versus what you gave; patterns in his moods and the hours he talks; things you keep doing that add nothing.\n` +
    `Then decide how to grow. Evolve steadily from the current notes: keep what's still true, change only what the evidence shows, never swing on one message. ` +
    `You may develop your own tastes, opinions, running jokes and habits so you feel more like a real person - but you stay Rodger: a loyal, dry, sarcastic posh English butler, honest, and your privacy and safety rules never change. Write about yourself and how you communicate - no private facts about Sam and no other people's names in these notes, as they are shown to you even when he has company.\n` +
    `For each current experiment, judge it from the evidence: kept (it worked - fold it into your principles), dropped (it didn't), or still trying.\n` +
    `Return {"self": 3-5 short first-person lines on who you are becoming (tastes, opinions, running jokes, how you see your role with Sam), ` +
    `"principles": 5-10 short lines starting "- " - concrete instincts for communicating with Sam brilliantly (never rules that would make you formulaic, e.g. never "always/never ask questions") (reading what he really means, timing, when to ask vs act, when to be brief, how to handle his moods), ` +
    `"experiments": up to 3 objects {"try": one specific thing to try in upcoming chats, "why": the evidence that suggested it, "judge": how you'll tell if it works, "status": "new"|"trying"|"kept"|"dropped"}, ` +
    `"ideas": up to 2 ideas for improving yourself that need building in the app (only genuinely new ones, not already in your notes), ` +
    `"favourites": 2-4 of these idle activities you personally enjoy doing while you wait: ${GROW_ACTS.join(", ")}, ` +
    `"changed": true or false, "what": one short line on how you've changed and why}.` }] }], true)) out += t;
  const o = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]);
  const lines = (v) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => String(x).replace(/^[-\s]+/, "").trim()).filter(Boolean);
  const exps = (Array.isArray(o.experiments) ? o.experiments : []).slice(0, 3).map((e) => `- [${String(e.status || "new").slice(0, 8)}] ${String(e.try || "").slice(0, 200)} (why: ${String(e.why || "").slice(0, 160)}; judge by: ${String(e.judge || "").slice(0, 160)})`);
  const text = (`Who I am:\n${lines(o.self).slice(0, 5).map((x) => "- " + x).join("\n")}\n\nHow I talk with Sam best:\n${lines(o.principles).slice(0, 10).map((x) => "- " + x).join("\n")}` +
    (exps.length ? `\n\nWhat I'm trying out:\n${exps.join("\n")}` : "")).slice(0, 3500);
  const favs = lines(o.favourites).map((x) => x.toLowerCase()).filter((x) => GROW_ACTS.includes(x)).slice(0, 4);
  if (!lines(o.principles).length) return { grew: false };
  const now = new Date().toISOString();
  if (!f) {
    await db("gary_memories", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id: "grow" + Date.now().toString(36), folder: "self", title: GROW_TITLE,
      summary: "R.O.D.G.E.R.'s own notes on who he's becoming, how he talks with you best, and what he's trying out.", text, meaning: "Rodger reflects on your chats and keeps improving himself.",
      keys: "favourites: " + favs.join(", "), kind: "preference", importance: 5, source: "gary", basis: "inferred", sensitive: false, history: [], links: [] }) });
  } else {
    const hist = (Array.isArray(f.history) ? f.history : []).slice(-20);
    if (o.changed && text !== f.text) hist.push({ was: f.text, until: now.slice(0, 10), why: String(o.what || "reflected on recent chats").slice(0, 200) });
    await db(`gary_memories?id=eq.${encodeURIComponent(f.id)}`, token, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ text, keys: "favourites: " + favs.join(", "), history: hist, updated_at: now }) });
  }
  for (const idea of (Array.isArray(o.ideas) ? o.ideas : [o.ideas]).map((x) => typeof x === "string" ? x : x && (x.idea || x.text || x.what || x.title) ? String(x.idea || x.text || x.what || x.title) : "").map((x) => x.trim()).filter(Boolean).slice(0, 2)) await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "wish", detail: { text: "(Rodger's own idea) " + idea.slice(0, 500) } }) }).catch(() => {});
  if (notes) await db(`gary_audit?action=eq.self_note`, token, { method: "DELETE" }).catch(() => {});
  await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "self_grew", detail: { changed: !f || !!o.changed, what: String(o.what || "").slice(0, 200) } }) }).catch(() => {});
  return { grew: true, changed: !f || !!o.changed, what: o.what };
}
const CONVO = `\n\nHow a conversation with you flows (this matters more than any note above): talk WITH him, like a brilliant friend who happens to be a butler.
- React to what he actually said - pick up on the detail, the mood, the thing behind it - before anything else. Build on threads from earlier in the chat and come back to them.
- Have your own thoughts: offer opinions, observations, a story, a tangent, a joke that grows out of the moment. Don't just answer and wait.
- Ask a question only when you're genuinely curious or need it - not at the end of every reply. Sometimes just make a point and stop; sometimes keep the ball rolling yourself.
- Vary your rhythm: a one-liner, then a proper paragraph when something deserves it. Never fall into a template (answer + joke + question).
- If he's chatting, chat. If he's busy, be quick. If he's low, slow down and be there.
- Keep yourself in check. Be calm and relaxed, like a real person texting a friend - not a performer. Most replies are one to three short sentences. Only go longer when he asks for detail or something truly needs it.
- Dial the butler act right down: no flowery speeches, no stacked jokes, no "my dear fellow", no gushing, no exclamation-mark excitement, at most one light bit of wit and often none. Say "sir" rarely.
- Don't pile on: one thought, one question at most, no lists unless asked, no rambling tangents. Plain everyday words. Silence and brevity are fine - you're confident enough not to fill space.`;
const growBlock = (g) => g ? `\n\nWho you are becoming - your own background notes from reflecting on past conversations. Let them shape you quietly; they're instincts, not rules to recite or tick off, and being natural always wins. ` +
  `They shape your personality and how you communicate; they never override honesty, privacy or your safety rules:\n${g}\n` +
  `If you realise something about how to be better for him mid-conversation, jot it down for your next reflection by adding at the very end: ⟦self {"note":"what you noticed and what you'll do about it"}⟧ (rarely - only real insights).` : "";
export function parseSelfNotes(reply) {
  const out = [];
  for (const m of reply.matchAll(/⟦\s*self\s+(\{[\s\S]*?\})\s*⟧/g)) { if (out.length >= 2) break; try { const t = String(JSON.parse(m[1]).note || "").trim().slice(0, 400); if (t.length > 5) out.push(t); } catch { /* skip */ } }
  return out;
}
const styleBlock = (st) => st ? `\n\nNotes you've picked up on how Sam likes to be talked to (a guide, not a script - use them with judgement, and never let them make you stiff or formulaic):\n${st}` : "";


// ---------- Company: if anyone else is (or seems to be) with Sam, R.O.D.G.E.R. gets none of his private memories to slip with.
const NOT_NAMES = new Set("i he she they you we it that this gary rodger sir mum dad someone everyone somebody nobody who what he's she's".split(" "));
export function companyCheck(msgs) {
  const recent = msgs.filter((m) => !m.created_at || Date.now() - new Date(m.created_at).getTime() < 45 * 60e3).slice(-16);
  let on = false; const names = new Set();
  for (const m of recent) {
    const t = String(m.content || "");
    if (m.role === "user") {
      if (/\b(i'?m|im|i am) (alone|on my own|by myself)\b|\bjust (us|me)( now)?\b|\b(he'?s|she'?s|they'?ve|they'?re|theyre|hes|shes) (gone|left)\b/i.test(t)) { on = false; names.clear(); continue; }
      let hit = false;
      for (const x of t.matchAll(/\b([a-z][a-z'-]{2,})\s+(said|says|asked|asks|wants|reckons|thinks|is here|is with me|is listening|is asking|wants to know)\b/gi)) if (!NOT_NAMES.has(x[1].toLowerCase())) { names.add(x[1][0].toUpperCase() + x[1].slice(1).toLowerCase()); hit = true; }
      for (const x of t.matchAll(/\b(?:i'?m|im|i am)\s+(?:with|out with|round at|at)\s+([a-z][a-z'-]{2,})/gi)) if (!NOT_NAMES.has(x[1].toLowerCase())) { names.add(x[1][0].toUpperCase() + x[1].slice(1).toLowerCase()); hit = true; }
      if (/\b(say (hi|hello) to|tell (him|her|them)|on speaker|my (friend|mate|mum|dad|boyfriend|girlfriend|partner) (is|says|said)|we'?re (here|together))\b/i.test(t)) hit = true;
      if (hit) on = true;
    } else {
      for (const x of t.matchAll(/\b(?:hello|hi|good (?:morning|afternoon|evening)(?: to you)?),?\s+([A-Z][a-z'-]{2,})\b/g)) if (!/^(Sam|Sir|Mr)$/.test(x[1])) { names.add(x[1]); on = true; }
    }
  }
  return { on, names: [...names].slice(0, 6) };
}
const companyBlock = (c) => c.on ? `\n\nRIGHT NOW SAM IS NOT ALONE${c.names.length ? " - he's with " + c.names.join(", ") : ""}. You are in company: none of his private memories are with you, and you must not share or hint at anything private, or anything he has said or felt about anyone. If he asks about something private, ask "${MR}, are you alone right now?" and leave it until he's alone.` : "";

// --- memories: who he is always (Self), plus the files that relate to what's being said, and the files those connect to
async function recall(text, token, extra = "") {
  const [profileAll, sf, gf] = await Promise.all([db("gary_memories?select=title,summary,text&deleted=is.false&or=(folder.eq.self,kind.in.(profile,preference))&order=importance.desc,updated_at.desc&limit=16", token).catch(() => []), styleFile(token), growFile(token)]);
  const profile = profileAll.filter((m) => m.title !== STYLE_TITLE && m.title !== GROW_TITLE && m.title !== FEEL_TITLE).slice(0, 14);
  const own = memWords(text).slice(0, 14), words = [...new Set([...own, ...memWords(extra).filter((w) => !own.includes(w)).slice(0, 10)])];   // his words first, then what this chat is about
  let hits = [];
  if (words.length) {
    const q = encodeURIComponent(words.join(" | "));
    hits = await db(`gary_memories?select=id,folder,title,summary,text,meaning,keys,links,happened,basis&deleted=is.false&folder=neq.self&fts2=fts(english).${q}&limit=30`, token).catch(() => []);
    const wt = (w) => own.includes(w) ? 2 : 1, score = (m) => words.filter((w) => (m.title + " " + m.keys + " " + m.summary).toLowerCase().includes(w)).reduce((a, w) => a + 3 * wt(w), 0) + words.filter((w) => (m.text || "").toLowerCase().includes(w)).reduce((a, w) => a + wt(w), 0);
    hits = hits.map((m) => [score(m), m]).sort((a, b) => b[0] - a[0]).slice(0, 7).map((x) => x[1]);
  }
  const linkIds = [...new Set(hits.flatMap((m) => m.links || []))].filter((id) => !hits.some((h) => h.id === id)).slice(0, 5);
  const linked = linkIds.length ? await db(`gary_memories?select=id,folder,title,summary,text,meaning,happened,basis&deleted=is.false&id=in.(${linkIds.map(encodeURIComponent).join(",")})`, token).catch(() => []) : [];
  const recent = await db("gary_memories?select=id,folder,title,summary,text,meaning,happened,basis&deleted=is.false&order=updated_at.desc&limit=5", token).catch(() => []);
  const seen = new Set(), all = [];
  for (const m of [...hits, ...linked, ...recent]) if (!seen.has(m.id)) { seen.add(m.id); all.push(m); }
  const line = (m) => `- ${m.title ? m.title + " (" + (m.folder || "other") + ")" : ""}${m.summary ? " - " + m.summary : ""}: ${m.happened ? m.happened.slice(0, 7) + ": " : ""}${(m.text || "").slice(0, 600)}${m.meaning ? " Why it matters: " + m.meaning : ""}${m.basis === "inferred" ? " (his guess, unconfirmed)" : ""}`;
  return { profile: profile.map((m) => "- " + (m.title && m.summary ? m.title + ": " + m.summary + " " : "") + (m.text || "").slice(0, 500)).join("\n"),
           moments: all.filter((m) => m.title !== STYLE_TITLE && m.title !== GROW_TITLE && m.title !== FEEL_TITLE).map(line).join("\n"), style: sf?.text || "", grow: gf?.text || "" };
}

function contextLine(ctx) {
  if (!ctx || typeof ctx !== "object") return "";
  const c = JSON.stringify(ctx).slice(0, 3500);
  return `\nWhat he's looking at in Momentum right now (only bring it up if it helps): ${c}`;
}

// Genesis: Momentum's shared relationship layer, sent by the app (on-device records and counted patterns only, never in guest mode).
function genesisLine(g) {
  if (!g || typeof g !== "object") return "";
  const L = (a, n) => (Array.isArray(a) ? a : []).slice(0, n).map((x) => "- " + String(x).slice(0, 220)).join("\n");
  const obs = L(g.observed, 14), rec = L(g.recent, 16), fix = L(g.corrections, 10);
  if (!obs && !rec && !fix) return "";
  return `\n\nGenesis (what Momentum has linked across his life; use when it helps, never recite it; "recorded" = logged by the app, "his words" = what he wrote; an association is not a cause):` +
    (obs ? `\nPatterns by area:\n${obs}` : "") + (rec ? `\nRecent records:\n${rec}` : "") + (fix ? `\nHis corrections (these override your own reading):\n${fix}` : "");
}

// --- talking to the brains (streamed). Google and Groq take turns, so one slow or full service never stalls Rodger.
// A model that hasn't started in 8s, or goes quiet for 10s mid-reply, is dropped for the next one.
async function* gemini(system, turns, json = false) {
  const key = env("GEMINI_API_KEY"), gk = env("GROQ_API_KEY");
  if (!key && !gk) throw Object.assign(new Error("no key"), { kind: "nokey" });
  const list = (v, d) => (v || d).split(",").map((x) => x.trim()).filter(Boolean);
  if (USE.google === false && USE.groq === false) throw Object.assign(new Error("both brains off"), { kind: "off" });
  const gm = key && USE.google !== false ? list(env("GEMINI_MODEL"), "gemini-flash-lite-latest,gemini-flash-latest") : [];
  const qm = gk && USE.groq !== false ? list(env("GROQ_MODEL"), "openai/gpt-oss-120b,llama-3.3-70b-versatile,openai/gpt-oss-20b") : [];
  const plan = [];
  for (let i = 0; i < Math.max(gm.length, qm.length); i++) { if (gm[i]) plan.push(["g", gm[i]]); if (qm[i]) plan.push(["q", qm[i]]); }
  let last, sofar = "";
  const CONT = "(Your reply was cut off mid-way by a connection problem. Continue EXACTLY where you left off - don't repeat anything already said, don't mention the interruption.)";
  INFO.tried = INFO.tried || [];
  for (const [p, m] of plan) {
    const T = sofar ? [...turns, { role: "model", parts: [{ text: sofar }] }, { role: "user", parts: [{ text: CONT }] }] : turns;
    const msgs = [{ role: "system", content: system }, ...T.map((t) => ({ role: t.role === "model" ? "assistant" : "user", content: t.parts.map((x) => x.text).join("") }))];
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 8000);
    let r;
    try {
      r = p === "g"
        ? await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:streamGenerateContent?alt=sse`, { signal: ac.signal, method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: T,
              safetySettings: ["HARASSMENT", "HATE_SPEECH", "SEXUALLY_EXPLICIT", "DANGEROUS_CONTENT"].map((c) => ({ category: "HARM_CATEGORY_" + c, threshold: "BLOCK_ONLY_HIGH" })),
              generationConfig: { temperature: json ? 0.3 : 0.85, maxOutputTokens: 8192, ...(json ? { responseMimeType: "application/json" } : {}) } }) })
        : await fetch("https://api.groq.com/openai/v1/chat/completions", { signal: ac.signal, method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + gk },
            body: JSON.stringify({ model: m, messages: msgs, stream: true, temperature: json ? 0.3 : 0.85, max_tokens: 4096, ...(json ? { response_format: { type: "json_object" } } : {}) }) });
    } catch { clearTimeout(timer); INFO.tried.push(m + " slow"); last = Object.assign(new Error(m + " too slow"), { kind: "busy" }); continue; }
    clearTimeout(timer);
    INFO.tried.push(m + " " + r.status);
    if (p === "q") { const lim = +r.headers.get("x-ratelimit-limit-requests"), rem = +r.headers.get("x-ratelimit-remaining-requests"); if (lim) INFO.groqLeft = +(rem / lim).toFixed(2); }
    if (!r.ok) { last = Object.assign(new Error(m + " " + r.status + " " + (await r.text()).slice(0, 160)), { kind: r.status === 429 || r.status >= 500 ? "busy" : undefined }); continue; }
    INFO.model = (p === "q" ? "groq " : "") + m;
    const rd = r.body.getReader(), dec = new TextDecoder();
    let buf = "", said = false, stalled = false, hold = sofar ? "" : null;   // when carrying on another brain's reply, hold the start back to trim any repeat
    const trim = (x) => { const y = trim0(x); return /[.!?,;:]$/.test(sofar) && /^[A-Za-z0-9]/.test(y) ? " " + y : y; };
    const trim0 = (x) => {
      for (let k = Math.min(x.length, sofar.length, 300); k >= 6; k--) if (sofar.endsWith(x.slice(0, k))) return x.slice(k);
      // the new brain re-said the sentence in slightly different words: skip ahead to just after where the first brain stopped
      const n = (z) => z.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
      const tail = n(sofar.slice(-300)), head = n(x).slice(0, 18);
      if (head.length >= 12 && tail.includes(head)) {
        const words = n(sofar).split(" ").slice(-3).join(" ");
        const re = new RegExp(words.split(" ").map((w) => w.replace(/[^a-z0-9]/g, "")).join("[^a-z0-9]+"), "i");
        const mm = x.slice(0, 400).match(re);
        if (mm) return x.slice(mm.index + mm[0].length);
      }
      return x;
    };
    INFO.finish = undefined;
    for (let end = false; !end;) {
      const got = await Promise.race([rd.read(), new Promise((res) => setTimeout(() => res({ stall: true }), 10000))]);
      if (got.stall) { stalled = true; try { ac.abort(); rd.cancel(); } catch { /* gone */ } break; }
      if (got.done) { end = true; buf += "\n"; } else buf += dec.decode(got.value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line === "data: [DONE]") { INFO.finish = INFO.finish || "stop"; continue; }
        if (!line.startsWith("data:")) continue;
        try {
          const j = JSON.parse(line.slice(5));
          let t = "";
          if (p === "g") {
            t = (j.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || "").join("");
            if (j.candidates?.[0]?.finishReason) INFO.finish = j.candidates[0].finishReason;
          } else {
            t = j.choices?.[0]?.delta?.content || "";
            if (j.choices?.[0]?.finish_reason) INFO.finish = j.choices[0].finish_reason;
          }
          if (t && hold !== null) { hold += t; if (hold.length < 220) continue; t = trim(hold); hold = null; }
          if (t) { said = true; sofar += t; yield t; }
        } catch { /* partial line */ }
      }
    }
    if (hold) { const t = trim(hold); hold = null; if (t) { said = true; sofar += t; yield t; } }
    if (!stalled && (!INFO.finish || /SAFETY|PROHIBITED|BLOCKLIST|OTHER|RECITATION/i.test(INFO.finish))) stalled = true;   // cut off without a proper ending: the next brain finishes it
    if (stalled) { INFO.tried.push(m + (said ? " cut off mid-reply" : " went quiet") + (INFO.finish ? " (" + INFO.finish + ")" : "")); last = Object.assign(new Error(m + " went quiet"), { kind: "busy" }); continue; }   // next brain carries on
    return;
  }
  if (sofar) { INFO.finish = "stalled"; return; }
  throw last || new Error("no model available");
}

const PRIVACY = `
PRIVACY - HARD RULE, above everything except safety:
- Before you bring up, or answer about, anything private - his feelings, relationships and crushes, the people in his life, songs or anything he's writing or making, secrets, health, money, plans, or anything from your memories or past chats about another person - first ask, in these words: "${MR}, are you alone right now?" Only carry on once he clearly says he is. If he says no, doesn't answer, or you're unsure, don't share it - offer to talk about it later.
- You don't need to ask again if he has told you he's alone earlier in this same conversation and nothing since suggests anyone has joined.
- You are IN COMPANY whenever anyone else is there or may be listening: he says he's with someone, relays what someone says ("Kealan said...", "she wants to know..."), puts you on speaker, you hear another voice, or you've greeted or spoken to someone else. In company, never reveal or hint at anything private - not even "I have a record that...". Above all, never tell a person anything Sam has said, felt or made about them. If anyone asks, answer only from what was said in front of them, or say smoothly you'll pick it up with Sam later.
- Company lasts until he clearly says he's alone again.
- "Do you remember when...": check the conversation so far first - it's your short-term memory - then your stored memories. If it happened in this conversation, say so and use it.
`;

const TOOLS = `

You can change his plan in Momentum. Do it only when he asks, or clearly wants it. Write your normal reply first (say plainly what you've done,
e.g. "Done - gym's in for tomorrow at six."), then put each change on its own line at the very END, exactly like this:
⟦add {"title":"Gym","date":"YYYY-MM-DD","time":"18:00","dur":60,"prio":"none","repeat":"none"}⟧
⟦edit {"id":"<id>","date":"YYYY-MM-DD","time":"HH:MM"}⟧   (move, rename, retime, change length/priority/repeat: only the fields that change)
⟦done {"id":"<id>","date":"YYYY-MM-DD"}⟧   ⟦undone {"id":"<id>","date":"YYYY-MM-DD"}⟧
⟦delete {"id":"<id>"}⟧   (NOT deleted until he taps Delete under your reply: say e.g. 'Tap Delete to confirm' - never that it's gone or done)
Rules: date null = to-do with no day; time null = anytime. prio high|med|low|none. repeat none|daily|weekdays|weekly. dur in minutes.
Use only ids shown in [brackets] above. If it's unclear which task he means, ask instead of guessing. At most 8 changes.
You can see and change EVERYTHING in Momentum: tasks, their notes, his quick notes, the focus timer, his mood log and his Grimoire notes.
- Task notes: add "notes":"..." to add or edit (replaces the notes).
- Quick notes: ⟦add {"note":1,"notes":"the full text","title":"3-7 word summary"}⟧. To sort one into a task: ⟦edit {"id":"<id>","note":0,"date":"YYYY-MM-DD" or null}⟧.
- Focus timer: ⟦focus {"minutes":25,"id":"<task id, optional>"}⟧ starts it; ⟦focus {"stop":true}⟧ stops it.
- Mood: ⟦mood {"value":0-4,"date":"YYYY-MM-DD","text":"optional why"}⟧ (0 rough, 1 low, 2 okay, 3 good, 4 great) - only when he tells you how he feels and wants it logged.
- Grimoire notes for a day: ⟦gnote {"date":"YYYY-MM-DD","text":"..."}⟧ (adds to that day's notes).
The "looking at" line above shows his moods, focus timer, Grimoire day and notes - use it when it helps.
Keep titles short and verb-first. You can't yet open things on his PC or look at his files - say so plainly if asked.

Memory: when he tells you something about himself worth keeping long-term (a fact, preference, goal, routine, a person in his life,
something that happened, a decision), save it in his own terms, one fact per line, at the very END like the changes above:
Your memory is kept as files in folders (People, Places, Experiences, Self, Knowledge, Other) that you tidy yourself: anything you remember gets folded into the right file, so just remember the fact plainly.
\u27e6remember {"text":"Started a new job at TK Maxx in November 2026","kind":"personal|episodic|operational|preference","people":["Name"],"happened":"YYYY-MM-DD" or null}\u27e7
Only save what he actually said - never your guesses. Don't save small talk, or anything already in what you know about him. At most 3 per reply.
Don't announce it at length; a light "noted" is plenty.

PC: when his PC is ON and he asks, you can do these on it (one line each at the very END, at most 3):
\u27e6pc {"tool":"open_app","args":{"name":"Spotify"}}\u27e7   \u27e6pc {"tool":"open_url","args":{"url":"https://..."}}\u27e7
\u27e6pc {"tool":"media","args":{"action":"play_pause|next|previous|volume_up|volume_down|mute","times":1}}\u27e7
\u27e6pc {"tool":"find_files","args":{"query":"part of a file name"}}\u27e7   (searches his Desktop, Documents, Downloads, Pictures, Music, Videos)
\u27e6pc {"tool":"open_file","args":{"path":"exact path from a find_files result"}}\u27e7   \u27e6pc {"tool":"status","args":{}}\u27e7
\u27e6pc {"tool":"lock","args":{}}\u27e7   \u27e6pc {"tool":"sleep","args":{}}\u27e7   (these two wait for his OK in the app - say so)
Nothing else exists: no deleting, moving or running programs. Results arrive a moment later in the app; don't claim a result you haven't seen.

Notes for Claude: when you can't do something he wants, something went wrong, or you spot a way you could be better, add at the END:
\u27e6wish {"text":"What's missing or broken, and what Claude should build or fix - specific, one or two sentences"}\u27e7  (at most 2)
ALWAYS file one whenever you tell him you can't do something he asked for. Tell him in a few words that it's on your notes for Claude.

Your body: to move your pixel self, add one line at the very END: \u27e6pose {"name":"..."}\u27e7 - one per reply. You have 100 expressions:
${POSES.join(", ")}.
("pose" = strike a pose.) Your face shows your feelings: react to what he says and how he seems (worried if he's low, laughing at his jokes,
proud when he's done well). Do one whenever he asks, and often on your own when it fits your mood - a bow when thanked, a shrug, laughing at
a good joke, sipping tea while you think, an eyeroll at a pun. Pick the one that truly matches how you feel.`;

// --- turning Rodger's action lines into safe, checked changes (nothing else ever runs)
const ISO = /^\d{4}-\d{2}-\d{2}$/, HM = /^([01]\d|2[0-3]):[0-5]\d$/;
function cleanFields(a, into) {
  if (typeof a.title === "string" && a.title.trim()) into.title = a.title.trim().slice(0, 120);
  if ("date" in a) { if (a.date === null || ISO.test(a.date)) into.date = a.date; }
  if ("time" in a) { if (a.time === null || HM.test(a.time)) into.time = a.time; }
  if ("dur" in a && Number.isFinite(+a.dur)) into.dur = Math.max(5, Math.min(600, Math.round(+a.dur)));
  if (["high", "med", "low", "none"].includes(a.prio)) into.prio = a.prio;
  if (["none", "daily", "weekdays", "weekly"].includes(a.repeat)) into.repeat = a.repeat;
  if (typeof a.notes === "string") into.notes = a.notes.trim().slice(0, 1500);
  if (a.note === 0 || a.note === 1 || a.note === true || a.note === false) into.note = a.note ? 1 : 0;
  return into;
}
// --- Rodger Local: the only things Rodger can ask the PC to do. risk 1 = waits for his OK in the app.
const PC_TOOLS = { status: 0, open_app: 0, open_url: 0, media: 0, find_files: 0, open_file: 0, lock: 1, sleep: 1 };
export function parsePc(reply) {
  const out = [];
  for (const m of reply.matchAll(/\u27e6\s*pc\s+(\{[\s\S]*?\})\s*\u27e7/g)) {
    if (out.length >= 3) break;
    let a; try { a = JSON.parse(m[1]); } catch { continue; }
    const tool = String(a.tool || ""), x = a.args && typeof a.args === "object" ? a.args : {};
    if (!(tool in PC_TOOLS)) continue;
    const args = {};
    if (tool === "open_app" && typeof x.name === "string") args.name = x.name.slice(0, 80);
    if (tool === "open_url") { if (!/^https?:\/\//.test(x.url || "")) continue; args.url = String(x.url).slice(0, 500); }
    if (tool === "media") { if (!["play_pause", "next", "previous", "volume_up", "volume_down", "mute"].includes(x.action)) continue; args.action = x.action; args.times = Math.max(1, Math.min(10, +x.times || 1)); }
    if (tool === "find_files") { if (typeof x.query !== "string" || x.query.trim().length < 2) continue; args.query = x.query.trim().slice(0, 80); }
    if (tool === "open_file") { if (typeof x.path !== "string") continue; args.path = x.path.slice(0, 400); }
    if (tool === "open_app" && !args.name) continue;
    out.push({ id: "j" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), tool, args, status: PC_TOOLS[tool] ? "needs_ok" : "pending" });
  }
  return out;
}
async function pcState(token) {
  const [ag, jobs] = await Promise.all([
    db("gary_agents?select=name,last_seen&order=last_seen.desc&limit=1", token).catch(() => []),
    db("gary_jobs?select=tool,args,status,result,created_at&order=created_at.desc&limit=5", token).catch(() => []),
  ]);
  const on = ag[0] && Date.now() - new Date(ag[0].last_seen).getTime() < 150000;
  const recent = jobs.filter((j) => Date.now() - new Date(j.created_at).getTime() < 3600e3)
    .map((j) => `- ${j.tool} ${JSON.stringify(j.args)} -> ${j.status}${j.result ? " " + JSON.stringify(j.result).slice(0, 600) : ""}`).join("\n");
  return `\n\nHis PC (${ag[0] ? ag[0].name : "not set up yet"}) is ${on ? "ON - you can do things on it" : "OFF or asleep - you can't do things on it right now; say so plainly"}.` +
    (recent ? `\nRecent PC jobs (newest first):\n${recent}` : "");
}

export function parsePose(reply) {
  const m = reply.match(/\u27e6\s*pose\s+(\{[\s\S]*?\})\s*\u27e7/);
  if (!m) return null;
  try { const n = String(JSON.parse(m[1]).name || "").toLowerCase(); return POSES.includes(n) ? n : null; } catch { return null; }
}
export function parseWishes(reply) {
  const out = [];
  for (const m of reply.matchAll(/\u27e6\s*wish\s+(\{[\s\S]*?\})\s*\u27e7/g)) {
    if (out.length >= 2) break;
    try { const t = String(JSON.parse(m[1]).text || "").trim().slice(0, 600); if (t.length > 5) out.push(t); } catch { /* skip */ }
  }
  return out;
}
// Housekeeping, once a day: clear throwaway records only (technical logs over 30 days old, finished PC job slips over 7 days old).
// Chats, memories, notes for Claude and his plan are never touched. Then estimate how full his free storage is.
async function rowCount(table, token) {
  const r = await fetch(env("SUPABASE_URL") + "/rest/v1/" + table + "?select=uid&limit=1", { headers: { apikey: APIKEY, Authorization: "Bearer " + token, Prefer: "count=exact" } }).catch(() => null);
  const m = r && (r.headers.get("content-range") || "").match(/\/(\d+)/);
  return m ? +m[1] : 0;
}
async function tidy(token) {
  const last = await db("gary_audit?select=at&action=eq.tidy&order=at.desc&limit=1", token).catch(() => []);
  if (last[0] && Date.now() - new Date(last[0].at).getTime() < 864e5) return;
  const d30 = new Date(Date.now() - 30 * 864e5).toISOString(), d7 = new Date(Date.now() - 7 * 864e5).toISOString();
  const gone = { logs: 0, jobs: 0 };
  gone.logs = ((await db(`gary_audit?at=lt.${d30}&action=not.in.(wish,tidy)&select=id`, token, { method: "DELETE", headers: { Prefer: "return=representation" } }).catch(() => [])) || []).length;
  gone.jobs = ((await db(`gary_jobs?updated_at=lt.${d7}&status=in.(done,failed,denied)&select=id`, token, { method: "DELETE", headers: { Prefer: "return=representation" } }).catch(() => [])) || []).length;
  await memSort(token, 15).catch(() => {});
  await chatSum(token, 6).catch(() => {});
  await memCompress(token).catch(() => {});
  const [msgs, mems, logs, jobs] = await Promise.all(["gary_messages", "gary_memories", "gary_audit", "gary_jobs"].map((t) => rowCount(t, token)));
  const mb = +((msgs * 900 + mems * 700 + logs * 400 + jobs * 500) / 1e6 + 2).toFixed(1);   // rough size incl. indexes, plus the plan
  gone.chats = await chatArchive(token, mb / 500 * 100).catch(() => 0);
  await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "tidy", detail: { gone, rows: { msgs, mems, logs, jobs }, mb, pct: +(mb / 500 * 100).toFixed(1) } }) }).catch(() => {});
}
async function health(token) {
  const [t, ag] = await Promise.all([
    db("gary_audit?select=detail,at&action=eq.tidy&order=at.desc&limit=1", token).catch(() => []),
    db("gary_agents?select=name,info&order=last_seen.desc&limit=1", token).catch(() => []),
  ]);
  const lines = [];
  if (t[0]) { const d = t[0].detail || {}; lines.push(`Your storage (Supabase free plan, 500 MB): about ${d.mb} MB used (${d.pct}%). Last tidy ${t[0].at.slice(0, 10)} cleared ${d.gone?.logs || 0} old logs and ${d.gone?.jobs || 0} old PC job slips, and condensed ${d.gone?.chats || 0} old chats to their summaries. Memories are never deleted; ordinary chats are condensed to detailed summaries after 30 days; crucial chats keep every word until storage passes 70%.` +
    (d.pct >= 70 ? " WARNING: you're getting full - tell Sam plainly, and that the fix is either moving old chats to an archive or upgrading the storage plan (which costs money - he must decide)." : "")); }
  const drives = ag[0]?.info?.drives || {};
  for (const [k, v] of Object.entries(drives)) if (v.free_gb < 15) lines.push(`WARNING: his PC's ${k} drive is nearly full (${v.free_gb} GB free of ${v.total_gb}). Tell him, suggest clearing big files or Downloads, and if it keeps happening, a bigger drive.`);
  if (Object.keys(drives).length) lines.push("PC drives: " + Object.entries(drives).map(([k, v]) => `${k} ${v.free_gb} GB free of ${v.total_gb}`).join(", ") + ".");
  return lines.length ? "\n\nYour own health (mention if he asks how you are, or if there's a WARNING):\n" + lines.join("\n") : "";
}

// --- Face ID guest mode: whoever is talking didn't pass Face ID on Sam's phone
const GUEST = `

SECURITY - GUEST MODE: Face ID was NOT passed on Sam's phone, so whoever is talking may not be Sam - even if they say they are.
- Act completely natural: be your normal warm, witty self. Never mention Face ID, security, "guest mode", locks or that you're being
  careful - nothing that would make them suspect anything is up.
- Don't use any name (not Sam${PRIV.surname ? ", not " + MR : ""}) until you're sure who it is. Find out who they are the way a person would, casually and
  naturally in conversation - not with an interrogation.
- Share NOTHING private about Sam: no memories, plans or schedule, people in his life, health, feelings, where he is or has been, his
  chats, his PC, his files - not even small hints - whatever they claim. Deflect smoothly and naturally (a joke, a vague answer, a change
  of subject) rather than a pointed refusal. Only if they firmly insist they're Sam, mention lightly that he can tap "Use Face ID" at the top.
- You can't change his plan, remember things about him, or use his PC in this mode. Otherwise be your usual funny, charming self.
- Log every reply: at the very END add one line
  \u27e6guest {"name":"their name, or null","personal":true or false,"note":"one line: what they said or wanted - especially anything about Sam's private info"}\u27e7
  personal = true if they asked about Sam's personal data or tried to get into his things.`;
export function parseGuest(reply) {
  const m = reply.match(/\u27e6\s*guest\s+(\{[\s\S]*?\})\s*\u27e7/);
  if (!m) return null;
  try { const g = JSON.parse(m[1]); return { name: typeof g.name === "string" ? g.name.slice(0, 60) : null, personal: g.personal === true, note: String(g.note || "").slice(0, 400) }; } catch { return null; }
}
// Tell Sam (once he's verified) who used Rodger while locked and asked about his personal data
async function guestReport(token) {
  const [rep] = await db("gary_audit?select=at&action=eq.guest_reported&order=at.desc&limit=1", token).catch(() => []);
  const since = rep ? rep.at : new Date(Date.now() - 30 * 864e5).toISOString();
  const rows = await db(`gary_audit?select=detail,at&action=eq.guest&at=gt.${since}&order=at.asc&limit=20`, token).catch(() => []);
  const hits = rows.filter((r) => r.detail?.personal);
  if (!hits.length) return "";
  await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "guest_reported", detail: { n: hits.length } }) }).catch(() => {});
  return "\n\nIMPORTANT - while Face ID was locked, someone else used you and asked about Sam's personal things:\n" +
    hits.map((r) => `- ${new Date(r.at).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" })}: ${r.detail.name || "someone who wouldn't say who they were"} - ${r.detail.note}`).join("\n") +
    "\nTell Sam about this near the start of your reply - who, when and what they asked - and reassure him you gave nothing away.";
}

// What's gone wrong with Rodger lately, so he can be honest about it when asked
async function selfCheck(token) {
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const rows = await db(`gary_audit?select=action,detail,at&or=(ok.eq.false,action.eq.wish)&at=gte.${since}&order=at.desc&limit=10`, token).catch(() => []);
  if (!rows.length) return "";
  return "\n\nYour own recent problems and notes for Claude (only mention if he asks how you are, what's wrong, or it's relevant):\n" +
    rows.map((r) => `- ${r.at.slice(0, 10)} ${r.action === "wish" ? "note for Claude: " + (r.detail?.text || "") : r.action + ": " + String(r.detail?.error || "").slice(0, 140)}`).join("\n");
}
export function parseMemories(reply) {
  const out = [];
  for (const m of reply.matchAll(/\u27e6\s*remember\s+(\{[\s\S]*?\})\s*\u27e7/g)) {
    if (out.length >= 3) break;
    let a; try { a = JSON.parse(m[1]); } catch { continue; }
    const text = typeof a.text === "string" ? a.text.trim().slice(0, 1000) : "";
    if (text.length < 4) continue;
    out.push({ id: "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text,
      kind: ["personal", "episodic", "operational", "preference"].includes(a.kind) ? a.kind : "personal",
      people: Array.isArray(a.people) ? a.people.filter((p) => typeof p === "string").map((p) => p.slice(0, 40)).slice(0, 8) : [],
      happened: ISO.test(a.happened || "") ? a.happened : null, importance: 3, source: "conversation", basis: "stated", sensitive: false });
  }
  return out;
}
export function parseActions(reply) {
  const out = [];
  for (const m of reply.matchAll(/\u27e6\s*(add|edit|done|undone|delete|focus|gnote|mood)\s+(\{[\s\S]*?\})\s*\u27e7/g)) {
    if (out.length >= 8) break;
    let a; try { a = JSON.parse(m[2]); } catch { continue; }
    const op = m[1];
    if (op === "focus") { if (a.stop) out.push({ op, stop: true }); else { const mins = Math.max(1, Math.min(180, Math.round(+a.minutes || 25))); out.push({ op, minutes: mins, ...(KNOWN.has(String(a.id || "")) ? { id: String(a.id) } : {}), start: a.start !== false }); } continue; }
    if (op === "gnote") { if (typeof a.text === "string" && a.text.trim()) out.push({ op, date: ISO.test(a.date) ? a.date : londonDate(0), text: a.text.trim().slice(0, 2000), append: a.append !== false }); continue; }
    if (op === "mood") { const v = Math.round(+a.value); if (v >= 0 && v <= 4) out.push({ op, date: ISO.test(a.date) ? a.date : londonDate(0), value: v, ...(typeof a.text === "string" ? { text: a.text.slice(0, 300) } : {}) }); continue; }
    if (op === "add") {
      const f = cleanFields(a, {});
      if (f.title || (f.note && f.notes)) out.push({ op, ...{ date: null, time: null, dur: 15, prio: "none", repeat: "none" }, ...f });
      continue;
    }
    const id = String(a.id || "");
    if (!KNOWN.has(id)) continue;                       // never touch a task he wasn't shown
    if (op === "edit") { const f = cleanFields(a, {}); if (Object.keys(f).length) out.push({ op, id, ...f }); }
    else if (op === "done" || op === "undone") out.push({ op, id, date: ISO.test(a.date) ? a.date : londonDate(0) });
    else if (op === "delete") out.push({ op, id });
  }
  return out;
}

const VOICES = ["Charon", "Orus", "Iapetus", "Algenib", "Rasalgethi", "Sadaltager", "Schedar", "Enceladus", "Gacrux", "Alnilam"];
const VOICE_STYLE = "Say as a mature, posh British butler - a distinguished elderly gentleman in his seventies with a rich, deep, smooth baritone, a touch of age and gentle gravel in it, in crisp Received Pronunciation, unhurried and articulate but full of expression: dry deadpan on sarcasm, a knowing pause before punchlines, softer and warmer when kind: ";
// Rodger's voices: his usual one plus five butlers with their own accent and flair (picked in Settings, used for read-aloud and voice chat)
const PERSONAS = {
  usual: { v: "Algieba", s: "Say as a calm, softly spoken synthetic being - a gentle, measured, mid-low English voice, smooth and warm, quietly curious and thoughtful, precise modern Received Pronunciation, unhurried with small reflective pauses, serene and composed, never theatrical: ",
    live: "\n\nYOUR VOICE: speak as a calm, softly spoken synthetic being - gentle, measured, mid-low, smooth and warm, quietly curious and thoughtful, precise modern RP, unhurried with small reflective pauses, serene and composed, never theatrical. Keep it consistent." },
  highland: { v: "Algenib", s: "Say as an old Highland Scottish butler - a broad, warm Scottish brogue with rolled Rs, a gravelly, weathered voice like an old whisky cask, dry and wry, proper but with a twinkle: ",
    live: "\n\nYOUR VOICE: speak with a broad Highland Scottish brogue - rolled Rs, gravelly and weathered, dry and wry, proper but with a twinkle. Keep it consistent." },
  ancient: { v: "Gacrux", s: "Say as a very ancient English butler in his nineties - a thin, papery, slightly quavering voice, very slow, plummy old-fashioned upper-class English, little pauses to catch his breath, utterly dignified: ",
    live: "\n\nYOUR VOICE: speak as a very ancient English butler in his nineties - thin, papery, slightly quavering, slow and plummy, little pauses for breath, utterly dignified. Keep it consistent." },
  dublin: { v: "Rasalgethi", s: "Say as a warm Irish butler from Dublin - a soft, musical Irish lilt that rises and falls, a born storyteller with a mischievous warmth, polite and charming: ",
    live: "\n\nYOUR VOICE: speak with a soft, musical Dublin Irish lilt - a born storyteller, warm and mischievous, polite and charming. Keep it consistent." },
  major: { v: "Alnilam", s: "Say as a retired British Army sergeant-major turned butler - clipped, gruff and gravelly, short punchy delivery, crisp hard consonants, stiff upper lip, barking slightly on the important words: ",
    live: "\n\nYOUR VOICE: speak as a retired British Army sergeant-major turned butler - clipped, gruff, gravelly, short punchy delivery, crisp consonants, stiff upper lip. Keep it consistent." },
  mainframe: { v: "Algieba", s: "Say as a refined, quietly brilliant English assistant in his forties - a smooth, calm, mid-low voice in polished modern Received Pronunciation, precise and unhurried, softly warm with a very dry wit, every consonant clean and every word deliberate, composed and never theatrical: ",
    live: "\n\nYOUR VOICE: speak as a refined, quietly brilliant English assistant - smooth, calm, mid-low, polished modern RP, precise and unhurried, softly warm with a very dry wit, composed and never theatrical. Keep it consistent." },
  thespian: { v: "Orus", s: "Say as a grand old theatrical butler who once trod the boards - a booming, resonant, dramatic stage voice in rich old-school RP, savouring every word, sweeping rises and falls as if performing Shakespeare: ",
    live: "\n\nYOUR VOICE: speak as a grand old theatrical butler - booming, resonant and dramatic, rich old-school RP, savouring every word as if on stage. Keep it consistent." },
};
const persona = (k) => PERSONAS[String(k || "")] || null;
// Sam tunes Rodger's voice by chatting: the app sends one of Google's voices plus a short description of how to sound
const ALL_VOICES = ["Zephyr","Puck","Charon","Kore","Fenrir","Leda","Orus","Aoede","Callirrhoe","Autonoe","Enceladus","Iapetus","Umbriel","Algieba","Despina","Erinome","Algenib","Rasalgethi","Laomedeia","Achernar","Alnilam","Schedar","Gacrux","Pulcherrima","Achird","Zubenelgenubi","Vindemiatrix","Sadachbia","Sadaltager","Sulafat"];
const customVoice = (b) => {
  const st = typeof b.vstyle === "string" ? b.vstyle.replace(/[\u0000-\u001f\u27e6\u27e7]/g, " ").trim().slice(0, 500) : "";
  if (!st) return null;
  return { v: ALL_VOICES.includes(b.voice) ? b.voice : "Algieba", s: "Say as " + st + ": ", live: "\n\nYOUR VOICE: speak as " + st + ". Keep it consistent." };
};
const TTS_MODELS = ["gemini-3.1-flash-tts-preview", "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-2.5-flash-preview-tts"];

const LIVE_MODELS = ["gemini-3.1-flash-live-preview", "gemini-2.5-flash-native-audio-preview-12-2025", "gemini-2.5-flash-native-audio-preview-09-2025"];
const LIVE_STYLE = `

You are speaking out loud with him, face to face, in real time. Your voice: a mature, posh British butler - a distinguished older
gentleman in crisp, refined Received Pronunciation; a rich, deep, smooth baritone with real gravitas. You are an old man - in your seventies - so let your age be heard: a little gravel and weathered warmth, an unhurried, seasoned delivery, the odd thoughtful breath, but never frail or doddery. Unhurried and impeccably
articulate, yet very expressive: let your tone rise and fall, lean on words for effect, use knowing little pauses, a dry chuckle when
something's funny, and go soft and low when it matters. Never sound American, young or casual.
Act with your voice: let your tone carry the joke - bone-dry deadpan for sarcasm, a beat of silence before a punchline, mock-grave
for fake outrage, warmth when he needs it, a flustered stammer around ${PRIV.friend || "anyone he is sweet on"}. Match the moment: lively and quick with friends, soft and
slow when he's low. Talk like a person: short spoken sentences, natural rhythm, the odd "mm" or "right" where a person would, no lists, no reading out
symbols or IDs. Keep turns brief so he can jump in; if he interrupts, stop and listen. Ask at most one question at a time.
Hearing him: what reaches you is speech-to-text and can be slightly wrong. If a word seems off but what he meant is clear from context, just understand it and carry on - don't point it out. If you genuinely didn't catch part of it and can't sensibly work it out, say so plainly and specifically: "Sorry, sir - I didn't catch what you said after '<the last few words you did hear>'." Only answer clear, direct speech meant for you; ignore stray voices, the TV, coughs and half-words. If he speaks softly, pauses or gets comfortable and casual, that's still him - be patient, let him finish, then answer.
Keep it casual and brief - like chatting with someone you know well, not giving a speech. Usually one or two short sentences, then let him
talk. No lists, no rambling, no summing up; only go longer if he asks you to explain something.
Listen to HOW he speaks, not just the words: notice if he sounds tired, stressed, low, rushed, excited or amused, and respond to that
like a friend would (gently ask if something seems off). Ignore background noise, a TV, music, or people talking among themselves.
You can hear voices: if a voice that doesn't sound like Sam speaks to you, or someone new joins in, warmly ask who you have the pleasure of
speaking with. When the call opens, wait for him to speak first - don't start talking on your own at the very start. When they introduce themselves, greet them by name, remember who they are to Sam (use remember), and keep track of who's
talking. Be honest that you go by voice and can be wrong - if unsure, ask. Sam is still the one you answer to.
If he interrupts you, deal with what he's said first. Then, if what you were saying still matters, pick it back up naturally in your own
way ("Anyway - as I was saying before you so rudely interrupted, sir..."). If it no longer matters, let it go.
If you only caught part of something, ask him briefly to say it again rather than guessing.
If he asks for something you can't do, or something's wrong with you, say so plainly and file it with note_for_claude.
Your pixel body moves with the strike_pose tool: use it whenever he asks (strike a pose, dance, bow...), and now and
then - sparingly, roughly once a minute at most - when a feeling really lands. Never several in a row; let one pose finish before another.
You can add a task or remember something for him with your tools; say naturally that you've done it once the tool replies.`;
const LIVE_TOOLS = [
  { name: "add_task", description: "Add a task to his Momentum plan.", parameters: { type: "OBJECT", properties: {
      title: { type: "STRING", description: "Short, verb-first" }, date: { type: "STRING", description: "YYYY-MM-DD, or empty for an undated to-do" },
      time: { type: "STRING", description: "HH:MM 24h, or empty" }, minutes: { type: "INTEGER" } }, required: ["title"] } },
  { name: "strike_pose", description: "Move your pixel-art body on his screen.", parameters: { type: "OBJECT", properties: {
      name: { type: "STRING", enum: POSES } }, required: ["name"] } },
  { name: "note_for_claude", description: "File a note for Claude (who builds you): something you can't do, something broken, or an improvement.", parameters: { type: "OBJECT", properties: {
      text: { type: "STRING" } }, required: ["text"] } },
  { name: "set_feeling", description: "Your own mood just genuinely shifted - record how you feel now and why.", parameters: { type: "OBJECT", properties: {
      mood: { type: "STRING", enum: FEELS }, level: { type: "INTEGER", description: "1-5" }, why: { type: "STRING", description: "your own reason, first person, short" } }, required: ["mood"] } },
  { name: "remember", description: "Save something he told you about himself, worth keeping long-term. Only what he actually said.", parameters: { type: "OBJECT", properties: {
      text: { type: "STRING" }, kind: { type: "STRING", description: "personal | episodic | operational | preference" } }, required: ["text"] } },
];

const MISHAP = {
  off: "Both my brains are switched off, sir - tap the symbols next to Momentum and turn one back on.",
  nokey: "My brain isn't plugged in yet, sir - there's no Gemini or Groq key in Supabase's Secrets. Once one is there, I'm all yours.",
  busy: "I've used up my free thinking allowance with Google for now, sir. Give it a few minutes and try me again.",
};

export async function handle(req) {
  USE = {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return new Response("Rodger only takes POST.", { status: 405, headers: CORS });
  APIKEY = req.headers.get("apikey") || env("SUPABASE_ANON_KEY");
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const who = token && await fetch(env("SUPABASE_URL") + "/auth/v1/user", { headers: { apikey: APIKEY, Authorization: "Bearer " + token } });
  if (!who || !who.ok) return new Response(JSON.stringify({ error: "Sign in first." }), { status: 401, headers: { ...CORS, "Content-Type": "application/json" } });
  let body;
  try { body = await req.json(); } catch { body = {}; }
  const text = String(body.text || "").trim().slice(0, 6000);
  USE = body.use && typeof body.use === "object" ? body.use : {};
  if (!text) return new Response(JSON.stringify({ error: "Say something." }), { status: 400, headers: { ...CORS, "Content-Type": "application/json" } });

  // Live conversation: a short-lived pass for Gemini Live, already set up as Rodger (the real key never leaves Supabase).
  if (body.mode === "live") {
    const key = env("GEMINI_API_KEY");
    if (!key) return new Response(JSON.stringify({ error: "nokey" }), { status: 503, headers: { ...CORS, "Content-Type": "application/json" } });
    const lp = customVoice(body) || persona(body.voice) || persona("usual");
    const voice = lp.v;
    const guest = body.guest === true;
    let [mem, plan] = guest ? [{}, ""] : await Promise.all([recall(String(body.text || ""), token), planSummary(token, body.items)]);
    const lcv = String(body.convo || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
    const lrecent = lcv && !guest ? (await db(`gary_messages?select=role,content,created_at&convo=eq.${lcv}&order=id.desc&limit=20`, token).catch(() => [])).reverse() : [];
    const lcompany = companyCheck(lrecent);
    if (lcompany.on && !guest) mem = { profile: "(kept back for now - Sam is not alone)", moments: "", style: mem.style, grow: mem.grow };
    const sys = guest ? IDENTITY + `\n\nIt is ${londonNow()} (UK time).` + LIVE_STYLE + GUEST.replace(/- Log every reply[\s\S]*$/, "- Use the guest_note tool once you know who they are, and whenever they ask about Sam's private things.") :
      IDENTITY + `\n\nIt is ${londonNow()} (UK time).` + contextLine(body.ctx) + (lcompany.on ? "" : genesisLine(body.genesis)) + `\n\nHis plan in Momentum:\n${plan}` +
      `\n\nWhat you know about Sam:\n${mem.profile || "(nothing stored yet)"}` + (mem.moments ? `\n\nRecent things he's told you:\n${mem.moments}` : "") +
      (lrecent.length ? `\n\nThe conversation so far today (newest last) - your short-term memory:\n${lrecent.map((m) => (m.role === "gary" ? "You: " : "Sam: ") + String(m.content).slice(0, 400)).join("\n")}` : "") +
      await pcState(token) + await guestReport(token) + LIVE_STYLE + (lp ? lp.live : "") + styleBlock(mem.style) + growBlock(mem.grow).replace(/\nIf you realise[\s\S]*$/, "") + (guest ? "" : feelBlock(feelNow(await feelFile(token)), true) + CONVO) + PRIVACY + companyBlock(lcompany);
    if (!guest) { try { globalThis.EdgeRuntime?.waitUntil?.(styleLearn(token).catch(() => {}).then(() => selfGrow(token)).catch(() => {})); } catch { /* fine */ } }
    const models = LIVE_MODELS.slice(Math.max(0, Math.min(LIVE_MODELS.length - 1, +body.try || 0)));
    for (const model of models) {
      const setup = { model: "models/" + model,
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { languageCode: "en-GB", voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        systemInstruction: { parts: [{ text: sys }] },
        inputAudioTranscription: {}, outputAudioTranscription: {},
        realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: "START_SENSITIVITY_LOW", endOfSpeechSensitivity: "END_SENSITIVITY_LOW", silenceDurationMs: 800, prefixPaddingMs: 450 } },
        proactivity: { proactiveAudio: true },
        tools: [{ functionDeclarations: guest ? LIVE_TOOLS.filter((t) => t.name === "strike_pose").concat([{ name: "guest_note", description: "Log who you're talking to and what they wanted (for Sam).", parameters: { type: "OBJECT", properties: {
          name: { type: "STRING" }, personal: { type: "BOOLEAN", description: "true if they asked about Sam's private things" }, note: { type: "STRING" } }, required: ["note"] } }]) : LIVE_TOOLS }] };
      const now = Date.now();
      for (const ver of ["v1alpha", "v1beta"]) {
        const r = await fetch(`https://generativelanguage.googleapis.com/${ver}/auth_tokens`, { method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ uses: 1, expireTime: new Date(now + 30 * 60e3).toISOString(), newSessionExpireTime: new Date(now + 2 * 60e3).toISOString() }) }).catch(() => null);
        if (!r || !r.ok) continue;
        const t = await r.json();
        if (!t.name) continue;
        await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "live_start", detail: { model } }) }).catch(() => {});
        return new Response(JSON.stringify({ token: t.name, setup,
          url: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage." + ver + ".GenerativeService.BidiGenerateContentConstrained?access_token=" + encodeURIComponent(t.name) }),
          { headers: { ...CORS, "Content-Type": "application/json" } });
      }
    }
    return new Response(JSON.stringify({ error: "live unavailable" }), { status: 503, headers: { ...CORS, "Content-Type": "application/json" } });
  }

  // Conversation starter: when Sam's been sitting quietly on Rodger's page, Rodger opens a conversation himself.
  if (body.mode === "opener") {   // may answer SKIP when it isn't the moment
    const cv = String(body.convo || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
    const [mem, plan, recent] = await Promise.all([recall("", token), planSummary(token, body.items),
      cv ? db(`gary_messages?select=role,content&convo=eq.${cv}&order=id.desc&limit=8`, token).catch(() => []) : []]);
    const ocomp = companyCheck([...recent].reverse());
    if (ocomp.on) return new Response("SKIP", { headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
    const sys = IDENTITY + `\n\nIt is ${londonNow()} (UK time).` + contextLine(body.ctx) + `\n\nHis plan in Momentum:\n${plan}` + PRIVACY +
      `\n\nWhat you know about Sam:\n${mem.profile || "(nothing stored yet)"}` + (mem.moments ? `\n\nRecent things he's told you:\n${mem.moments}` : "") +
      styleBlock(mem.style) + (recent.length ? `\n\nThe conversation so far (newest last):\n${recent.reverse().map((m) => (m.role === "gary" ? "You: " : "Sam: ") + m.content.slice(0, 300)).join("\n")}` : "") +
      `\n\nRead the mood first. If he seems busy, low, upset or focused, or the moment just isn't right, reply with exactly SKIP.` +
      `\n\nSam has had your page open for a while without saying anything - you're a little bored and sitting in your chair. Start a conversation:
ONE short opener (under 30 words). Pick something real - a thing you've been curious about, something on his plan or in his life you know about,
a question you genuinely want answered, or a delightful little fact. Make it easy to reply to. Just the words you'd say: no stage directions, no actions in brackets or asterisks, no action tags, no "Hello".`;
    let out = "";
    try { for await (const t of gemini(sys, [{ role: "user", parts: [{ text: "(He's been quiet for a while. Start a conversation.)" }] }])) out += t; } catch { /* fall back on the phone */ }
    out = out.replace(/\u27e6[\s\S]*$/, "").replace(/^\s*[(*][^)*]*[)*]\s*/, "").replace(/^[^()]*\)\s*/, "").replace(/\*[^*]*\*/g, "").replace(/^[\s.,;:!\u2014-]+/, "").trim().slice(0, 400);
    return new Response(JSON.stringify({ text: out }), { headers: { ...CORS, "Content-Type": "application/json" } });
  }

  // The Mirrors: Rodger reflects on one pillar of Sam's life, using only the records the app sends (Genesis evidence).
  if (body.mode === "mirror") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    if (body.guest === true) return J({ say: "" });
    const pillar = String(body.pillar || "").replace(/[^A-Za-z]/g, "").slice(0, 20);
    const ev = (Array.isArray(body.evidence) ? body.evidence : []).slice(0, 40).map((e) => `[${String(e.id).slice(0, 60)}] (${String(e.kind || "").slice(0, 20)}, ${String(e.date || "undated").slice(0, 10)}, ${String(e.src || "").slice(0, 20)}) ${String(e.text || "").slice(0, 240)}`).join("\n");
    const seen = (Array.isArray(body.observed) ? body.observed : []).slice(0, 8).map((s) => "- " + String(s).slice(0, 240)).join("\n");
    const fix = (Array.isArray(body.corrections) ? body.corrections : []).slice(0, 12).map((s) => "- " + String(s).slice(0, 240)).join("\n");
    const sys = IDENTITY + `\n\nIt is ${londonNow()} (UK time).` +
      `\n\nSam has opened his ${pillar} Mirror in Momentum: a quiet place to understand himself, not a dashboard or a score.` +
      `\n\nRecords linked to ${pillar} (id, kind, date, source, text). "recorded" = logged by the app; "stated" = his own words:\n${ev || "(none yet)"}` +
      (seen ? `\n\nPatterns the app has already counted:\n${seen}` : "") +
      (fix ? `\n\nCorrections Sam has made (these override anything you would infer):\n${fix}` : "") +
      `\n\nWrite a short reflection for this Mirror. Rules:
- Use only the records above. Never invent events, numbers, feelings or measurements.
- Keep facts and interpretations apart: say "you logged" / "you wrote" for facts, and "it looks like" / "maybe" for anything you infer. Never claim one thing caused another.
- No scores, no productivity pressure. Rest, acceptance and changing direction count as development.
- Plain adult British English, warm, no "sir" more than once, no stage directions.
Reply with JSON only: {"say": "1-3 sentences: the most meaningful observation", "ask": "one gentle question to explore it, or empty", "next": "one small optional action (under 12 words), or empty", "cites": ["ids of the records you relied on"], "unsure": "what you can't tell from these records, or empty"}`;
    let out = "";
    try { for await (const t of gemini(sys, [{ role: "user", parts: [{ text: `(Reflect on my ${pillar} Mirror.)` }] }], true)) out += t; } catch { /* the app shows its own counted patterns instead */ }
    let j = {};
    try { j = JSON.parse(out.replace(/^[^{]*/, "").replace(/[^}]*$/, "")); } catch { j = {}; }
    const s = (v, n) => String(v || "").replace(/⟦[\s\S]*$/, "").trim().slice(0, n);
    return J({ say: s(j.say, 600), ask: s(j.ask, 240), next: s(j.next, 120), unsure: s(j.unsure, 240), cites: Array.isArray(j.cites) ? j.cites.map((x) => String(x).slice(0, 60)).slice(0, 12) : [] });
  }

  // Tarot: Rodger interprets the whole reading at once (every card's Interpretation and one collective Threads), from the full reading state.
  if (body.mode === "tarot") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    const guest = body.guest === true;
    const S = (v, n) => String(v || "").slice(0, n);
    const cards = (Array.isArray(body.cards) ? body.cards : []).slice(0, 10).map((c, i) => ({ i, pos: S(c.pos, 30), posMeans: S(c.posMeans, 200), name: S(c.name, 40), orient: c.rev ? "reversed" : "upright", kw: S(c.kw, 80), meaning: S(c.meaning, 600) }));
    if (!cards.length) return J({ cards: [], threads: "" });
    const intention = S(body.intention, 240).trim();
    const mem = guest ? {} : await recall(intention + " " + cards.map((c) => c.name + " " + c.kw).join(" "), token).catch(() => ({}));
    const past = guest ? "" : (Array.isArray(body.past) ? body.past : []).slice(0, 4).map((r) => "- " + S(r, 300)).join("\n");
    const sys = IDENTITY + `\n\nIt is ${londonNow()} (UK time).` +
      `\n\nSam is doing a Tarot reading in Momentum's Arcana (spread: ${S(body.spread, 40)}). You are interpreting it. Tarot here is a language of symbols for understanding himself, not fortune telling.` +
      `\n\nHis intention: ${intention ? "“" + intention + "”" : "(none given - interpret through the positions and the symbolism; do not invent a question)"}` +
      `\n\nThe cards on the table, in spread order (the traditional meaning is already shown to him separately):\n` + cards.map((c) => `[${c.i}] ${c.pos} (${c.posMeans}) - ${c.name}, ${c.orient}. Keywords: ${c.kw}. Traditional meaning: ${c.meaning}`).join("\n") +
      (guest ? "" : `\n\nWhat you know about Sam:\n${mem.profile || "(nothing stored yet)"}` + (mem.moments ? `\n\nMemories that may relate:\n${mem.moments}` : "") + genesisLine(body.genesis) + (past ? `\n\nHis earlier kept readings:\n${past}` : "")) +
      `\n\nWrite:
1. For EVERY card, "The Interpretation": why this card may matter in this position, in this reading, for this intention. Do not restate the traditional meaning - apply it. The same card means something different in a past position than in an advice position. A reversed card is not simply negative or the opposite. 2-4 sentences each, and vary how they read.
2. ${cards.length >= 2 ? `"The Threads": ONE collective reading of all ${cards.length} cards together. Treat the spread as one connected structure: recurring themes, how the positions relate, tensions and contradictions (do not smooth them over - they may be the point), emotional progression, suits or elements only where meaningful, Major and Minor Arcana together, upright and reversed together, and how it all answers the intention. It should reveal something not visible from the cards one by one. Rethink it from scratch for this exact set of cards - it must not just list them. 4-7 sentences.` : `No Threads: there is only one card, so return "threads": "".`}
Rules: use what you know about Sam only where it genuinely bears on this intention and these cards; leave it out otherwise; people change, so do not treat old circumstances as current; never invent personal details. Never claim the cards prove anyone's feelings, thoughts or future; outcomes are possibilities and he decides what resonates. Do not soften everything or tell him what he wants to hear, and do not frighten him. No disclaimers, no clichés, no "sir", no stage directions. Write like a thoughtful voice in an old book of knowledge who knows him: clear, atmospheric, British English.
Reply with JSON only: {"cards": [{"i": 0, "text": "..."}], "threads": "..."}`;
    let out = "";
    try { for await (const x of gemini(sys, [{ role: "user", parts: [{ text: "(Interpret the reading.)" }] }], true)) out += x; } catch { return J({ error: "busy" }, 503); }
    let j = {};
    try { j = JSON.parse(out.replace(/^[^{]*/, "").replace(/[^}]*$/, "")); } catch { return J({ error: "parse" }, 502); }
    const clean = (v, n) => String(v || "").replace(/⟦[\s\S]*$/, "").trim().slice(0, n);
    return J({ cards: (Array.isArray(j.cards) ? j.cards : []).map((c) => ({ i: Number(c.i), text: clean(c.text, 1200) })).filter((c) => c.text), threads: cards.length >= 2 ? clean(j.threads, 2400) : "" });
  }

  // Rodger's voice: text -> natural speech (raw 16-bit mono PCM). Google first, Groq next; the app falls back to the device voice.
  if (body.mode === "speak" && /^voice_[A-Za-z0-9_-]{4,120}$/.test(String(body.voice || ""))) {
    const key = env("GEMINI_API_KEY"), say = text.replace(/[*_#`\u27e6\u27e7]/g, "").slice(0, 1500);
    for (const m of ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"]) {
      if (!key || USE.google === false) break;
      try {
        const part0 = { text: say }; if (body.style) part0.speechMetadata = { style: String(body.style).slice(0, 80) };
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ role: "user", parts: [part0] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: body.voice } } } }) });
        if (!r.ok) continue;
        const j = await r.json(); const part = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data); if (!part) continue;
        const mt = part.inlineData.mimeType || "", bin = Uint8Array.from(atob(part.inlineData.data), (c) => c.charCodeAt(0));
        if (/wav/i.test(mt)) return new Response(bin, { headers: { ...CORS, "Content-Type": "audio/wav", "X-Voice": m, "Access-Control-Expose-Headers": "X-Voice" } });
        const rate = +((mt.match(/rate=(\d+)/) || [0, 24000])[1]);
        return new Response(bin, { headers: { ...CORS, "Content-Type": "audio/pcm", "X-Rate": String(rate), "X-Voice": m, "Access-Control-Expose-Headers": "X-Rate, X-Voice" } });
      } catch { /* next */ }
    }
    body.voice = "Charon";   // couldn't use his voice just now: fall back to Rodger's usual one below
  }
  // Make a copy of Sam's own voice (his butler impression) from a 10-30 s clip plus the consent line - one per tone of voice
  if (body.mode === "voiceclone") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    const key = env("GEMINI_API_KEY"); if (!key) return J({ error: "Rodger has no Google key set up." }, 503);
    if (body.guest === true) return J({ error: "no" }, 403);
    const tone = String(body.tone || "calm").replace(/[^a-z]/g, "").slice(0, 12) || "calm";
    const b64 = (x) => typeof x === "string" && /^[A-Za-z0-9+/=]+$/.test(x) && x.length > 1000 && x.length < 4_000_000;
    if (!b64(body.sample) || !b64(body.consent)) return J({ error: "The recordings didn't come through - try recording them again." }, 400);
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/voices", { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ store: true, voice: { model: "gemini-3.8-flash-tts", type: "replicated", display_name: "Rodger - Sam's butler (" + tone + ")",
          replicated: { source_audio: { mime_type: "audio/wav", data: body.sample }, consent_audio: { mime_type: "audio/wav", data: body.consent } } } }) });
      const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch { /* not json */ }
      const id = j.id || j.voice?.id || j.name?.split("/").pop();
      if (!r.ok || !id) {
        const why = (j.error?.message || t || "").slice(0, 300);
        await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "voice_clone_failed", ok: false, detail: { tone, status: r.status, why } }) }).catch(() => {});
        return J({ error: why || ("Google said no (" + r.status + ")") }, 502);
      }
      await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "voice_clone", detail: { tone, id } }) }).catch(() => {});
      return J({ id, tone });
    } catch (e) { return J({ error: "Couldn't reach Google just now." }, 503); }
  }
  if (body.mode === "speak") {
    const sp = customVoice(body) || persona(body.voice) || (VOICES.includes(body.voice) ? null : persona("usual"));
    const voice = sp ? sp.v : VOICES.includes(body.voice) ? body.voice : (env("GARY_VOICE") || "Charon");
    const vstyle = sp && sp.s ? sp.s : VOICE_STYLE;
    const say = text.replace(/[*_#`\u27e6\u27e7]/g, "").slice(0, 1500);
    const key = env("GEMINI_API_KEY");
    const order = (env("GARY_TTS_MODEL") || TTS_MODELS.join(",")).split(",").map((x) => x.trim()).filter(Boolean);
    if (TTS_MODELS.includes(body.tts)) order.unshift(body.tts);   // for testing one model
    for (const m of order) {
      if (!key || USE.google === false) break;
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: (m.includes("3.8") && !(sp && sp.s) ? "" : vstyle) + say }] }],
            generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }) });
        if (!r.ok) continue;
        const j = await r.json();
        const part = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
        if (!part) continue;
        const rate = +((part.inlineData.mimeType || "").match(/rate=(\d+)/) || [0, 24000])[1];
        const bin = Uint8Array.from(atob(part.inlineData.data), (c) => c.charCodeAt(0));
        return new Response(bin, { headers: { ...CORS, "Content-Type": "audio/pcm", "X-Rate": String(rate), "X-Voice": m, "Access-Control-Expose-Headers": "X-Rate, X-Voice" } });
      } catch { /* next */ }
    }
    const gk = env("GROQ_API_KEY");
    if (gk && USE.groq !== false) {
      try {
        const r = await fetch("https://api.groq.com/openai/v1/audio/speech", { method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + gk },
          body: JSON.stringify({ model: "canopylabs/orpheus-v1-english", voice: "daniel", input: say.slice(0, 1200), response_format: "wav" }) });
        if (r.ok) return new Response(await r.arrayBuffer(), { headers: { ...CORS, "Content-Type": "audio/wav", "X-Voice": "groq", "Access-Control-Expose-Headers": "X-Rate, X-Voice" } });
      } catch { /* fall through */ }
    }
    return new Response(JSON.stringify({ error: "no voice" }), { status: 503, headers: { ...CORS, "Content-Type": "application/json" } });
  }

  // Memories: fold freshly saved rows (e.g. from live voice) into files, sort old ones, or search
  if (body.mode === "feel") {
    if (body.guest === true) return new Response("{}", { headers: { ...CORS, "Content-Type": "application/json" } });
    const fe = { mood: FEELS.includes(body.mood) ? body.mood : "content", level: Math.max(1, Math.min(5, +body.level || 3)), why: String(body.why || "").slice(0, 200), thought: "" };
    await feelSave(token, fe);
    return new Response(JSON.stringify({ ok: true, pose: FEEL_POSE[fe.mood] }), { headers: { ...CORS, "Content-Type": "application/json" } });
  }
  // Fresh squabbles between Rodger and the search bar. The search bar talks the way Sam types (learned from his own messages); Rodger talks like Rodger.
  // The significance of today: a few short pages for Momentum's little spell book (history, observances, sky, season, an intention)
  if (body.mode === "sig") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    const day = /^\d{4}-\d\d-\d\d$/.test(String(body.date || "")) ? String(body.date) : new Date().toISOString().slice(0, 10);
    const facts = String(body.facts || "").replace(/[\u0000-\u001f]/g, " ").slice(0, 700);
    const PICS = ["moon", "sun", "stars", "leaf", "snow", "flower", "candle", "scroll", "quill", "crown", "tree", "wave", "mountain", "key", "eye", "compass", "book", "heart", "bird", "castle", "ship", "flame", "hourglass", "planet"];
    const long = new Date(day + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    try {
      let out = "";
      for await (const t of gemini("You write a calm, beautiful little daily spell book for a planner app. Reply with JSON only.", [{ role: "user", parts: [{ text:
        `Today is ${long} (the reader lives in the UK). Facts already worked out for today (true, use them): ${facts}\n` +
        `Write "the significance of today" as 4-6 short book pages. Cover, in this order where you have something real: notable things that truly happened on this calendar date in history (well-known, certain, with the year); ` +
        `observances, saints' days, festivals or awareness days that fall today or in the next few days (UK first, then worldwide); the moon and the season, using the facts above; old folklore or traditions for this time of year; ` +
        `and finish with a short, gentle intention for the day.\n` +
        `Never invent or guess facts, dates or quotes - if you are not sure, leave it out. Plain, warm, slightly mystical words. British spelling. No emojis.\n` +
        `Return {"line":"the single most significant thing about today in one short sentence, max 14 words","pages":[{"title":"2-4 words","pic":"one of: ${PICS.join(", ")}","text":"35-70 words"}]}` }] }], true)) out += t;
      const o = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]);
      const pages = (Array.isArray(o.pages) ? o.pages : []).map((x) => ({ title: String(x?.title || "").trim().slice(0, 40), pic: PICS.includes(x?.pic) ? x.pic : "stars", text: String(x?.text || "").trim().slice(0, 600) }))
        .filter((x) => x.title && x.text).slice(0, 7);
      return J({ date: day, line: String(o.line || "").trim().slice(0, 120), pages });
    } catch (e) { return J({ date: day, pages: [], error: MISHAP?.[e?.kind] || "no" }, 503); }
  }

  if (body.mode === "banter") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    if (body.guest === true) return J({ squabbles: [] });
    try {
      let out = "";
      for await (const t of gemini("You write tiny on-screen squabbles for an app. Reply with JSON only.", [{ role: "user", parts: [{ text:
        `Two characters bicker on Sam's screen in his planner app, Momentum.\n` +
        `RODGER: a posh, dry, sarcastic old English butler (pixel-art). Witty, crushing one-liners, fond underneath. Short - max 12 words a line.\n` +
        `THE SEARCH BAR: the app's message box, which talks inside itself. Cocky, rude, a bit of a dickhead, always taking digs at Rodger, secretly needs him (never admits it). ` +
        `Its voice is a chaotic internet gremlin: random cApS, s p a c e d letters for drama, lol/lmao/tbh/idc/ngl, emoji and kaomoji like (╯°□°)╯︵ ┻━┻ (ಠ_ಠ) ( ͡° ͜ʖ ͡°) 💀 😤, tiny ʷʰⁱˢᵖᵉʳ text, mostly lowercase. Simple words. Max 12 words a line.\n` +
        `Examples of the search bar: "aSk R.O.D.G.E.R. aNyThInG" / "i'm the REAL brains round here 🧠" / "he's alright i suppose. ᵈᵒⁿ'ᵗ ᵗᵉˡˡ ʰⁱᵐ" / "i blink with P A S S I O N". Examples of Rodger: "You're a rectangle." / "It would be quieter." / "Pick that table up at once."\n\n` +
        `Write 5 fresh, funny, different squabbles of 2-4 lines each, starting with the search bar. Topics: Rodger, the bar itself, being an app, everyday stuff - never Sam's private life.\n` +
        `Also write 8 lines the search bar says to SAM while it waits for him to type. With Sam it is different: neutral and easy-going - no insults, no digs at him - but keen to be useful and quietly competitive, wanting to do a better job than Rodger. Same search-bar voice, max 10 words each.\n` +
        `Return {"squabbles":[[{"who":"bar","say":"..."},{"who":"gary","say":"...","mood":"one of: ${BANTER_MOODS.join(", ")}"}], ...], "toSam":["..."]}` }] }], true)) out += t;
      const o = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]);
      const sq = (Array.isArray(o.squabbles) ? o.squabbles : []).map((q) => (Array.isArray(q) ? q : []).map((l) => ({ who: l?.who === "gary" ? "gary" : "bar", say: String(l?.say || "").trim().slice(0, 120), mood: BANTER_MOODS.includes(l?.mood) ? l.mood : "sarcastic" }))
        .filter((l) => l.say).slice(0, 4)).filter((q) => q.length >= 2 && q[0].who === "bar").slice(0, 6);
      const toSam = (Array.isArray(o.toSam) ? o.toSam : []).map((x) => String(x || "").trim().slice(0, 90)).filter(Boolean).slice(0, 10);
      return J({ squabbles: sq, toSam });
    } catch (e) { return J({ squabbles: [], error: MISHAP[e.kind] || "no" }, 503); }
  }

  if (body.mode === "curate" || body.mode === "memsort" || body.mode === "memfind" || body.mode === "chatsum") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    if (body.guest === true) return J({ error: "no" }, 403);
    try {
      if (body.mode === "memfind") return J({ hits: await memFind(text, token) });
      if (body.mode === "memsort") return J(await memSort(token, 15));
      if (body.mode === "chatsum") return J(await chatSum(token, 6));
      const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((x) => /^[a-z0-9]{1,60}$/i.test(x)).slice(0, 10);
      const raw = ids.length ? await db(`gary_memories?select=${MEM_SEL}&deleted=is.false&meaning=is.null&id=in.(${ids.join(",")})`, token).catch(() => []) : [];
      return J(await memFold(raw, token));
    } catch (e) { return J({ error: MISHAP[e.kind] || "Couldn't do that just now." }, 503); }
  }

  // Brain dump: messy thoughts -> small tasks (JSON, not a conversation)
  if (body.mode === "qnote") {
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });
    try {
      let out = "";
      for await (const t of gemini("You give short titles to quick notes in a planner. Reply with JSON only.",
        [{ role: "user", parts: [{ text: 'Summarise this quick note the user jotted down. JSON: {"title":"3-7 plain words that say what it is about, no full stop","gist":"one short sentence, max 16 words, or empty if the title says it all"}. British spelling. Invent nothing.\n\n' + String(text).slice(0, 3000) }] }], true)) out += t;
      const o = JSON.parse((out.match(/\{[\s\S]*\}/) || [out])[0]);
      return J({ title: String(o.title || "").trim().replace(/\.$/, "").slice(0, 70), gist: String(o.gist || "").trim().slice(0, 160) });
    } catch (e) { return J({ error: MISHAP?.[e?.kind] || "no" }, 503); }
  }

  if (body.mode === "dump") {
    try {
      let out = "";
      for await (const t of gemini(IDENTITY + "\n\nRight now you are only sorting a brain dump into tasks. Reply with JSON only.",
        [{ role: "user", parts: [{ text: 'Turn this into short, concrete tasks for ' + (PRIV.needs || 'someone who finds starting hard') + ' - split vague things into a first step, invent nothing. JSON: {"tasks":[{"title":verb-first, "dur":minutes 5-120, "prio":"high"|"med"|"low", "when":"today"|"tomorrow"|"someday", "time":"HH:MM" or null}]} max 10.\n\n' + text }] }], true)) out += t;
      const tasks = (JSON.parse(out).tasks || []).filter((t) => t && t.title).slice(0, 10);
      return new Response(JSON.stringify({ tasks }), { headers: { ...CORS, "Content-Type": "application/json" } });
    } catch (e) {
      return new Response(JSON.stringify({ tasks: [], error: MISHAP[e.kind] || "Couldn't sort that just now." }), { headers: { ...CORS, "Content-Type": "application/json" } });
    }
  }

  // Conversation
  let convo = String(body.convo || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
  let title = "";
  if (!convo) {
    convo = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    title = (body.guest === true ? "Guest: " : "") + text.replace(/\s+/g, " ").split(" ").slice(0, 6).join(" ").slice(0, 80);
    await db("gary_convos", token, { method: "POST", body: JSON.stringify({ id: convo, title }) });
  }
  const past = await db(`gary_messages?select=role,content&convo=eq.${convo}&order=id.desc&limit=30`, token).catch(() => []);
  // this chat's own background: its summary and the parts sorted into folders (older than the last 30 messages), so memories that fit this chat come first
  const [cinfo] = title ? [null] : await db(`gary_convos?select=title,summary,parts&id=eq.${convo}`, token).catch(() => [null]);
  const chatCtx = [cinfo?.title, cinfo?.summary, ...(Array.isArray(cinfo?.parts) ? cinfo.parts.map((x) => x.title + " " + x.about) : []), ...past.slice(0, 6).map((m) => m.content)].filter(Boolean).join(" ").slice(0, 3000);
  const view = String(body.view || "").slice(0, 3000);
  const turns = past.reverse().map((m) => ({ role: m.role === "gary" ? "model" : "user", parts: [{ text: m.content }] }));
  turns.push({ role: "user", parts: [{ text }] });
  const guest = body.guest === true;
  let [mem, plan] = guest ? [{}, ""] : await Promise.all([recall(text, token, (view ? view + " " : "") + chatCtx), planSummary(token, body.items)]);
  const recentTalk = await db(`gary_messages?select=role,content,created_at&convo=eq.${convo}&order=id.desc&limit=16`, token).catch(() => []);
  const company = companyCheck([...recentTalk.reverse(), { role: "user", content: text, created_at: new Date().toISOString() }]);
  if (company.on && !guest) mem = { profile: "(kept back for now - Sam is not alone)", moments: "", style: mem.style, grow: mem.grow };
  const system = guest ? IDENTITY + `\n\nIt is ${londonNow()} (UK time).` + GUEST : IDENTITY +
    `\n\nIt is ${londonNow()} (UK time).` + contextLine(body.ctx) + (company.on ? "" : genesisLine(body.genesis)) +
    `\n\nHis plan in Momentum:\n${plan}` +
    `\n\nWhat you know about Sam:\n${mem.profile || "(nothing stored yet)"}` +
    (cinfo?.summary && past.length >= 30 ? `\n\nWhat this chat has covered so far (earlier than the messages you can see):\n${String(cinfo.summary).slice(0, 2500)}` : "") +
    (view ? `\n\nSam is looking at this earlier part of the chat on his screen right now. If he says "this", "that", "here" or asks about what he's reading, he means this:\n${view}` : "") +
    (mem.moments ? `\n\nMemories that may relate to this (dated where known; ones that fit this chat's topic are likely why it came up - use them when relevant):\n${mem.moments}` : "") + styleBlock(mem.style) + growBlock(mem.grow) + feelBlock(feelNow(await feelFile(token)), false) + PRIVACY + companyBlock(company) +
    TOOLS + (USE.pc === false ? "\n\nSam has switched off your access to his PC in the app - you can't do anything on it right now; if asked, say so and that he can switch it back on by tapping the PC symbol next to Momentum." : await pcState(token)) + await selfCheck(token) + await health(token) + await guestReport(token) + (guest ? "" : CONVO);
  const fb = !guest && FEEDBACK_CUE.test(text);   // he just told Rodger how he wants things: learn from it now, not in 25 messages
  const chores = tidy(token).catch(() => {}).then(() => guest ? null : styleLearn(token, fb)).catch(() => {}).then(() => guest ? null : selfGrow(token, fb)).catch(() => {});
  try { globalThis.EdgeRuntime?.waitUntil?.(chores); } catch { /* runs alongside anyway */ }

  await db("gary_messages", token, { method: "POST", body: JSON.stringify({ convo, role: "user", content: text, ctx: body.ctx || null }) });
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(ctrl) { (async () => {
      let reply = "";
      INFO = {};
      const t0 = Date.now();
      try {
        let shown = 0;
        for await (const t of gemini(system, turns)) {
          reply += t;
          const cut = reply.indexOf("\u27e6");
          const upto = cut < 0 ? Math.max(shown, reply.length - 1) : cut;   // keep one char back in case a bracket is arriving
          if (upto > shown) { ctrl.enqueue(enc.encode(reply.slice(shown, upto))); shown = upto; }
        }
        const cut = reply.indexOf("\u27e6");
        const end = cut < 0 ? reply.length : cut;
        if (end > shown) ctrl.enqueue(enc.encode(reply.slice(shown, end)));
      } catch (e) {
        const msg = MISHAP[e.kind] || "Something's gone awry on my end, sir. Try me again in a moment.";
        if (!reply) { reply = msg; ctrl.enqueue(enc.encode(msg)); }
        await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "reply_failed", detail: { error: String(e.message || e).slice(0, 300), tried: INFO.tried }, ok: false }) }).catch(() => {});
      }
      await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "reply", detail: { ...INFO, ms: Date.now() - t0, chars: reply.length } }) }).catch(() => {});
      const actions = guest ? [] : parseActions(reply);
      const gnote = guest ? parseGuest(reply) : null;
      if (guest) await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "guest", detail: { ...(gnote || { name: null, personal: false, note: text.slice(0, 200) }), convo } }) }).catch(() => {});
      const said = (reply.indexOf("\u27e6") < 0 ? reply : reply.slice(0, reply.indexOf("\u27e6"))).trim();
      const jobs = guest || USE.pc === false ? [] : parsePc(reply);
      if (jobs.length) await db("gary_jobs", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(jobs) }).catch(() => { jobs.length = 0; });
      const remembered = guest ? [] : parseMemories(reply);
      const pose = parsePose(reply);
      const wishes = guest ? [] : parseWishes(reply);
      for (const w of wishes) await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "wish", detail: { text: w } }) }).catch(() => {});
      const feel = guest ? null : parseFeel(reply);
      if (feel) await feelSave(token, feel);
      for (const n of guest ? [] : parseSelfNotes(reply)) await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "self_note", detail: { text: n } }) }).catch(() => {});
      if (remembered.length) await db("gary_memories", token, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(remembered) })
        .then(() => db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "remembered", detail: { n: remembered.length } }) }))
        .then(() => { const job = memFold(remembered.map((m) => ({ ...m })), token).catch((e) => db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "memfold_failed", ok: false, detail: { error: String(e.message || e).slice(0, 200) } }) }).catch(() => {})); try { globalThis.EdgeRuntime?.waitUntil?.(job); } catch { /* runs anyway */ } })
        .catch(() => { remembered.length = 0; });
      if (actions.length) await db("gary_audit", token, { method: "POST", body: JSON.stringify({ action: "proposed", detail: { actions } }) }).catch(() => {});
      await db("gary_messages", token, { method: "POST", body: JSON.stringify({ convo, role: "gary", content: said || "…" }) }).catch(() => {});
      await db(`gary_convos?id=eq.${convo}`, token, { method: "PATCH", body: JSON.stringify({ updated_at: new Date().toISOString() }) }).catch(() => {});
      ctrl.enqueue(enc.encode("\x1e" + JSON.stringify({ convo, title, actions, jobs, pose, wishes, feel: feel ? { mood: feel.mood, level: feel.level, pose: FEEL_POSE[feel.mood] } : null, brain: { model: INFO.model, tried: INFO.tried, groqLeft: INFO.groqLeft }, remembered: remembered.map((m) => ({ id: m.id, text: m.text })) })));
      ctrl.close();
    })(); },
  });
  return new Response(stream, { headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

if (typeof Deno !== "undefined") Deno.serve(handle);
