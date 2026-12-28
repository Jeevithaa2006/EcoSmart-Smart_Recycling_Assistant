import { fileURLToPath } from "node:url";
import "dotenv/config";
import express from "express";
import nodemailer from "nodemailer";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { GoogleGenAI } from "@google/genai";

const TOWNS = ["Mangaluru", "Surathkal", "Mulki", "Moodbidri", "Bantwal", "Puttur", "Belthangady", "Sullia", "Ullal", "Uppinangady", "Kadaba", "Subramanya"];
const CATS = ["recyclable", "reusable", "biodegradable", "hazardous"];

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(self), geolocation=(self)");
  if (process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});
app.use(express.json({ limit: "10mb" }));
app.use(express.static("public"));

// Small in-memory limiter for sensitive endpoints. Use a reverse-proxy/WAF limiter
// as well when deploying multiple server instances.
const rateBuckets = new Map();
function rateLimit({ windowMs = 15 * 60 * 1000, max = 20 } = {}) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) bucket = { start: now, count: 0 };
    bucket.count++;
    rateBuckets.set(key, bucket);
    if (bucket.count > max) return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
    next();
  };
}
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [key, bucket] of rateBuckets) if (bucket.start < cutoff) rateBuckets.delete(key);
}, 10 * 60 * 1000).unref();

