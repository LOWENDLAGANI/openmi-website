import type { ProjectFiles } from "./types";

export interface StarterTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  accent: string;
  files: ProjectFiles;
}

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: "saas-landing",
    name: "SaaS Launchpad",
    category: "Marketing",
    description: "Editorial product landing page with interactive pricing toggle and waitlist capture.",
    accent: "#FFB5D8",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pulse — Ship faster with calm focus</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="dot"></span>Pulse</div>
    <nav class="links">
      <a href="#features">Features</a>
      <a href="#pricing">Pricing</a>
      <button class="btn-sm" id="open-waitlist">Join Waitlist</button>
    </nav>
  </header>

  <main>
    <section class="hero">
      <span class="badge">Built with Openmi</span>
      <h1>Turn rough ideas into live products in minutes.</h1>
      <p>A clean workspace for indie makers to design, test, and ship without configuration overhead.</p>
      <form id="hero-form" class="waitlist-form">
        <input id="hero-email" type="email" placeholder="you@studio.dev" required />
        <button type="submit">Get Early Access</button>
      </form>
      <p id="form-status" class="status" aria-live="polite"></p>
    </section>

    <section id="features" class="grid">
      <article class="card">
        <h3>Instant Live Preview</h3>
        <p>See every edit render live across desktop, tablet, and mobile viewports.</p>
      </article>
      <article class="card">
        <h3>One-Click Subdomains</h3>
        <p>Publish straight to a custom subdomain and share your work in seconds.</p>
      </article>
      <article class="card">
        <h3>Zero-Friction Remix</h3>
        <p>Let visitors fork your template into their own workspace with one tap.</p>
      </article>
    </section>

    <section id="pricing" class="pricing">
      <div class="pricing-head">
        <h2>Simple pricing</h2>
        <div class="toggle" role="tablist">
          <button type="button" class="active" data-billing="monthly">Monthly</button>
          <button type="button" data-billing="yearly">Yearly (-20%)</button>
        </div>
      </div>
      <div class="tier-row">
        <div class="tier">
          <div class="tier-name">Starter</div>
          <div class="price">$0<span>/mo</span></div>
          <p>Static sites, templates, and custom subdomains.</p>
        </div>
        <div class="tier featured">
          <div class="tier-name">Pro</div>
          <div class="price" id="pro-price">$19<span>/mo</span></div>
          <p>Full-stack Postgres, RLS policies, and priority models.</p>
        </div>
      </div>
    </section>
  </main>

  <script src="app.js" defer></script>
</body>
</html>`,
      "styles.css": `:root {
  --bg: #faf9f5;
  --surface: #ffffff;
  --ink: #141417;
  --muted: #5a5a66;
  --border: #e5e4df;
  --pink: #ffb5d8;
  --lime: #c6ff4d;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif;
  background: var(--bg);
  color: var(--ink);
  line-height: 1.55;
}
.nav {
  max-width: 980px;
  margin: 0 auto;
  padding: 20px 24px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.brand { font-weight: 700; display: flex; align-items: center; gap: 8px; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--lime); border: 1.5px solid var(--ink); }
