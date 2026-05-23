/* ============================================================
   SIGMACARS — Каталог с цени · бекенд (Node.js / Express)
   ------------------------------------------------------------
   • Раздава приложението от папка public/
   • API за каталога: GET (публично) и PUT (с админ парола)
   • Съхранение: Postgres (ако има DATABASE_URL) или локален
     файл data.json (за тест без база).
   • При стартиране ДОБАВЯ новите модели от seed-catalog.json,
     без да трие въведените цени — обновяването е добавящо.

   Настройки чрез environment variables (в Koyeb):
     ADMIN_PASSWORD — парола за админ режим (задължителна онлайн)
     DATABASE_URL   — connection string на Postgres базата
     PORT           — порт (Koyeb го задава автоматично)
   ============================================================ */
"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 8000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "sigma2026";
const USE_DB = !!process.env.DATABASE_URL;
const DATA_FILE = path.join(__dirname, "data.json");
const SEED_FILE = path.join(__dirname, "seed-catalog.json");

if (!process.env.ADMIN_PASSWORD) {
  console.warn("⚠  ADMIN_PASSWORD не е зададена — ползва се стойност по подразбиране. Задайте я в Koyeb!");
}

/* ---- Зареждане на seed каталога (289-те модела) ---- */
let SEED = [];
try {
  SEED = JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
  if (!Array.isArray(SEED)) throw new Error("seed-catalog.json не е масив");
} catch (e) {
  console.error("Грешка при четене на seed-catalog.json:", e.message);
  SEED = [];
}
const SEED_IDS = new Set(SEED.map(m => m && m.id).filter(Boolean));

/* ============================================================
   СЛОЙ ЗА СЪХРАНЕНИЕ
   state = { models: [...], deleted: [...] }
   ============================================================ */
let pool = null;

async function storageInit() {
  if (USE_DB) {
    const { Pool } = require("pg");
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }
    });
    await pool.query(
      `CREATE TABLE IF NOT EXISTS catalog_store (
         id INT PRIMARY KEY,
         data JSONB NOT NULL,
         updated_at TIMESTAMPTZ DEFAULT now()
       )`
    );
    console.log("Съхранение: Postgres база данни.");
  } else {
    console.log("Съхранение: локален файл data.json (тестов режим без база).");
  }
}

async function storageGet() {
  if (USE_DB) {
    const r = await pool.query("SELECT data FROM catalog_store WHERE id = 1");
    return r.rows[0] ? r.rows[0].data : null;
  }
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch (e) {
    return null;
  }
}

async function storageSet(state) {
  if (USE_DB) {
    await pool.query(
      `INSERT INTO catalog_store (id, data, updated_at)
       VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET data = $1, updated_at = now()`,
      [JSON.stringify(state)]
    );
  } else {
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
  }
}

/* ============================================================
   ДОБАВЯЩО ОБНОВЯВАНЕ ПРИ СТАРТИРАНЕ
   Новите модели от seed-catalog.json се добавят към базата,
   без да трият въведените цени. Изтрити модели не се връщат.
   ============================================================ */
async function bootMerge() {
  let state = await storageGet();
  if (!state || !Array.isArray(state.models)) {
    state = { models: [], deleted: [] };
  }
  if (!Array.isArray(state.deleted)) state.deleted = [];

  const have = new Set(state.models.map(m => m && m.id).filter(Boolean));
  const deleted = new Set(state.deleted);
  let added = 0;
  for (const m of SEED) {
    if (m && m.id && !have.has(m.id) && !deleted.has(m.id)) {
      state.models.push(JSON.parse(JSON.stringify(m)));
      added++;
    }
  }
  await storageSet(state);
  console.log(`Каталог: ${state.models.length} модела (${added} новодобавени от seed).`);
  return state;
}

/* ============================================================
   HTTP СЪРВЪР
   ============================================================ */
const app = express();
app.use(express.json({ limit: "8mb" }));
app.use(express.static(path.join(__dirname, "public")));

/* --- Публично: четене на каталога --- */
app.get("/api/catalog", async (req, res) => {
  try {
    const state = (await storageGet()) || { models: [] };
    res.json({ models: state.models || [], count: (state.models || []).length });
  } catch (e) {
    console.error("GET /api/catalog:", e.message);
    res.status(500).json({ error: "Грешка при четене на каталога." });
  }
});

/* --- Проверка на админ паролата --- */
app.post("/api/login", (req, res) => {
  const pass = req.body && req.body.password;
  if (pass === ADMIN_PASSWORD) res.json({ ok: true });
  else res.status(401).json({ ok: false, error: "Грешна парола." });
});

/* --- Защитено: запис на каталога (само с админ парола) --- */
app.put("/api/catalog", async (req, res) => {
  if (req.get("x-admin-password") !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Грешна или липсваща парола." });
  }
  const models = req.body && req.body.models;
  if (!Array.isArray(models)) {
    return res.status(400).json({ error: "Очаква се { models: [...] }." });
  }
  if (models.some(m => !m || !m.id)) {
    return res.status(400).json({ error: "Всеки модел трябва да има id." });
  }
  try {
    // deleted = фабрични модели, които вече ги няма в каталога —
    // отбелязват се, за да не се връщат при следващо стартиране.
    const ids = new Set(models.map(m => m.id));
    const deleted = [...SEED_IDS].filter(id => !ids.has(id));
    await storageSet({ models, deleted });
    res.json({ ok: true, count: models.length });
  } catch (e) {
    console.error("PUT /api/catalog:", e.message);
    res.status(500).json({ error: "Грешка при запис на каталога." });
  }
});

/* --- Резервен маршрут: приложението --- */
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

/* ---- Старт ---- */
(async () => {
  try {
    await storageInit();
    await bootMerge();
    app.listen(PORT, () => console.log(`Sigmacars каталог работи на порт ${PORT}`));
  } catch (e) {
    console.error("Грешка при стартиране:", e);
    process.exit(1);
  }
})();