const db = new DatabaseSync("data.db");
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, role TEXT, org TEXT, town TEXT, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS scans(id INTEGER PRIMARY KEY, user_id INTEGER, town TEXT, item TEXT, material TEXT, category TEXT, confidence REAL, status TEXT, co2 REAL, water REAL, weight REAL, created INTEGER);
CREATE TABLE IF NOT EXISTS units(id INTEGER PRIMARY KEY, name TEXT, town TEXT, lat REAL, lon REAL, types TEXT, accepts TEXT, added_by INTEGER);
CREATE TABLE IF NOT EXISTS pickups(id INTEGER PRIMARY KEY, town TEXT, category TEXT, user_id INTEGER, created INTEGER, status TEXT);
`);

db.exec("CREATE TABLE IF NOT EXISTS challenge_claims(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, challenge_key TEXT NOT NULL, claimed_at INTEGER NOT NULL, points INTEGER NOT NULL, UNIQUE(user_id, challenge_key))");
for (const col of ["scheduled_for INTEGER", "note TEXT", "address TEXT", "quantity TEXT", "assigned_worker TEXT", "collect_on TEXT"]) {
  try { db.exec(`ALTER TABLE pickups ADD COLUMN ${col}`); } catch { /* column already exists */ }
}

try { db.exec("ALTER TABLE pickups ADD COLUMN collected_at INTEGER"); } catch { /* column already exists */ }
for (const col of ["lat REAL", "lon REAL", "collected_at INTEGER", "collector TEXT"]) {
  try { db.exec(`ALTER TABLE scans ADD COLUMN ${col}`); } catch { /* column already exists */ }
}
for (const col of ["address TEXT", "phone TEXT"]) {
  try { db.exec(`ALTER TABLE users ADD COLUMN ${col}`); } catch { /* column already exists */ }
}
const TOWN_C = { Mangaluru: [12.9141, 74.856], Surathkal: [13.012, 74.794], Mulki: [13.092, 74.789], Moodbidri: [13.065, 74.995], Bantwal: [12.89, 75.03], Puttur: [12.76, 75.2], Belthangady: [13.0, 75.3], Sullia: [12.557, 75.39], Ullal: [12.805, 74.86], Uppinangady: [12.84, 75.25], Kadaba: [12.77, 75.3], Subramanya: [12.666, 75.61] };

// Demo recycling places, added once so the map is never empty on a fresh database.
// They are approximate town-centre positions and are named "(demo)". Municipality officers
// should replace them with real units from the Units tab. Set SEED_DEMO_UNITS=0 in .env to skip.
db.exec("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)");
if (process.env.SEED_DEMO_UNITS !== "0" && db.prepare("SELECT COUNT(*) AS n FROM units").get().n === 0) {
  const ins = db.prepare("INSERT INTO units(name,town,lat,lon,types,accepts,added_by) VALUES(?,?,?,?,?,?,NULL)");
  for (const [town, [la, lo]] of Object.entries(TOWN_C)) {
    ins.run(`${town} Dry Waste Centre (demo)`, town, la + 0.004, lo + 0.004, "recyclable,reusable", "paper, cardboard, plastic, metal, glass, clothes");
    ins.run(`${town} E-waste & Hazardous Drop (demo)`, town, la - 0.004, lo + 0.006, "hazardous", "batteries, bulbs, e-waste, paint, medicines");
    ins.run(`${town} Compost Yard (demo)`, town, la + 0.002, lo - 0.006, "biodegradable", "food scraps, garden waste, leaves");
  }
  db.prepare("INSERT INTO meta(k,v) VALUES('units_seeded','1')").run();
  console.log("Added demo recycling places for " + Object.keys(TOWN_C).length + " towns");
}

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODELS = [
  process.env.GEMINI_MODEL || "gemini-3.5-flash",
  ...(process.env.GEMINI_FALLBACK_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean),
];
const isQuota = (e) => /429|RESOURCE_EXHAUSTED/.test(String(e?.message));

// Each model gets two tries, then the next model takes over. A reply that fails `check` counts as a failure.
async function gen(contents, config = {}, check = () => {}) {
  let last;
  const models = [...new Set([...MODELS, "gemini-3.5-flash-lite"])];
  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const cfg = attempt === 1 ? { ...config, thinkingConfig: { thinkingLevel: "MINIMAL" } } : config;
        const r = await ai.models.generateContent({ model, contents, config: cfg });
        check(r);
        return r;
      } catch (e) {
        last = e;
        console.error(`AI ${model}, try ${attempt} failed:`, e.message);
        if (/API key|PERMISSION_DENIED|credentials/i.test(e.message)) throw e;
        if (isQuota(e)) break;
        if (attempt === 1) await new Promise((done) => setTimeout(done, 2000));
      }
    }
  }
  throw last;
}

const PROMPT = `You are a waste-classification vision system. Look at the main waste item in the photo.
Category rules:
- "hazardous": broken, cracked or shattered glass (pieces, shards, fragments) ALWAYS; sharps, needles, blades; batteries; e-waste; bulbs; chemicals, paint, pesticides, aerosol cans; medicines. For broken glass, tell the user to wrap it in thick paper and label it.
- "reusable": intact glass jars and bottles, clothes, books, furniture, containers that can be used again.
- "biodegradable": food scraps, leaves, garden waste, other organic matter.
- "recyclable": clean paper, cardboard, metal cans, plastic bottles and similar materials.
Reply with ONLY JSON, no markdown:
{"item":"short name","material":"specific material e.g. PET plastic, glass, e-waste, lithium battery, cardboard","category":"recyclable|reusable|biodegradable|hazardous","confidence":0-1,"bbox":[x,y,w,h in percent of image],"prep":"one sentence on how to prepare it","tips":["3 short personalized recycling tips"],"reuse":"one creative reuse/DIY idea (or safe-disposal instruction if hazardous)","co2_g":estimated grams CO2 saved by correct handling,"water_l":estimated litres water saved,"weight_g":estimated weight in grams}`;

function fix(j) {
  const t = ((j.item || "") + " " + (j.material || "")).toLowerCase();
  if (/(broken|shattered|cracked)\s+(glass|bottle|jar|mirror)|glass\s+(shards?|pieces|fragments)|shards?|needle|syringe|razor|batter(y|ies)|e-waste|bulb|medicine|paint/.test(t)) {
    j.category = "hazardous";
    if (/glass|shard|mirror|bottle|jar/.test(t)) j.prep = "Wrap the pieces in thick paper or cardboard, label it 'broken glass' and hand it over separately. Never put it loose in a recycling bin.";
  }
}

// Email is sent only when MAIL_USER and MAIL_PASS are set in .env.
const mailer = process.env.MAIL_USER && process.env.MAIL_PASS
  ? nodemailer.createTransport({
      ...(process.env.MAIL_HOST ? { host: process.env.MAIL_HOST, port: Number(process.env.MAIL_PORT) || 587 } : { service: "gmail" }),
      auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 8000,
    })
  : null;
if (process.env.BREVO_API_KEY && mailer) {
  mailer.sendMail = async ({ to, subject, text }) => {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": process.env.BREVO_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ sender: { name: "EcoSmart", email: process.env.MAIL_USER }, to: [{ email: to }], subject, textContent: text }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error("Brevo " + r.status + ": " + (await r.text()));
  };
}
async function mailCollected(user, items) {
  if (!mailer) return false;
  const now = new Date(), tz = { timeZone: "Asia/Kolkata" };
  const day = now.toLocaleDateString("en-IN", { ...tz, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const time = now.toLocaleTimeString("en-IN", { ...tz, hour: "numeric", minute: "2-digit" });
  try {
    await sendBranded({
      from: { name: "EcoSmart", address: process.env.MAIL_USER },
      to: user.email,
      subject: "Your waste has been collected",
      text: `Hello ${user.name},\n\nYour waste item ${items.join(", ")} was collected from ${user.address || user.town} by ${user.driver || "our driver"} on ${day} at ${time}.\n\nThank you for helping keep ${user.town} clean.\n\nEcoSmart`,
    });
    return true;
  } catch (e) {
    console.error("Email failed:", e.message);
    return false;
  }
}

const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString("hex");
const pub = (u) => ({ id: u.id, name: u.name, role: u.role, org: u.org, town: u.town, address: u.address || "", phone: u.phone || "" });
const cleanPhone = (v) => String(v || "").replace(/[\s-]/g, "").replace(/^(\+91|0)(?=\d{10}$)/, "");
function contactError(address, phone) {
  if (!String(address || "").trim()) return "Enter your address.";
  if (!/^[6-9]\d{9}$/.test(cleanPhone(phone))) return "Enter a 10-digit mobile number.";
}
const saveContact = (id, address, phone) => db.prepare("UPDATE users SET address=?, phone=? WHERE id=?").run(String(address).trim().slice(0, 240), cleanPhone(phone), id);
const getUser = (id) => db.prepare("SELECT * FROM users WHERE id=?").get(id);

function startSession(res, uid) {
  const t = crypto.randomBytes(24).toString("hex");
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(t, uid, Date.now());
  res.setHeader("Set-Cookie", `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
}

