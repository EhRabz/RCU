// CardUploader local server. Run: bun server.ts (needs Ollama running)
import { Database } from "bun:sqlite";
import indexHtml from "./index.txt" with { type: "text" }; // embedded into the .exe
import setupHtml from "./setup.txt" with { type: "text" };
import iconB64 from "./icon.ts"; // icon.ico, embedded as base64
import { basename, dirname, join } from "path";
import { existsSync, writeFileSync } from "fs";
import { tmpdir } from "os";
// data.db lives next to the .exe (or the current folder when run with `bun server.ts`)
const DIR = /bun(\.exe)?$/i.test(process.execPath) ? process.cwd() : dirname(process.execPath);
const db = new Database(join(DIR, "data.db"));
db.run(`create table if not exists cards(id integer primary key autoincrement, game text, name text, set_name text, number text, variant text, condition text default 'Near Mint', quantity int default 1, nm_price real, price_usd real, collectr_url text, pid text, front blob, back blob, created_at text default current_timestamp)`);
db.run(`create table if not exists queue(id integer primary key autoincrement, status text, front blob, back blob, game text, name text, number text, candidates text, note text)`);

const PCT: Record<string, number> = { "Near Mint": 1, "Lightly Played": .75, "Moderately Played": .5, "Heavily Played": .25, Damaged: .1 };
const normGame = (g = "") => /pok/i.test(g) ? "Pokémon" : /magic|mtg/i.test(g) ? "Magic: The Gathering" : /yu-?gi/i.test(g) ? "Yu-Gi-Oh!" : /lorcana/i.test(g) ? "Lorcana" : /one ?piece/i.test(g) ? "One Piece" : /rift/i.test(g) ? "Riftbound" : "";
const fixEX = (s = "") => s.replace(/([a-zé])EX\b/g, "$1 EX"); // "GenesectEX" -> "Genesect EX"
const base = (s = "") => fixEX(s).replace(/\([^)]*\)/g, "").replace(/\s+-\s+\d.*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const normNum = (n = "") => n.split("/")[0].trim().split(/\s+/).pop()!.replace(/^0+(?=\d)/, "").toLowerCase();
// Foil = Holofoil = Cold Foil; Reverse Holo = Reverse Holofoil
const canon = (f = "") => f.toLowerCase().replace("reverse holofoil", "reverse holo").replace("cold foil", "foil").replace("holofoil", "foil").trim();
const price = (nm: number, c: string) => Math.round(nm * (PCT[c] ?? 1) * 100) / 100;

type Row = { id: string; name: string; set: string; number: string; finish: string; price: number };
async function collectrSearch(q: string): Promise<Row[]> {
  const r = await fetch("https://app.getcollectr.com/?query=" + encodeURIComponent(q), { headers: { "user-agent": "Mozilla/5.0" } });
  const t = (await r.text()).replace(/\\"/g, '"');
  return t.split('{"product_id":"').slice(1).map(s => {
    const g = (k: string) => s.match(new RegExp('"' + k + '":"([^"]*)"'))?.[1] ?? "";
    const p = s.match(/"latest_price":"?([0-9.]+)/)?.[1];
    return { id: s.split('"')[0], name: g("product_name"), set: g("catalog_group"), number: g("card_number"), finish: g("product_sub_type"), price: parseFloat(p ?? "NaN") };
  }).filter(x => x.id && !isNaN(x.price));
}
// Query ladder: name+number -> name; verify base name + number (suffix-aware)
async function lookup(name: string, number: string, ladderOnly = false): Promise<Row[]> {
  const qs = [number && `${name} ${number}`, number && `${name} ${number.split("/")[0]}`, name].filter(Boolean) as string[];
  for (const q of qs) {
    const rows = await collectrSearch(q);
    const ok = ladderOnly ? rows : rows.filter(r => base(r.name) === base(name) && (!number || normNum(r.number) === normNum(number) || normNum(r.name.match(/\((\w+)\)/)?.[1] ?? "") === normNum(number)));
    if (ok.length) return ok;
  }
  return [];
}

// Local vision via Ollama (free, offline). Default model fits a 12 GB GPU easily.
const OLLAMA = process.env.OLLAMA_URL ?? "http://127.0.0.1:11435";
const MODEL = process.env.VISION_MODEL ?? "qwen2.5vl:7b";
const PROMPT = 'This is a photo of a trading card. Read ONLY what is printed. Reply JSON: {"is_back":true if this shows the back of a card,"name":"card name exactly as printed, without Lv./HP","number":"collector number as printed, e.g. 103/128 or OP18-118 or 150a/219","game":"Pokémon, Magic: The Gathering, Yu-Gi-Oh!, Lorcana, One Piece or Riftbound"}. If something is not readable use "". Never guess.';
async function ask(img: Uint8Array) {
  let r: Response;
  try {
    r = await fetch(OLLAMA + "/api/chat", { method: "POST", body: JSON.stringify({ model: MODEL, stream: false, format: "json", options: { temperature: 0 }, messages: [{ role: "user", content: PROMPT, images: [Buffer.from(img).toString("base64")] }] }) });
  } catch { throw new Error("Cannot reach Ollama at " + OLLAMA + ". Install it from ollama.com and make sure it is running."); }
  const j: any = await r.json();
  if (j.error) throw new Error("Ollama: " + j.error + (/not found/i.test(j.error) ? ` (run: ollama pull ${MODEL})` : ""));
  try { return JSON.parse(j.message.content); } catch { throw new Error("Model reply was not JSON: " + String(j.message?.content).slice(0, 100)); }
}
async function identify(front: Uint8Array, back: Uint8Array | null) {
  let d = await ask(front), swap = false;
  if ((d.is_back || !d.name) && back) { // crossed pair: try the other photo as the front
    const d2 = await ask(back);
    if (d2.name && !d2.is_back) { d = d2; swap = true; }
  }
  if (d.is_back) d.name = "";
  return { name: fixEX((d.name ?? "").trim()), number: (d.number ?? "").trim(), game: normGame(d.game), swap };
}

function addCard(game: string, row: Row, front: any, back: any) {
  game = normGame(game);
  const variant = row.finish || "Normal";
  const dup: any = db.query("select id from cards where pid=? and variant=? and condition='Near Mint'").get(row.id, variant);
  if (dup) { db.run("update cards set quantity=quantity+1, nm_price=?, price_usd=? where id=?", [row.price, row.price, dup.id]); return; }
  db.run("insert into cards(game,name,set_name,number,variant,nm_price,price_usd,collectr_url,pid,front,back) values(?,?,?,?,?,?,?,?,?,?,?)",
    [game, fixEX(row.name.replace(/\s*\(\w+\)$/, "")), row.set, row.number, variant, row.price, row.price, "https://app.getcollectr.com/explore/product/" + row.id, row.id, front, back]);
}

async function processEntry(id: number) {
  let q: any = db.query("select * from queue where id=?").get(id);
  if (!q) return;
  try {
    let { name, number, game } = q;
    if (!name) {
      const d = await identify(q.front, q.back);
      if (d.swap && q.back) { db.run("update queue set front=back, back=front where id=?", [id]); q = db.query("select * from queue where id=?").get(id); }
      name = d.name; number = d.number; game = d.game;
      db.run("update queue set name=?,number=?,game=? where id=?", [name, number, game, id]);
    }
    if (!name) return void db.run("update queue set status='held', note='Could not read the name. Fix name/number, swap photos, or Rescan.' where id=?", [id]);
    const wc = (r: Row) => /world|championship/i.test(r.set + r.name) ? 1 : 0; // never default to WC printings
    const uniq = (rs: Row[]) => [...new Map(rs.map(r => [r.id + "|" + canon(r.finish), r])).values()].sort((a, b) => wc(a) - wc(b));
    const finishes = uniq(await lookup(name, number));
    if (!finishes.length) { // no exact match: offer the closest printings, never guess
      const close = uniq(await lookup(name, number, true));
      return void (close.length
        ? db.run("update queue set status='needs_pick', note='No exact match. Pick the right card.', candidates=? where id=?", [JSON.stringify(close), id])
        : db.run("update queue set status='held', note='No Collectr price found. Correct name/number and Rescan.' where id=?", [id]));
    }
    if (finishes.length > 1) return void db.run("update queue set status='needs_variant', note='Multiple versions found. Pick one.', candidates=? where id=?", [JSON.stringify(finishes), id]);
    addCard(game ?? "", finishes[0], q.front, q.back);
    db.run("delete from queue where id=?", [id]);
  } catch (e: any) { db.run("update queue set status='held', note=? where id=?", ["Error: " + e.message, id]); }
}

db.run("update cards set collectr_url='https://app.getcollectr.com/explore/product/'||pid where pid is not null");
for (const c of db.query("select id,name from cards").all() as any[]) if (fixEX(c.name) !== c.name) db.run("update cards set name=? where id=?", [fixEX(c.name), c.id]);
let chain = Promise.resolve();
const enqueue = (id: number) => { chain = chain.then(() => processEntry(id)); };
const J = (o: any, status = 200) => Response.json(o, { status });
let rates: any = { CAD: 1.4, USD: 1, AUD: 1.55, GBP: .78 };
fetch("https://open.er-api.com/v6/latest/USD").then(r => r.json()).then((j: any) => { rates = { CAD: j.rates.CAD, USD: 1, AUD: j.rates.AUD, GBP: j.rates.GBP }; }).catch(() => {});

async function refreshCard(c: any) {
  if (!c.pid) return;
  const rows = await lookup(c.name, c.number);
  const same = rows.filter(r => r.id === c.pid);
  const hit = same.find(r => canon(r.finish) === canon(c.variant)) ?? (same.length === 1 ? same[0] : null);
  if (hit) db.run("update cards set nm_price=?, price_usd=? where id=?", [hit.price, price(hit.price, c.condition), c.id]);
}

// ---- First-run setup: installs Ollama + the vision model, with progress ----
const OLLAMA_EXE = join(process.env.LOCALAPPDATA ?? "", "Programs", "Ollama", "ollama.exe");
// CardUploader runs its OWN Ollama on port 11435, with the model stored in <app folder>\models
let ollamaProc: any = null, installedNow = false;
const hide = { stdout: "ignore", stderr: "ignore", windowsHide: true } as const;
const killByName = () => { if (process.platform === "win32") for (const n of ["ollama app.exe", "ollama.exe"]) try { Bun.spawn(["taskkill", "/IM", n, "/F"], hide).unref(); } catch {} };
const startOllama = () => { if (!ollamaProc) ollamaProc = Bun.spawn([existsSync(OLLAMA_EXE) ? OLLAMA_EXE : "ollama", "serve"], { ...hide, env: { ...process.env, OLLAMA_HOST: "127.0.0.1:11435", OLLAMA_MODELS: join(DIR, "models") } }); };
let quitting = false;
function quit() {
  if (quitting) return;
  quitting = true;

  // Stop the Ollama child started by this app, then terminate this exact
  // CardUploader process (by PID, not by image name, so a fresh launch
  // cannot accidentally be killed along with the old instance).
  try {
    if (ollamaProc) {
      ollamaProc.kill();
      if (process.platform === "win32") {
        Bun.spawn(["taskkill", "/PID", String(ollamaProc.pid), "/T", "/F"], hide).unref();
      }
    }
  } catch {}
  if (installedNow) killByName();

  if (process.platform === "win32") {
    try {
      Bun.spawn(["taskkill", "/PID", String(process.pid), "/T", "/F"], hide).unref();
    } catch {}
  }
  setTimeout(() => { try { process.kill(process.pid, "SIGKILL"); } catch {} }, 1500);
  setTimeout(() => process.exit(0), 250);
}
const S = { step: "idle", pct: 0, msg: "", error: "" };
const up = async () => { try { return (await fetch(OLLAMA + "/api/tags")).ok; } catch { return false; } };
const hasModel = async () => { try { const j: any = await (await fetch(OLLAMA + "/api/tags")).json(); return !!j.models?.some((m: any) => m.name === MODEL || m.name === MODEL + ":latest"); } catch { return false; } };
async function runSetup() {
  if (S.step === "working") return;
  Object.assign(S, { step: "working", pct: 0, error: "", msg: "Checking Ollama…" });
  try {
    if (!(await up())) {
      if (!existsSync(OLLAMA_EXE)) {
        S.msg = "Downloading Ollama…";
        const r = await fetch("https://ollama.com/download/OllamaSetup.exe");
        if (!r.ok || !r.body) throw new Error("Ollama download failed (HTTP " + r.status + "). Check your internet connection.");
        const total = +(r.headers.get("content-length") ?? 0), f = join(tmpdir(), "OllamaSetup.exe"), w = Bun.file(f).writer();
        let got = 0;
        for await (const ch of r.body as any) { w.write(ch); got += ch.length; if (total) S.pct = Math.round(got / total * 100); }
        await w.end();
        Object.assign(S, { msg: "Installing Ollama…", pct: 0 });
        const code = await Bun.spawn([f, "/SILENT"], { windowsHide: true }).exited; installedNow = true;
        if (code !== 0) throw new Error("The Ollama installer exited with code " + code + ".");
        await Bun.sleep(3000); killByName(); // close the installer's default copy; we run our own
      }
      S.msg = "Starting Ollama…";
      if (!(await up())) startOllama();
      for (let i = 0; i < 60 && !(await up()); i++) await Bun.sleep(1000);
      if (!(await up())) throw new Error("Ollama did not start. Open it from the Start menu, then click Retry.");
    }
    if (!(await hasModel())) {
      Object.assign(S, { msg: "Downloading the card-reading model (about 6 GB, one time) into " + join(DIR, "models") + " …", pct: 0 });
      const r = await fetch(OLLAMA + "/api/pull", { method: "POST", body: JSON.stringify({ model: MODEL, stream: true }) });
      const dec = new TextDecoder(); let buf = "";
      for await (const ch of r.body as any) {
        buf += dec.decode(ch); const lines = buf.split("\n"); buf = lines.pop()!;
        for (const l of lines) { if (!l) continue; const j = JSON.parse(l); if (j.error) throw new Error(j.error); if (j.total) S.pct = Math.round(j.completed / j.total * 100); }
      }
      if (!(await hasModel())) throw new Error("The model download did not finish. Click Retry.");
    }
    Object.assign(S, { step: "done", pct: 100, msg: "Ready" });
  } catch (e: any) { Object.assign(S, { step: "error", error: e.message }); }
}

// ---- Open the app in its own window (Edge/Chrome app mode) ----
function desktopShortcut() { // one-time desktop icon (also made by build.bat)
  const mark = join(DIR, ".shortcut-v2"), ico = join(DIR, "icon.ico");
  try { if (!existsSync(ico)) writeFileSync(ico, Buffer.from(iconB64, "base64")); } catch {}
  if (process.platform !== "win32" || existsSync(mark) || /bun(\.exe)?$/i.test(process.execPath)) return;
  const q = (x: string) => x.replace(/'/g, "''");
  const ps = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\\CardUploader.lnk');$s.TargetPath='${q(process.execPath)}';$s.WorkingDirectory='${q(DIR)}';$s.IconLocation='${q(ico)}';$s.Save()`;
  try { Bun.spawnSync(["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], hide); Bun.write(mark, "1"); } catch {}
}
async function launch() {
  desktopShortcut();
  if (!(await up()) && existsSync(OLLAMA_EXE)) { startOllama(); for (let i = 0; i < 20 && !(await up()); i++) await Bun.sleep(1000); } // installed already: start it quietly
  await openWindow("http://localhost:3000" + ((await up()) && (await hasModel()) ? "/" : "/setup"));
}
function openWindow(url: string) {
  if (process.platform === "win32") {
    const dirs = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA];
    const b = [...dirs.map(d => join(d ?? "", "Microsoft", "Edge", "Application", "msedge.exe")), ...dirs.map(d => join(d ?? "", "Google", "Chrome", "Application", "chrome.exe"))].find(existsSync);
    return void (b ? Bun.spawn([b, "--app=" + url, "--window-size=1400,900"]) : Bun.spawn(["cmd", "/c", "start", "", url], { windowsHide: true })); // never hide the browser window itself
  }
  Bun.spawn([process.platform === "darwin" ? "open" : "xdg-open", url]);
}
// A close notification schedules shutdown. A fresh page heartbeat cancels it.
let lastPing = 0;
let shutdownTimer: ReturnType<typeof setTimeout> | null = null;
setInterval(() => {
  if (lastPing && Date.now() - lastPing > 75000) quit();
}, 1000);

const serve = () => Bun.serve({
  port: 3000,
  async fetch(req) {
    const u = new URL(req.url), p = u.pathname, m = req.method;
    try {
      let x: RegExpMatchArray | null;
      const HTML = { headers: { "content-type": "text/html; charset=utf-8" } };
      if (p === "/") return new Response(indexHtml, HTML);
      if (p === "/setup") return new Response(setupHtml, HTML);
      if (p === "/api/ping") {
        lastPing = Date.now();
        if (shutdownTimer) {
          clearTimeout(shutdownTimer);
          shutdownTimer = null;
        }
        return J({});
      }
      if (p === "/api/bye") {
        // Give sendBeacon/fetch a moment to deliver the close response, then
        // terminate this CardUploader process so the next launch starts cleanly.
        if (shutdownTimer) clearTimeout(shutdownTimer);
        shutdownTimer = setTimeout(quit, 800);
        return J({});
      }
      if (p === "/api/setup/start") { runSetup(); return J({ ok: true }); }
      if (p === "/api/setup/state") return J({ ...S, ready: (await up()) && (await hasModel()) });
      if (p === "/api/rates") return J(rates);
      if ((x = p.match(/^\/photo\/(cards|queue)\/(\d+)\/(front|back)$/))) {
        const r: any = db.query(`select ${x[3]} b from ${x[1]} where id=?`).get(x[2]);
        return r?.b ? new Response(r.b, { headers: { "content-type": "image/jpeg" } }) : new Response("", { status: 404 });
      }
      if (p === "/api/upload" && m === "POST") { // photos taken as pairs in upload order
        const files = (await req.formData()).getAll("f") as File[];
        for (let i = 0; i < files.length; i += 2) {
          const f = new Uint8Array(await files[i].arrayBuffer()), b = files[i + 1] ? new Uint8Array(await files[i + 1].arrayBuffer()) : null;
          const id = db.run("insert into queue(status,front,back) values('processing',?,?)", [f, b]).lastInsertRowid as number;
          enqueue(id);
        }
        return J({ ok: true });
      }
      if (p === "/api/queue") return J(db.query("select id,status,game,name,number,candidates,note, back is not null hb from queue order by id").all());
      if ((x = p.match(/^\/api\/queue\/(\d+)\/(\w+)$/))) {
        const id = +x[1], act = x[2];
        const body: any = m === "POST" ? await req.json().catch(() => ({})) : {};
        if (act === "rescan") { db.run("update queue set status='processing', note=null where id=?", [id]); enqueue(id); }
        if (act === "fix") { db.run("update queue set name=?, number=?, status='processing', note=null where id=?", [body.name, body.number, id]); enqueue(id); }
        if (act === "swap") db.run("update queue set front=back, back=front where id=?", [id]);
        if (act === "delete") db.run("delete from queue where id=?", [id]);
        if (act === "pick") {
          const q: any = db.query("select * from queue where id=?").get(id);
          addCard(q.game ?? "", JSON.parse(q.candidates)[body.i], q.front, q.back);
          db.run("delete from queue where id=?", [id]);
        }
        return J({ ok: true });
      }
      if (p === "/api/cards" && m === "GET") return J(db.query("select id,game,name,set_name,number,variant,condition,quantity,nm_price,price_usd,collectr_url, front is not null hf, back is not null hb from cards order by id desc").all());
      if (p === "/api/add" && m === "POST") { // manual add: "Charizard ex 199/165"
        const { text, game } = await req.json() as any;
        const mm = text.trim().match(/^(.*?)\s+((?:[A-Za-z]+\s?)?[A-Za-z]*\d[\w-]*(?:\/\d+)?)$/);
        const [name, number] = mm ? [mm[1], mm[2]] : [text.trim(), ""];
        const rows = await lookup(name, number);
        if (!rows.length) return J({ error: "No Collectr match. Not adding unpriced." }, 404);
        addCard(game ?? "", rows[0], null, null);
        return J({ ok: true, added: rows[0].name, finishes: rows.length });
      }
      if (p === "/api/refresh" && m === "POST") { const ids: number[] | undefined = ((await req.json().catch(() => ({}))) as any).ids; for (const c of db.query("select * from cards").all() as any[]) if (!ids || ids.includes(c.id)) await refreshCard(c).catch(() => {}); return J({ at: new Date().toISOString() }); }
      if ((x = p.match(/^\/api\/cards\/(\d+)$/))) {
        const id = +x[1];
        if (m === "DELETE") { db.run("delete from cards where id=?", [id]); return J({ ok: true }); }
        if (m === "PATCH") { // condition change re-prices instantly from stored NM price
          const b: any = await req.json();
          if (b.condition) { const c: any = db.query("select nm_price from cards where id=?").get(id); db.run("update cards set condition=?, price_usd=? where id=?", [b.condition, c.nm_price == null ? null : price(c.nm_price, b.condition), id]); }
          if (b.game !== undefined) db.run("update cards set game=? where id=?", [normGame(b.game), id]);
          if (b.quantity) db.run("update cards set quantity=? where id=?", [Math.max(1, +b.quantity), id]);
          return J({ ok: true });
        }
      }
      return new Response("Not found", { status: 404 });
    } catch (e: any) { return J({ error: e.message }, 500); }
  },
});
// Start the server. If an older instance still holds the port (e.g. it is shutting down after the window was closed),
// either hand over to it (it is alive: ping it, which cancels its shutdown) or wait and take over the port.
async function boot() {
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) {
    try { serve(); ok = true; }
    catch {
      try {
        const s: any = await (await fetch("http://127.0.0.1:3000/api/setup/state", { signal: AbortSignal.timeout(2000) })).json();
        await fetch("http://127.0.0.1:3000/api/ping", { signal: AbortSignal.timeout(2000) }); // cancels its pending shutdown
        await openWindow("http://127.0.0.1:3000" + (s.ready ? "/" : "/setup"));
        process.exit(0);
      } catch {}
      if (i === 6 && process.platform === "win32") { // old copy is frozen: end other copies of this exe, then take over
        try { await Bun.spawn(["taskkill", "/F", "/IM", basename(process.execPath), "/FI", "PID ne " + process.pid], hide).exited; } catch {}
      }
      await Bun.sleep(500);
    }
  }
  if (!ok) throw new Error("Port 3000 is in use by another program. Close it and start CardUploader again.");
  launch();
}
boot();