.links { display: flex; align-items: center; gap: 18px; }
.links a { color: var(--muted); text-decoration: none; font-size: 14px; font-weight: 500; }
.btn-sm {
  border: 1px solid var(--ink); background: var(--ink); color: #fff;
  padding: 8px 14px; border-radius: 999px; font-size: 13px; font-weight: 600; cursor: pointer;
}
.hero {
  max-width: 720px; margin: 48px auto 32px; padding: 0 24px; text-align: center;
}
.badge {
  display: inline-block; padding: 5px 12px; border-radius: 999px;
  background: #fff0f7; color: #9d174d; font-size: 12px; font-weight: 600;
}
.hero h1 { font-size: clamp(32px, 5vw, 52px); line-height: 1.08; letter-spacing: -0.03em; margin: 16px 0; }
.hero p { color: var(--muted); font-size: 17px; margin: 0 auto 24px; max-width: 540px; }
.waitlist-form { display: flex; gap: 8px; max-width: 440px; margin: 0 auto; }
.waitlist-form input {
  flex: 1; padding: 12px 16px; border-radius: 999px; border: 1px solid var(--border);
  background: var(--surface); font-size: 14px;
}
.waitlist-form button {
  padding: 12px 20px; border-radius: 999px; border: none;
  background: var(--ink); color: #fff; font-weight: 600; cursor: pointer;
}
.status { font-size: 13px; color: #166534; min-height: 20px; margin-top: 10px; }
.grid {
  max-width: 980px; margin: 40px auto; padding: 0 24px;
  display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px;
}
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 22px;
}
.card h3 { margin: 0 0 8px; font-size: 16px; }
.card p { margin: 0; color: var(--muted); font-size: 14px; }
.pricing { max-width: 760px; margin: 48px auto 72px; padding: 0 24px; }
.pricing-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; flex-wrap: wrap; gap: 12px; }
.toggle { display: inline-flex; background: #ecebe6; padding: 4px; border-radius: 999px; gap: 4px; }
.toggle button {
  border: none; background: transparent; padding: 6px 14px; border-radius: 999px; font-size: 13px; font-weight: 600; cursor: pointer;
}
.toggle button.active { background: var(--surface); box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
.tier-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
.tier { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 24px; }
.tier.featured { border-color: var(--ink); background: linear-gradient(180deg, #fff 0%, #fff7fb 100%); }
.tier-name { font-weight: 600; font-size: 14px; color: var(--muted); }
.price { font-size: 36px; font-weight: 700; margin: 8px 0; }
.price span { font-size: 14px; font-weight: 500; color: var(--muted); }`,
      "app.js": `const form = document.getElementById("hero-form");
const emailInput = document.getElementById("hero-email");
const statusEl = document.getElementById("form-status");
const proPrice = document.getElementById("pro-price");

document.getElementById("open-waitlist")?.addEventListener("click", () => {
  emailInput?.focus();
});

form?.addEventListener("submit", (e) => {
  e.preventDefault();
  const email = emailInput.value.trim();
  if (!email) return;
  const saved = JSON.parse(localStorage.getItem("pulse_waitlist") || "[]");
  if (!saved.includes(email)) saved.push(email);
  localStorage.setItem("pulse_waitlist", JSON.stringify(saved));
  statusEl.textContent = "You're on the list! (" + saved.length + " makers joined)";
  emailInput.value = "";
});

document.querySelectorAll(".toggle button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".toggle button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const yearly = btn.dataset.billing === "yearly";
    proPrice.innerHTML = yearly ? "$15<span>/mo</span>" : "$19<span>/mo</span>";
  });
});`,
    },
  },
  {
    id: "kanban-board",
    name: "Task Kanban",
    category: "Productivity",
    description: "Interactive 3-column Kanban board with localStorage persistence and quick task creation.",
    accent: "#C6FF4D",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>FlowBoard — Clean Kanban</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <div class="shell">
    <header class="top">
      <div>
        <h1>FlowBoard</h1>
        <p>Click arrows to move cards across columns.</p>
      </div>
      <form id="add-form" class="add-form">
        <input id="task-input" placeholder="Add a new task..." required />
        <button type="submit">Add</button>
      </form>
    </header>
    <main class="board" id="board"></main>
  </div>
  <script src="app.js" defer></script>
</body>
</html>`,
      "styles.css": `* { box-sizing: border-box; }
body { margin: 0; font-family: Inter, system-ui, sans-serif; background: #111216; color: #f4f4f6; }
.shell { max-width: 1080px; margin: 0 auto; padding: 28px 20px; }
.top { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; margin-bottom: 24px; }
.top h1 { margin: 0; font-size: 24px; }
.top p { margin: 4px 0 0; color: #9a9aa8; font-size: 13px; }
.add-form { display: flex; gap: 8px; }
.add-form input {
  padding: 10px 14px; border-radius: 10px; border: 1px solid #2b2d38; background: #1a1c24; color: #fff; min-width: 220px;
}
.add-form button {
  padding: 10px 16px; border-radius: 10px; border: none; background: #c6ff4d; color: #141417; font-weight: 700; cursor: pointer;
}
.board { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; }
.col { background: #181a22; border: 1px solid #262936; border-radius: 16px; padding: 14px; min-height: 360px; }
.col-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; font-weight: 600; font-size: 14px; }
.count { background: #262936; padding: 2px 8px; border-radius: 999px; font-size: 12px; color: #b4b6c4; }
.card {
  background: #212430; border: 1px solid #2f3344; border-radius: 12px; padding: 12px; margin-bottom: 10px;
}
.card-title { font-size: 14px; margin-bottom: 10px; }
.card-actions { display: flex; gap: 6px; justify-content: flex-end; }
.card-actions button {
  border: 1px solid #35394d; background: #181a22; color: #d8dae6; border-radius: 8px; padding: 4px 8px; font-size: 12px; cursor: pointer;
}
.card-actions button:hover { border-color: #ffb5d8; color: #ffb5d8; }`,
      "app.js": `const COLS = [
  { id: "todo", label: "To Do" },
  { id: "doing", label: "In Progress" },
  { id: "done", label: "Done" },
];
const KEY = "openmi_flowboard_tasks";
let tasks = JSON.parse(localStorage.getItem(KEY) || "null") || [
  { id: "1", title: "Design landing page hero", col: "todo" },
  { id: "2", title: "Wire self-healing preview", col: "doing" },
  { id: "3", title: "Publish to *.openmi.space", col: "done" },
];

function save() { localStorage.setItem(KEY, JSON.stringify(tasks)); }

function move(id, dir) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  const idx = COLS.findIndex((c) => c.id === t.col);
  const next = idx + dir;
  if (next >= 0 && next < COLS.length) {
    t.col = COLS[next].id;
    save();
    render();
  }
}

function removeTask(id) {
  tasks = tasks.filter((x) => x.id !== id);
  save();
  render();
}

function render() {
  const board = document.getElementById("board");
  board.innerHTML = COLS.map((col, ci) => {
    const items = tasks.filter((t) => t.col === col.id);
    return \`<section class="col">
      <div class="col-head"><span>\${col.label}</span><span class="count">\${items.length}</span></div>
      \${items.map((t) => \`<article class="card">
        <div class="card-title">\${t.title.replace(/</g, "&lt;")}</div>
        <div class="card-actions">
          \${ci > 0 ? \`<button data-act="prev" data-id="\${t.id}">←</button>\` : ""}
          \${ci < COLS.length - 1 ? \`<button data-act="next" data-id="\${t.id}">→</button>\` : ""}
          <button data-act="del" data-id="\${t.id}">×</button>
        </div>
      </article>\`).join("")}
    </section>\`;
  }).join("");
}

document.getElementById("board").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const { act, id } = btn.dataset;
  if (act === "prev") move(id, -1);
  if (act === "next") move(id, 1);
  if (act === "del") removeTask(id);
});

document.getElementById("add-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("task-input");
  const title = input.value.trim();
  if (!title) return;
  tasks.unshift({ id: String(Date.now()), title, col: "todo" });
  input.value = "";
  save();
  render();
});

render();`,
    },
  },
  {
    id: "link-in-bio",
    name: "Creator Bio Card",
    category: "Personal",
    description: "Minimal creator profile with animated gradient avatar, social links, and copyable email.",
    accent: "#FFB5D8",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Aina — Indie Builder</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="card">
    <div class="avatar">A</div>
    <h1>Aina Rahman</h1>
    <p class="bio">Building tiny web tools &amp; AI apps from Kuala Lumpur.</p>
    <div class="links">
      <a href="https://github.com" target="_blank" rel="noopener">GitHub Projects <span>↗</span></a>
      <a href="https://www.openmi.space" target="_blank" rel="noopener">My Openmi Apps <span>↗</span></a>
      <button type="button" id="copy-email">Copy Email: aina@studio.dev <span id="copy-tag">Copy</span></button>
    </div>
  </main>
  <script src="app.js" defer></script>
</body>
</html>`,
      "styles.css": `* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  font-family: Inter, system-ui, sans-serif;
  background: radial-gradient(circle at top left, #ffe4f1, #faf9f5 55%, #f0ffd4);
  color: #141417;
}
.card {
  width: 100%; max-width: 400px; background: rgba(255,255,255,0.92);
  border: 1px solid #e5e5e7; border-radius: 24px; padding: 32px 24px; text-align: center;
  box-shadow: 0 20px 50px rgba(20,20,23,0.08);
}
.avatar {
  width: 72px; height: 72px; margin: 0 auto 14px; border-radius: 50%;
  background: linear-gradient(135deg, #ffb5d8, #c6ff4d);
  display: grid; place-items: center; font-weight: 800; font-size: 28px;
}
h1 { margin: 0 0 6px; font-size: 22px; }
.bio { margin: 0 0 24px; color: #52525b; font-size: 14px; }
.links { display: flex; flex-direction: column; gap: 10px; }
.links a, .links button {
  width: 100%; display: flex; justify-content: space-between; align-items: center;
  padding: 13px 16px; border-radius: 14px; border: 1px solid #e5e5e7;
  background: #fff; color: #141417; text-decoration: none; font-size: 14px; font-weight: 600; cursor: pointer;
  transition: transform 0.12s ease, border-color 0.12s ease;
}
.links a:hover, .links button:hover { transform: translateY(-2px); border-color: #141417; }`,
      "app.js": `document.getElementById("copy-email")?.addEventListener("click", async () => {
  const tag = document.getElementById("copy-tag");
  try {
    await navigator.clipboard.writeText("aina@studio.dev");
    tag.textContent = "Copied!";
  } catch {
    tag.textContent = "aina@studio.dev";
  }
  setTimeout(() => { tag.textContent = "Copy"; }, 1800);
});`,
    },
  },
  {
    id: "expense-splitter",
    name: "Bill Splitter",
    category: "Utility",
    description: "Instant RM / USD group bill splitter with tip presets and per-person breakdown.",
    accent: "#C6FF4D",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SplitFast — Group Bill Calculator</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="wrap">
    <h1>SplitFast</h1>
    <label>Total Bill (RM)
      <input id="bill" type="number" min="0" step="0.5" value="128.00" />
    </label>
    <label>People
      <input id="people" type="number" min="1" max="50" value="4" />
    </label>
    <div class="tips">
      <button type="button" data-tip="0">0%</button>
      <button type="button" class="active" data-tip="10">10%</button>
      <button type="button" data-tip="15">15%</button>
    </div>
    <section class="result">
      <div><span>Each pays</span><strong id="per-person">RM 35.20</strong></div>
      <div><span>Total w/ service</span><strong id="grand-total">RM 140.80</strong></div>
    </section>
  </main>
  <script src="app.js" defer></script>
</body>
</html>`,
      "styles.css": `* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f6f7; font-family: Inter, sans-serif; padding: 20px; }
.wrap { width: 100%; max-width: 380px; background: #fff; border: 1px solid #e5e5e7; border-radius: 20px; padding: 26px; }
h1 { margin: 0 0 18px; font-size: 22px; }
label { display: block; font-size: 13px; font-weight: 600; color: #4a4a52; margin-bottom: 14px; }
input { width: 100%; margin-top: 6px; padding: 11px 12px; border-radius: 10px; border: 1px solid #d4d4d8; font-size: 16px; }
.tips { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 18px; }
.tips button { padding: 10px; border-radius: 10px; border: 1px solid #d4d4d8; background: #fff; font-weight: 600; cursor: pointer; }
.tips button.active { background: #141417; color: #c6ff4d; border-color: #141417; }
.result { background: #141417; color: #fff; border-radius: 14px; padding: 16px; display: grid; gap: 10px; }
.result div { display: flex; justify-content: space-between; align-items: center; }
.result span { color: #a1a1aa; font-size: 13px; }
.result strong { font-size: 20px; color: #c6ff4d; }`,
      "app.js": `let tipPct = 10;
const billEl = document.getElementById("bill");
const peopleEl = document.getElementById("people");
const perEl = document.getElementById("per-person");
const totalEl = document.getElementById("grand-total");

function calc() {
  const bill = Math.max(0, parseFloat(billEl.value) || 0);
  const people = Math.max(1, parseInt(peopleEl.value, 10) || 1);
  const grand = bill * (1 + tipPct / 100);
  perEl.textContent = "RM " + (grand / people).toFixed(2);
  totalEl.textContent = "RM " + grand.toFixed(2);
}

billEl.addEventListener("input", calc);
peopleEl.addEventListener("input", calc);
document.querySelectorAll(".tips button").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll(".tips button").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    tipPct = Number(b.dataset.tip || 0);
    calc();
  });
});
calc();`,
    },
  },
  {
    id: "pomodoro-focus",
    name: "Focus Timer",
    category: "Study",
    description: "Minimal Pomodoro timer with Focus / Short Break modes and session counter.",
    accent: "#FFB5D8",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CalmFocus — Pomodoro</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="box">
    <div class="modes">
      <button type="button" class="active" data-min="25">Focus 25m</button>
      <button type="button" data-min="5">Break 5m</button>
    </div>
    <div class="clock" id="clock">25:00</div>
    <div class="controls">
      <button type="button" id="toggle-btn" class="primary">Start</button>
      <button type="button" id="reset-btn">Reset</button>
    </div>
    <p class="meta">Completed sessions: <strong id="sessions">0</strong></p>
  </main>
  <script src="app.js" defer></script>
</body>
</html>`,
      "styles.css": `* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0d0d11; color: #f4f4f6; font-family: Inter, sans-serif; }
.box { width: 340px; background: #16171f; border: 1px solid #282a36; border-radius: 24px; padding: 28px; text-align: center; }
.modes { display: inline-flex; gap: 6px; background: #0d0d11; padding: 4px; border-radius: 999px; margin-bottom: 24px; }
.modes button { border: none; background: transparent; color: #9a9aa8; padding: 7px 14px; border-radius: 999px; font-weight: 600; cursor: pointer; }
.modes button.active { background: #ffb5d8; color: #141417; }
.clock { font-family: "JetBrains Mono", monospace; font-size: 56px; font-weight: 700; letter-spacing: -0.04em; margin-bottom: 24px; }
.controls { display: flex; gap: 10px; justify-content: center; }
.controls button { padding: 11px 22px; border-radius: 999px; border: 1px solid #2f3242; background: #21232e; color: #fff; font-weight: 600; cursor: pointer; }
.controls button.primary { background: #c6ff4d; color: #141417; border-color: #c6ff4d; }
.meta { margin: 20px 0 0; font-size: 13px; color: #9a9aa8; }`,
      "app.js": `let duration = 25 * 60;
let remaining = duration;
let timer = null;
let sessions = 0;

const clockEl = document.getElementById("clock");
const toggleBtn = document.getElementById("toggle-btn");
const sessionsEl = document.getElementById("sessions");

function draw() {
  const m = String(Math.floor(remaining / 60)).padStart(2, "0");
  const s = String(remaining % 60).padStart(2, "0");
  clockEl.textContent = m + ":" + s;
}

function stop() {
  clearInterval(timer);
  timer = null;
  toggleBtn.textContent = "Start";
}

toggleBtn.addEventListener("click", () => {
  if (timer) { stop(); return; }
  toggleBtn.textContent = "Pause";
  timer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      stop();
      sessions += 1;
      sessionsEl.textContent = String(sessions);
      remaining = duration;
    }
    draw();
  }, 1000);
});

document.getElementById("reset-btn").addEventListener("click", () => {
  stop();
  remaining = duration;
  draw();
});

document.querySelectorAll(".modes button").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll(".modes button").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    stop();
    duration = Number(b.dataset.min) * 60;
    remaining = duration;
    draw();
  });
});

draw();`,
    },
  },
  {
    id: "blank-canvas",
    name: "Blank Canvas",
    category: "Starter",
    description: "Clean HTML/CSS/JS starter ready for any custom prompt or full-stack Supabase app.",
    accent: "#D9D9D9",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>New Openmi App</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="center">
    <span class="chip">Openmi Canvas</span>
    <h1>Ready to build.</h1>
    <p>Describe what you want in the prompt bar on the left and watch it come alive.</p>
  </main>
  <script src="app.js" defer></script>
</body>
</html>`,
      "styles.css": `body {
  margin: 0; min-height: 100vh; display: grid; place-items: center;
  font-family: Inter, system-ui, sans-serif; background: #faf9f5; color: #141417;
}
.center { text-align: center; padding: 24px; max-width: 440px; }
.chip { display: inline-block; padding: 4px 12px; border-radius: 999px; background: #fff0f7; color: #9d174d; font-size: 12px; font-weight: 600; }
h1 { margin: 14px 0 8px; font-size: 32px; letter-spacing: -0.02em; }
p { margin: 0; color: #52525b; font-size: 15px; }`,
      "app.js": `console.log("Openmi workspace ready.");`,
    },
  },
];