function auth(req, res, next) {
  const m = (req.headers.cookie || "").match(/(?:^|;\s*)sid=([a-f0-9]+)/);
  const session = m && db.prepare("SELECT s.created,u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?").get(m[1]);
  if (session && Date.now() - session.created > 7 * 86400000) db.prepare("DELETE FROM sessions WHERE token=?").run(m[1]);
  const u = session && Date.now() - session.created <= 7 * 86400000 ? session : null;
  if (!u) return res.status(401).json({ error: "Please log in." });
  req.user = u;
  next();
}
db.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='a')").run();
const officer = (req, res, next) => (req.user.role === "m" ? next() : res.status(403).json({ error: "Municipality accounts only." }));
const citizen = (req, res, next) => (req.user.role === "c" ? next() : res.status(403).json({ error: "Citizen accounts only." }));
// Every email carries the EcoSmart logo beside the name, followed by the message.
function sendBranded(mail) {
  const safe = mail.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
  return mailer.sendMail({
    ...mail,
    html: `<p><img src="cid:logo" width="48" height="48" alt="" style="vertical-align:middle;border-radius:10px"> <b style="font-size:20px;color:#245b57">EcoSmart</b></p><p>${safe}</p>`,
    attachments: [{ filename: "logo.png", path: fileURLToPath(new URL("./public/logo.png", import.meta.url)), cid: "logo" }],
  });
}

app.get("/api/config", (req, res) => res.json({ towns: TOWNS }));

// One-time officer codes, emailed to the person registering.
// Optional OFFICER_EMAILS (comma separated) limits who may register as an officer.
const officerCodes = new Map();
let codeTimes = [];
app.post("/api/officer-code", rateLimit({ max: 5 }), async (req, res) => {
  const e = String(req.body?.email || "").trim().toLowerCase(), name = String(req.body?.name || "").trim().slice(0, 100), town = req.body?.town;
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || !TOWNS.includes(town)) return res.status(400).json({ error: "Enter your name, email and town first." });
  if (!mailer) return res.status(500).json({ error: "Email is not set up. Add MAIL_USER and MAIL_PASS to .env." });
  const allowed = String(process.env.OFFICER_EMAILS || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  if (allowed.length && !allowed.includes(e)) return res.status(403).json({ error: "This email is not approved for a municipality account." });
  if (db.prepare("SELECT 1 FROM users WHERE email=?").get(e)) return res.status(409).json({ error: "An account with this email already exists." });
  const now = Date.now();
  codeTimes = codeTimes.filter((t) => now - t < 3600000);
  if (codeTimes.length >= 10 || now - (officerCodes.get(e)?.sent || 0) < 60000) return res.status(429).json({ error: "Please wait before asking for another code." });
  const code = String(crypto.randomInt(100000, 1000000));
  codeTimes.push(now);
  try {
    await sendBranded({ from: { name: "EcoSmart", address: process.env.MAIL_USER }, to: e, subject: `Your registration code for ${town}`,
      text: `Hello ${name},\n\nYour code to register as a municipality officer for ${town} is ${code}.\n\nIt works once and expires in 10 minutes.` });
  } catch (err) {
    console.error("Email failed:", err.message);
    return res.status(502).json({ error: "The code could not be emailed. Check the email settings." });
  }
  officerCodes.set(e, { code, town, sent: now, tries: 0 });
  res.json({ ok: true });
});

