#!/usr/bin/env node
// Monthly SaludOnNet → MedConnect catalogue sync.
//
//   node scripts/sync-son-prices.mjs            # dry run: report only
//   node scripts/sync-son-prices.mjs --apply    # write to MedConnect DB
//   node scripts/sync-son-prices.mjs --apply --force   # ignore "already ran this month"
//   add --skip-delist to update prices without closing/reopening clinics
//
// What it does (see scripts/lib/son-price-sync.mjs for the rules):
//   1. Updates clinic_procedures.price from SonMarketplace.ProductMaps.
//   2. Removes services SON no longer sells and adds new ones for clinics we
//      already sell (it never activates clinics that have no prices).
//   3. Sets partnership_status='closed' on clinics no longer published in SON
//      (they vanish from search and stop selling), and reopens clinics this
//      sync closed if they come back.
//
// SON is read-only: every SON statement goes through sonSelect(), which
// refuses anything that is not a SELECT. Credentials come from env vars only.
//
// Env: AZURE_SQL_SERVER, AZURE_SQL_DATABASE, AZURE_SQL_USER, AZURE_SQL_PASSWORD
//      SON_MARKET_SERVER, SON_MARKET_DATABASE, SON_MARKET_USER, SON_MARKET_PASSWORD
//      optional: RESEND_API_KEY, RESEND_FROM_EMAIL, SYNC_REPORT_TO_EMAIL (comma list),
//                GITHUB_STEP_SUMMARY

import fs from 'node:fs';
import sql from 'mssql';
import { computeSyncPlan, SYNC_NOTE_MARKER } from './lib/son-price-sync.mjs';

const APPLY = process.argv.includes('--apply');
const FORCE = process.argv.includes('--force');
const SKIP_DELIST = process.argv.includes('--skip-delist');
const MODE = APPLY ? 'apply' : 'dry-run';

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

const madridMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit' }).format(new Date());
const madridToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());

async function connect(prefix) {
  const pool = new sql.ConnectionPool({
    server: requireEnv(`${prefix}_SERVER`),
    database: requireEnv(`${prefix}_DATABASE`),
    user: requireEnv(`${prefix}_USER`),
    password: requireEnv(`${prefix}_PASSWORD`),
    options: { encrypt: true },
    connectionTimeout: 60000,
    requestTimeout: 300000,
  });
  return pool.connect();
}

async function sonSelect(pool, text) {
  if (!/^\s*select\s/i.test(text)) throw new Error('SON is read-only: only SELECT allowed');
  return (await pool.request().query(text)).recordset;
}

async function ensureRunsTable(mc) {
  await mc.request().query(`
    IF OBJECT_ID('son_sync_runs') IS NULL
    CREATE TABLE son_sync_runs (
      id INT IDENTITY PRIMARY KEY,
      started_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
      finished_at DATETIME2 NULL,
      run_month CHAR(7) NOT NULL,
      mode NVARCHAR(10) NOT NULL,
      status NVARCHAR(10) NOT NULL,
      summary NVARCHAR(MAX) NULL
    )`);
}

async function bulkTemp(tx, name, columns, rows) {
  const table = new sql.Table(name);
  table.create = true;
  for (const [col, type] of columns) table.columns.add(col, type, { nullable: true });
  for (const r of rows) table.rows.add(...columns.map(([col]) => r[col]));
  if (rows.length) await new sql.Request(tx).bulk(table);
  // Empty set: create the table with a plain batch. query() goes through
  // sp_executesql, whose #temp tables vanish when the call returns.
  else await new sql.Request(tx).batch(`CREATE TABLE ${name} (${columns.map(([c]) => `${c} NVARCHAR(400)`).join(',')})`);
}