app.post("/api/register", rateLimit({ max: 8 }), (req, res) => {
  const { name, email, password, role, town, org, code } = req.body || {};
  const e = String(email || "").trim().toLowerCase();
  const n = String(name || "").trim();
  if (!n) return res.status(400).json({ error: "Enter your name." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return res.status(400).json({ error: "Enter a valid email address." });
  if (String(password || "").length < 10) return res.status(400).json({ error: "Password must be at least 10 characters." });
  const r = role === "m" ? "m" : "c";
  if (r === "m") {
    const c = officerCodes.get(e);
    if (!c || Date.now() - c.sent > 600000 || c.tries >= 5) return res.status(403).json({ error: "Click Get code to receive a new code." });
    if (String(code || "").trim() !== c.code || town !== c.town) { c.tries++; return res.status(403).json({ error: "Wrong code, or the town was changed." }); }
    if (!String(org || "").trim()) return res.status(400).json({ error: "Enter your municipality or panchayat name." });
  }
  if (!TOWNS.includes(town)) return res.status(400).json({ error: "Choose your town." });
  if (r === "c") { const bad = contactError(req.body.address, req.body.phone); if (bad) return res.status(400).json({ error: bad }); }
  if (db.prepare("SELECT 1 FROM users WHERE email=?").get(e)) return res.status(409).json({ error: "An account with this email already exists." });
  const salt = crypto.randomBytes(16).toString("hex");
  const id = Number(db.prepare("INSERT INTO users(email,name,role,org,town,salt,hash) VALUES(?,?,?,?,?,?,?)")
    .run(e, n, r, r === "m" ? String(org).trim() : "", town, salt, hashPw(password, salt)).lastInsertRowid);
  if (r === "m") officerCodes.delete(e);
  if (r === "c") saveContact(id, req.body.address, req.body.phone);
  startSession(res, id);
  res.json({ user: pub(getUser(id)) });
});

// Forgot password: a one-time code is emailed to the account's own address.
const resetCodes = new Map();
app.post("/api/forgot", rateLimit({ max: 4 }), async (req, res) => {
  const e = String(req.body?.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return res.status(400).json({ error: "Enter your email." });
  if (!mailer) return res.status(500).json({ error: "Email is not set up. Add MAIL_USER and MAIL_PASS to .env." });
  if (Date.now() - (resetCodes.get(e)?.sent || 0) < 60000) return res.status(429).json({ error: "Please wait a minute before asking for another code." });
  const user = db.prepare("SELECT id,name FROM users WHERE email=?").get(e);
  const code = String(crypto.randomInt(100000, 1000000));
  resetCodes.set(e, { code, sent: Date.now(), tries: 0, id: user?.id });
  // Answer the same way whether or not the account exists.
  res.json({ ok: true });
  if (user) sendBranded({ from: { name: "EcoSmart", address: process.env.MAIL_USER }, to: e, subject: "Your password reset code",
    text: `Hello ${user.name},\n\nYour code to reset your password is ${code}.\n\nIt works once and expires in 10 minutes. If you did not ask for it, ignore this email.` })
    .catch((err) => console.error("Email failed:", err.message));
});

app.post("/api/reset", rateLimit({ max: 8 }), (req, res) => {
  const e = String(req.body?.email || "").trim().toLowerCase(), password = String(req.body?.password || "");
  if (password.length < 10) return res.status(400).json({ error: "Password needs at least 10 characters." });
  const r = resetCodes.get(e);
  if (!r || Date.now() - r.sent > 600000 || r.tries >= 5) return res.status(403).json({ error: "Click Get code to receive a new code." });
  if (!r.id || String(req.body?.code || "").trim() !== r.code) { r.tries++; return res.status(403).json({ error: "Wrong code." }); }
  const salt = crypto.randomBytes(16).toString("hex");
  db.prepare("UPDATE users SET salt=?,hash=? WHERE id=?").run(salt, hashPw(password, salt), r.id);
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(r.id);
  resetCodes.delete(e);
  res.json({ ok: true });
});

app.post("/api/login", rateLimit({ max: 10 }), (req, res) => {
  const { email, password, role } = req.body || {};
  const u = db.prepare("SELECT * FROM users WHERE email=?").get(String(email || "").trim().toLowerCase());
  const candidate = u?.salt ? Buffer.from(hashPw(String(password || ""), u.salt), "hex") : Buffer.alloc(64);
  const stored = u?.hash ? Buffer.from(u.hash, "hex") : Buffer.alloc(64);
  const ok = Boolean(u && u.hash && candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored));
  if (!ok) return res.status(401).json({ error: "Incorrect email or password." });
  if (role !== u.role) return res.status(403).json({ error: `This is a ${u.role === "m" ? "municipality" : "citizen"} account. Switch the login type above.` });
  startSession(res, u.id);
  res.json({ user: pub(u) });
});

app.post("/api/logout", (req, res) => {
  const m = (req.headers.cookie || "").match(/(?:^|;\s*)sid=([a-f0-9]+)/);
  if (m) db.prepare("DELETE FROM sessions WHERE token=?").run(m[1]);
  res.setHeader("Set-Cookie", `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  res.json({ ok: true });
});

app.get("/api/me", auth, (req, res) => res.json({ user: pub(req.user) }));

app.post("/api/profile", auth, citizen, (req, res) => {
  const { address, phone } = req.body || {};
  const bad = contactError(address, phone);
  if (bad) return res.status(400).json({ error: bad });
  saveContact(req.user.id, address, phone);
  res.json({ user: pub(getUser(req.user.id)) });
});

app.get("/api/muni/scans", auth, officer, (req, res) => {
  const town = req.user.town || "";
  res.json({ scans: db.prepare(`SELECT s.town,s.category,s.status,s.item,u.name,u.address,u.phone FROM scans s JOIN users u ON u.id=s.user_id
    WHERE s.status<>'completed' AND (?='' OR s.town=?) ORDER BY u.name`).all(town, town) });
});

app.post("/api/scan", auth, citizen, async (req, res) => {
  try {
    const img = req.body?.image;
    if (typeof img !== "string" || img.length < 100 || img.length > 8e6) throw new Error("bad image");
    const r = await gen([{ inlineData: { mimeType: "image/jpeg", data: img } }, { text: PROMPT }], { responseMimeType: "application/json" }, (reply) => {
      if (!CATS.includes(JSON.parse(reply.text.match(/\{[\s\S]*\}/)[0]).category)) throw new Error("bad category");
    });
    const j = JSON.parse(r.text.match(/\{[\s\S]*\}/)[0]);
    fix(j);
    let la = Number(req.body?.lat), lo = Number(req.body?.lon);
    // Store coordinates only when the browser supplied a valid location.
    // Never invent random GPS coordinates for a user's scan.
    if (!(la >= 12.3 && la <= 13.4 && lo >= 74.6 && lo <= 75.9)) {
      la = null;
      lo = null;
    }
    j.id = Number(db.prepare("INSERT INTO scans(user_id,town,item,material,category,confidence,status,co2,water,weight,created,lat,lon) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(req.user.id, req.user.town, String(j.item).slice(0, 80), String(j.material || "").slice(0, 80), j.category, +j.confidence || 0, "sorted", +j.co2_g || 0, +j.water_l || 0, +j.weight_g || 0, Date.now(), la, lo).lastInsertRowid);
    res.json(j);
  } catch (e) {
    console.error("Scan failed:", e.message);
    const quota = isQuota(e);
    res.status(quota ? 429 : 502).json({ error: quota ? "The daily free AI limit has been reached. Please try again later." : "The AI could not analyse this photo. Please try again." });
  }
});

function bins(town) {
  const o = { recyclable: 0, reusable: 0, biodegradable: 0, hazardous: 0 };
  db.prepare("SELECT category c, COUNT(*) n FROM scans WHERE town=? AND status='sorted' GROUP BY category").all(town).forEach((r) => (o[r.c] = r.n));
  return o;
}

app.get("/api/my", auth, citizen, (req, res) => {
  const u = req.user;
  const items = db.prepare("SELECT id,item,category,status,created,lat,lon,collected_at,collector FROM scans WHERE user_id=? ORDER BY id DESC LIMIT 100").all(u.id);
  const t = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(co2),0) co2, COALESCE(SUM(water),0) water, COALESCE(SUM(weight),0) weight, COALESCE(SUM(category='hazardous'),0) haz FROM scans WHERE user_id=?").get(u.id);
  res.json({
    user: pub(u), items, bins: bins(u.town),
    totals: { n: t.n, co2: t.co2, water: t.water, weight: t.weight, score: t.n * 5 + t.haz * 5 + db.prepare("SELECT COUNT(*) n FROM scans WHERE user_id=? AND status=\'completed\'").get(u.id).n * 15 },
    open: db.prepare("SELECT category FROM pickups WHERE town=? AND status='open'").all(u.town).map((r) => r.category),
  });
});

app.get("/api/muni", auth, officer, (req, res) => {
  const town = req.user.town || "", p = [town, town];
  const rows = db.prepare("SELECT town,category,status,COUNT(*) n FROM scans WHERE (?='' OR town=?) GROUP BY town,category,status").all(...p);
  const t = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(co2),0) co2, COALESCE(SUM(weight),0) weight, COUNT(DISTINCT user_id) users FROM scans WHERE (?='' OR town=?)").get(...p);
  // Item names for the pie chart: scans plus pickup requests that were not rejected.
  const items = db.prepare(`SELECT category, item, COUNT(*) n FROM (
      SELECT category, lower(trim(item)) item FROM scans WHERE (?='' OR town=?)
      UNION ALL SELECT category, lower(trim(quantity)) FROM pickups WHERE status<>'rejected' AND (?='' OR town=?)
    ) GROUP BY category, item ORDER BY n DESC, item`).all(...p, ...p);
  res.json({
    rows, items, totals: { n: t.n, co2: t.co2, weight: t.weight, users: t.users },
    pickups: db.prepare("SELECT town,category,COUNT(*) n FROM pickups WHERE status='open' AND (?='' OR town=?) GROUP BY town,category").all(...p),
  });
});

app.get("/api/muni/pickups", auth, officer, (req, res) => {
  const rows = db.prepare(`SELECT p.id,p.town,p.category,p.created,p.scheduled_for,p.note,p.address,p.quantity,p.status,p.assigned_worker,p.collect_on,u.name AS citizen_name,u.phone AS citizen_phone,u.email AS citizen_email
    FROM pickups p JOIN users u ON u.id=p.user_id WHERE (?='' OR p.town=?) ORDER BY CASE p.status WHEN 'open' THEN 0 WHEN 'approved' THEN 1 WHEN 'assigned' THEN 2 WHEN 'in_progress' THEN 3 ELSE 4 END,p.scheduled_for ASC LIMIT 200`).all(req.user.town || "", req.user.town || "");
  res.json({ pickups: rows });
});
app.post("/api/muni/pickups/:id", auth, officer, async (req, res) => {
  const id = Number(req.params.id), status = String(req.body?.status || ""), worker = String(req.body?.worker || "").trim().slice(0,100);
  const date = String(req.body?.date || "");
  const allowed = { open: ["approved", "assigned", "rejected"], approved: ["assigned", "rejected"], assigned: ["assigned", "in_progress"], in_progress: ["done"] };
  const row = db.prepare("SELECT status,town FROM pickups WHERE id=?").get(id);
  if (!row || (req.user.town && row.town !== req.user.town)) return res.status(404).json({ error: "Pickup request not found." });
  if (!allowed[row.status]?.includes(status)) return res.status(400).json({ error: "This pickup cannot move to that status." });
  if (status === "assigned") {
    if (!worker) return res.status(400).json({ error: "Enter the assigned worker's name." });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < today) return res.status(400).json({ error: "Choose a collection date from today onwards." });
    db.prepare("UPDATE pickups SET status=?,assigned_worker=?,collect_on=? WHERE id=?").run(status, worker, date, id);
  } else db.prepare("UPDATE pickups SET status=? WHERE id=?").run(status, id);
  if (status === "done") db.prepare("UPDATE pickups SET collected_at=? WHERE id=?").run(Date.now(), id);
  let emailed;
  if (status === "done") {
    const p = db.prepare("SELECT u.name,u.email,p.quantity,p.address,p.town,p.assigned_worker AS driver FROM pickups p JOIN users u ON u.id=p.user_id WHERE p.id=?").get(id);
    emailed = p ? await mailCollected(p, [p.quantity || "Pickup request"]) : false;
  }
  res.json({ ok: true, emailed });
});

const NEXT = { collect: ["sorted", "collected"], process: ["collected", "processed"], complete: ["processed", "completed"] };
app.post("/api/muni/advance", auth, officer, async (req, res) => {
  const { town, category, action } = req.body || {};
  const s = NEXT[action];
  if (!s || !TOWNS.includes(town) || !CATS.includes(category)) return res.status(400).json({ error: "Bad request." });
  if (req.user.town && town !== req.user.town) return res.status(403).json({ error: "This is another town." });
  const driver = String(req.body.driver || "").trim().slice(0, 100);
  if (action === "collect" && !driver) return res.status(400).json({ error: "Enter the driver name." });
  const waiting = action === "collect"
    ? db.prepare("SELECT u.id,u.name,u.email,u.address,s.town,s.item FROM scans s JOIN users u ON u.id=s.user_id WHERE s.town=? AND s.category=? AND s.status='sorted'").all(town, category)
    : [];
  const r = action === "collect"
    ? db.prepare("UPDATE scans SET status=?, collected_at=?, collector=? WHERE town=? AND category=? AND status=?").run(s[1], Date.now(), driver, town, category, s[0])
    : db.prepare("UPDATE scans SET status=? WHERE town=? AND category=? AND status=?").run(s[1], town, category, s[0]);
  const people = new Map();
  for (const w of waiting) {
    if (!people.has(w.id)) people.set(w.id, { user: w, items: [] });
    people.get(w.id).items.push(w.item);
  }
  const sent = await Promise.all([...people.values()].map((p) => mailCollected({ ...p.user, driver }, p.items)));
  res.json({ moved: Number(r.changes), emailed: sent.filter(Boolean).length, people: people.size });
});

app.get("/api/pickups", auth, citizen, (req, res) => {
  const rows = db.prepare("SELECT id,town,category,created,scheduled_for,note,status,address,quantity,assigned_worker,collect_on,collected_at FROM pickups WHERE user_id=? ORDER BY created DESC LIMIT 30").all(req.user.id);
  res.json({ pickups: rows });
});

app.post("/api/pickup", auth, citizen, (req, res) => {
  const c = req.body?.category, town = req.user.town;
  const scheduled = Number(req.body?.scheduledFor);
  const note = String(req.body?.note || "").trim().slice(0, 240);
  const address = String(req.body?.address || "").trim().slice(0, 240);
  const quantity = String(req.body?.quantity || "").trim().slice(0, 40);
  if (!address) return res.status(400).json({ error: "Enter the collection address." });
  if (!quantity) return res.status(400).json({ error: "Enter the waste item name." });
  if (!CATS.includes(c)) return res.status(400).json({ error: "Choose a valid waste category." });
  if (!Number.isFinite(scheduled) || scheduled < Date.now() + 60 * 60 * 1000 || scheduled > Date.now() + 30 * 86400000)
    return res.status(400).json({ error: "Choose a pickup time at least one hour from now and within the next 30 days." });
  const id = Number(db.prepare("INSERT INTO pickups(town,category,user_id,created,status,scheduled_for,note,address,quantity) VALUES(?,?,?,?,'open',?,?,?,?)")
    .run(town, c, req.user.id, Date.now(), scheduled, note, address, quantity).lastInsertRowid);
  res.json({ ok: true, id });
});

app.delete("/api/pickups/:id", auth, citizen, (req, res) => {
  const id = Number(req.params.id);
  const r = db.prepare("DELETE FROM pickups WHERE id=? AND user_id=? AND status='open'").run(id, req.user.id);
  if (!r.changes) return res.status(404).json({ error: "Open pickup request not found." });
  res.json({ ok: true });
});

const COMMUNITY_CHALLENGES = [
  { key: "scan5", title: "Start sorting", description: "Record 5 waste items this week.", target: 5, points: 25, metric: "scans" },
  { key: "complete3", title: "Close the loop", description: "Get 3 items through the full recycling lifecycle.", target: 3, points: 60, metric: "completed" },
  { key: "safe2", title: "Handle with care", description: "Safely complete 2 hazardous-item records.", target: 2, points: 40, metric: "hazardous" },
];
function communityData(userId) {
  const week = Date.now() - 7 * 86400000;
  const progress = db.prepare(`SELECT COUNT(*) scans, SUM(status='completed') completed, SUM(category='hazardous' AND status='completed') hazardous FROM scans WHERE user_id=? AND created>=?`).get(userId, week);
  const claimed = new Set(db.prepare("SELECT challenge_key FROM challenge_claims WHERE user_id=?").all(userId).map(x => x.challenge_key));
  return COMMUNITY_CHALLENGES.map(c => ({ ...c, progress: Math.min(c.target, Number(progress[c.metric] || 0)), claimed: claimed.has(c.key), complete: Number(progress[c.metric] || 0) >= c.target }));
}
app.get("/api/community", auth, citizen, (req, res) => {
  const challenges = communityData(req.user.id);
  const claims = db.prepare("SELECT COALESCE(SUM(points),0) points FROM challenge_claims WHERE user_id=?").get(req.user.id).points;
  res.json({ challenges, challengePoints: claims });
});
app.post("/api/community/:key/claim", auth, citizen, (req, res) => {
  const c = COMMUNITY_CHALLENGES.find(x => x.key === req.params.key);
  if (!c) return res.status(404).json({ error: "Challenge not found." });
  const progress = communityData(req.user.id).find(x => x.key === c.key);
  if (!progress.complete) return res.status(400).json({ error: "Complete the challenge before claiming its reward." });
  if (progress.claimed) return res.status(409).json({ error: "This challenge reward has already been claimed." });
  db.prepare("INSERT INTO challenge_claims(user_id,challenge_key,claimed_at,points) VALUES(?,?,?,?)").run(req.user.id, c.key, Date.now(), c.points);
  res.json({ ok: true, points: c.points });
});
app.get("/api/rewards", auth, citizen, (req, res) => {
  const t = db.prepare(`SELECT COUNT(*) scans, SUM(status='completed') completed, SUM(category='hazardous' AND status='completed') safe FROM scans WHERE user_id=?`).get(req.user.id);
  const claimed = db.prepare("SELECT COALESCE(SUM(points),0) points FROM challenge_claims WHERE user_id=?").get(req.user.id).points;
  const scanPoints = t.scans * 5 + t.completed * 15 + t.safe * 5;
  const badges = [
    { name: "First scan", earned: t.scans >= 1 },
    { name: "Sorting starter", earned: t.scans >= 10 },
    { name: "Circular champion", earned: t.completed >= 10 },
    { name: "Safe handler", earned: t.safe >= 3 },
  ];
  res.json({ points: scanPoints + claimed, scanPoints, challengePoints: claimed, scans: t.scans, completed: t.completed, badges });
});

const short = (n) => { const p = String(n || "User").trim().split(/\s+/); return p[0] + (p[1] ? " " + p[1][0] + "." : ""); };
app.get("/api/leaderboard", auth, (req, res) => {
  const q = (where, arg) => db.prepare(`SELECT u.id, u.name, u.town, COUNT(s.id)*10 + COALESCE(SUM(s.category='hazardous'),0)*5 score FROM users u JOIN scans s ON s.user_id=u.id WHERE u.role='c' ${where} GROUP BY u.id ORDER BY score DESC LIMIT 5`)
    .all(...arg).map((r) => ({ name: short(r.name), town: r.town, score: r.score, you: r.id === req.user.id }));
  res.json({ town_name: req.user.town || "your town", town: q("AND u.town=?", [req.user.town || ""]), all: q("", []) });
});

app.get("/api/units", (req, res) => {
  const rows = db.prepare("SELECT * FROM units ORDER BY town,name").all();
  res.json({ units: rows.map((u) => ({ id: u.id, name: u.name, town: u.town, lat: u.lat, lon: u.lon, types: u.types.split(","), accepts: u.accepts })) });
});

app.post("/api/units", auth, officer, (req, res) => {
  const { name, town, lat, lon, types, accepts } = req.body || {};
  const la = Number(lat), lo = Number(lon);
  const ty = (Array.isArray(types) ? types : []).filter((x) => CATS.includes(x));
  if (!String(name || "").trim() || !TOWNS.includes(town) || !ty.length) return res.status(400).json({ error: "Enter a name, town and at least one waste type." });
  if (!(la >= 12.3 && la <= 13.4 && lo >= 74.6 && lo <= 75.9)) return res.status(400).json({ error: "Coordinates must be inside Dakshina Kannada (lat 12.3 to 13.4, lon 74.6 to 75.9)." });
  db.prepare("INSERT INTO units(name,town,lat,lon,types,accepts,added_by) VALUES(?,?,?,?,?,?,?)")
    .run(String(name).trim().slice(0, 100), town, la, lo, ty.join(","), String(accepts || "").slice(0, 200), req.user.id);
  res.json({ ok: true });
});

app.delete("/api/units/:id", auth, officer, (req, res) => {
  db.prepare("DELETE FROM units WHERE id=?").run(Number(req.params.id));
  res.json({ ok: true });
});

app.post("/api/chat", auth, async (req, res) => {
  try {
    const q = String(req.body?.q || "").slice(0, 500);
    if (!q) throw new Error("empty");
    let context = "";
    if (req.user.role === "c") {
      const summary = db.prepare("SELECT COUNT(*) scans, SUM(status='completed') completed, COALESCE(SUM(weight),0) weight, COALESCE(SUM(co2),0) co2 FROM scans WHERE user_id=?").get(req.user.id);
      const recent = db.prepare("SELECT item,category,status FROM scans WHERE user_id=? ORDER BY id DESC LIMIT 5").all(req.user.id);
      context = `\nCitizen's saved recycling data: ${summary.scans || 0} scans, ${summary.completed || 0} completed lifecycle records, estimated ${Math.round(summary.weight || 0)} g handled and ${Math.round(summary.co2 || 0)} g CO2 savings. Recent records: ${recent.map(x => `${x.item} (${x.category}, ${x.status})`).join('; ') || 'none'}. Use this data only when relevant; do not invent records.`;
    }
    const r = await gen(q, { systemInstruction: "You are a friendly recycling and circular-economy assistant for Dakshina Kannada, India. Answer in under 100 words, practical and specific, mention checking local rules when relevant." + context });
    res.json({ text: r.text });
  } catch (e) {
    console.error("Chat failed:", e.message);
    const quota = isQuota(e);
    res.status(quota ? 429 : 502).json({ error: quota ? "The daily free AI limit has been reached. Please try again later." : "The AI chat is unavailable right now. Please try again." });
  }
});

// Always answer API problems with JSON so the page can show a clear message.
app.use("/api", (req, res) => res.status(404).json({ error: "Unknown API route. Restart the server after updating server.js." }));
app.use((err, req, res, next) => {
  console.error("Request error:", err.message);
  const code = err.status || err.statusCode || 500;
  res.status(code).json({ error: code === 413 ? "That photo is too large. Try a smaller one." : code === 400 ? "The request could not be read. Please try again." : "Server error. Check the terminal for details." });
});

app.listen(process.env.PORT || 3000, () => console.log("Open http://localhost:" + (process.env.PORT || 3000)));