async function applyPlan(mc, plan, today) {
  const tx = new sql.Transaction(mc);
  await tx.begin();
  try {
    const slug = sql.NVarChar(400);
    await bulkTemp(tx, '#upd', [['clinic_id', sql.Int], ['slug', slug], ['price', sql.Decimal(10, 2)]],
      plan.priceUpdates.map((u) => ({ clinic_id: u.clinicId, slug: u.slug, price: u.newPrice })));
    await bulkTemp(tx, '#del', [['clinic_id', sql.Int], ['slug', slug]],
      plan.removals.map((r) => ({ clinic_id: r.clinicId, slug: r.slug })));
    await bulkTemp(tx, '#ins', [['clinic_id', sql.Int], ['slug', slug], ['name', sql.NVarChar(400)], ['spec_slug', sql.NVarChar(200)], ['spec_name', sql.NVarChar(200)], ['price', sql.Decimal(10, 2)]],
      plan.inserts.map((i) => ({ clinic_id: i.clinicId, slug: i.slug, name: i.name, spec_slug: i.specialtySlug, spec_name: i.specialtyName, price: i.price })));
    await bulkTemp(tx, '#close', [['id', sql.Int]], plan.toClose.map((c) => ({ id: c.id })));
    await bulkTemp(tx, '#reopen', [['id', sql.Int]], plan.toReopen.map((c) => ({ id: c.id })));
    await bulkTemp(tx, '#details', [['id', sql.Int], ['name', sql.NVarChar(400)], ['address', sql.NVarChar(400)]],
      (plan.detailUpdates || []).map((d) => ({ id: d.id, name: d.name, address: d.address })));

    const r = new sql.Request(tx);
    r.input('closeNote', sql.NVarChar(500), `${SYNC_NOTE_MARKER} ${today}: no publicada en SaludOnNet; deslistada automáticamente.`);
    r.input('reopenNote', sql.NVarChar(500), `${SYNC_NOTE_MARKER} ${today}: vuelve a estar publicada en SaludOnNet; reactivada.`);
    const res = await r.query(`
      UPDATE cp SET cp.price = u.price
        FROM clinic_procedures cp JOIN #upd u ON u.clinic_id = cp.clinic_id AND u.slug = cp.procedure_slug;
      DELETE cp
        FROM clinic_procedures cp JOIN #del d ON d.clinic_id = cp.clinic_id AND d.slug = cp.procedure_slug;
      INSERT INTO clinic_procedures (clinic_id, procedure_slug, procedure_name, specialty_slug, specialty_name, price, created_at)
        SELECT clinic_id, slug, name, spec_slug, spec_name, price, SYSUTCDATETIME() FROM #ins;
      UPDATE clinics SET partnership_status = 'closed', partnership_decided_at = SYSUTCDATETIME(), partnership_notes = @closeNote
        WHERE id IN (SELECT id FROM #close);
      UPDATE clinics SET partnership_status = 'pending', partnership_decided_at = SYSUTCDATETIME(), partnership_notes = @reopenNote
        WHERE id IN (SELECT id FROM #reopen) AND partnership_status = 'closed';
      UPDATE c SET c.name = COALESCE(d.name, c.name), c.address = COALESCE(d.address, c.address), c.updated_at = SYSUTCDATETIME()
        FROM clinics c JOIN #details d ON d.id = c.id;
    `);
    await tx.commit();
    return res.rowsAffected;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

async function upcomingBookingsAt(mc, clinicIds, today) {
  if (!clinicIds.length) return [];
  const ids = clinicIds.filter(Number.isInteger).join(',');
  const r = await mc.request().input('today', sql.NVarChar(20), today).query(`
    SELECT id, provider_id, provider_name, slot_date, slot_time, status, amount
    FROM bookings
    WHERE provider_id IN (${ids}) AND slot_date >= @today
      AND status NOT IN ('refunded','cancelled','pending_payment')
    ORDER BY slot_date`);
  return r.recordset;
}

function renderReport({ plan, mode, rowsAffected, upcoming, month }) {
  const s = plan.stats;
  const up = plan.priceUpdates.filter((u) => u.oldPrice != null && u.newPrice > u.oldPrice).length;
  const down = plan.priceUpdates.filter((u) => u.oldPrice != null && u.newPrice < u.oldPrice).length;
  const lines = [
    `# Sincronización SaludOnNet → MedConnect (${month}, ${mode})`,
    '',
    `- Precios en SaludOnNet: ${s.sonPrices} (${s.sonPricedProviders} centros); centros publicados: ${s.sonPublishedProviders}`,
    `- Clínicas MedConnect con precio: ${s.mcPricedClinics}; clínicas listadas: ${s.listedClinics}`,
    `- Precios cambiados: **${plan.priceUpdates.length}** (${up} suben, ${down} bajan)`,
    `- Servicios retirados (ya no se venden en SaludOnNet): **${plan.removals.length}**`,
    `- Servicios nuevos añadidos: **${plan.inserts.length}**`,
    `- Clínicas deslistadas (no publicadas en SaludOnNet): **${plan.toClose.length}**`,
    `- Clínicas reactivadas: **${plan.toReopen.length}**`,
    `- Clínicas con nombre o dirección actualizados: **${(plan.detailUpdates || []).length}**`,
  ];
  if (rowsAffected) lines.push(`- Filas escritas: ${JSON.stringify(rowsAffected)}`);
  if (upcoming.length) {
    lines.push('', '## ⚠️ Reservas pagadas futuras en clínicas deslistadas (Operaciones debe recolocar o devolver)');
    for (const b of upcoming) lines.push(`- ${b.slot_date} ${b.slot_time} · ${b.provider_name} (id ${b.provider_id}) · ${b.status} · ${b.amount} € · ${b.id}`);
  }
  if (plan.toClose.length) {
    lines.push('', '## Clínicas deslistadas');
    for (const c of plan.toClose.slice(0, 500)) lines.push(`- ${c.id} · ${c.name || ''} · ${c.city || ''}`);
  }
  const renamed = (plan.detailUpdates || []).filter((d) => d.name);
  if (renamed.length) {
    lines.push('', '## Clínicas renombradas');
    for (const d of renamed) lines.push(`- ${d.id} · ${d.oldName || ''} → ${d.name}`);
  }
  if (plan.toReopen.length) {
    lines.push('', '## Clínicas reactivadas');
    for (const c of plan.toReopen) lines.push(`- ${c.id} · ${c.name || ''} · ${c.city || ''}`);
  }
  return lines.join('\n');
}

async function sendReport(markdown, subject) {
  const key = process.env.RESEND_API_KEY;
  const to = (process.env.SYNC_REPORT_TO_EMAIL || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!key || !to.length) return;
  const html = `<pre style="font-family:system-ui,sans-serif;white-space:pre-wrap">${markdown.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.RESEND_FROM_EMAIL || 'Med Connect <onboarding@resend.dev>', to, subject, html }),
  });
  if (!res.ok) console.error('report email failed', res.status, await res.text());
}

async function main() {
  const month = madridMonth();
  const today = madridToday();
  const mc = await connect('AZURE_SQL');
  await ensureRunsTable(mc);

  if (APPLY && !FORCE) {
    const done = await mc.request().input('m', sql.Char(7), month)
      .query(`SELECT TOP 1 id FROM son_sync_runs WHERE run_month = @m AND mode = 'apply' AND status = 'ok'`);
    if (done.recordset.length) {
      console.log(`Already synced for ${month}; nothing to do.`);
      await mc.close();
      return;
    }
  }

  const runId = (await mc.request().input('m', sql.Char(7), month).input('mode', sql.NVarChar(10), MODE)
    .query(`INSERT INTO son_sync_runs (run_month, mode, status) OUTPUT INSERTED.id VALUES (@m, @mode, 'running')`)).recordset[0].id;
  const finish = (status, summary) => mc.request().input('id', sql.Int, runId).input('st', sql.NVarChar(10), status).input('sum', sql.NVarChar(sql.MAX), summary)
    .query(`UPDATE son_sync_runs SET status = @st, summary = @sum, finished_at = SYSUTCDATETIME() WHERE id = @id`);

  try {
    const son = await connect('SON_MARKET');
    const sonPrices = await sonSelect(son, 'SELECT ProviderId, ServiceForSaleId, Price, ProviderName, Address FROM ProductMaps');
    const sonProducts = await sonSelect(son, 'SELECT ProviderId, ProcedureId, ProcedureName, PackId, PackName, SpecialtyId, SpecialtyName FROM Products');
    await son.close();

    const clinics = (await mc.request().query('SELECT id, son_id, name, city, address, partnership_status, partnership_notes FROM clinics')).recordset;
    const procedures = (await mc.request().query('SELECT clinic_id, procedure_slug, price FROM clinic_procedures')).recordset;

    const plan = computeSyncPlan({ sonPrices, sonProducts, clinics, procedures });
    if (SKIP_DELIST) { plan.toClose = []; plan.toReopen = []; }
    if (plan.errors.length) throw new Error(`Sanity check failed: ${plan.errors.join('; ')}`);

    let rowsAffected = null;
    if (APPLY) rowsAffected = await applyPlan(mc, plan, today);
    const upcoming = await upcomingBookingsAt(mc, plan.toClose.map((c) => c.id), today);

    const report = renderReport({ plan, mode: MODE, rowsAffected, upcoming, month });
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n');
    await finish('ok', report.slice(0, 100000));
    if (APPLY) await sendReport(report, `MedConnect · precios SaludOnNet sincronizados (${month})`);
  } catch (err) {
    console.error(err);
    await finish('error', String(err?.stack || err).slice(0, 4000)).catch(() => {});
    process.exitCode = 1;
  } finally {
    await mc.close();
  }
}

main();
