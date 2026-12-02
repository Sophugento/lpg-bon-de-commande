// Weekly recap emails (Thursday 18:00, Swiss time): orders from last Thursday 18:00 to now,
// one email per region, plus the running total for the current month.
// Called by the Vercel cron (see vercel.json) — protected by CRON_SECRET.
//   ?test=1  → sends both emails to the test address only, subject prefixed with [TEST]
//   ?force=1 → skips the "is it Thursday 18:00 in Zurich?" check
import { NextRequest, NextResponse } from "next/server";
import { listOrders, OrderRecord } from "@/lib/orderStore";
import type { Region } from "@/lib/region";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TZ = "Europe/Zurich";
const TO = "luc.bourguignon@lpgswitzerland.com";
const ALWAYS_CC = "sophie.hugentobler@lpgswitzerland.com";
const TEST_TO = "sophie.hugentobler@lpgswitzerland.com";
const REGIONS: { region: Region; label: string; commerciale: string }[] = [
  { region: "FR", label: "Suisse romande", commerciale: "nathalie.madaire@lpgswitzerland.com" },
  { region: "DE", label: "Suisse alémanique", commerciale: "sahondra.ralaison@lpgswitzerland.com" },
];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

// ── Swiss time helpers ────────────────────────────────────────────────
function zurichParts(d: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  );
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, weekday: p.weekday as string };
}
/** Swiss local date/time → UTC Date */
function zurichToUtc(y: number, m: number, d: number, h = 0): Date {
  const guess = new Date(Date.UTC(y, m - 1, d, h));
  const p = zurichParts(guess);
  const offsetMs = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - guess.getTime();
  return new Date(guess.getTime() - offsetMs);
}
/** Most recent Thursday 18:00 (Swiss time) at least one hour before `now` */
function previousThursday18(now: Date): Date {
  const ref = new Date(now.getTime() - 3600_000);
  for (let i = 0; i < 8; i++) {
    const day = new Date(ref.getTime() - i * 86400_000);
    const p = zurichParts(day);
    if (p.weekday !== "Thu") continue;
    const t = zurichToUtc(p.y, p.m, p.d, 18);
    if (t <= ref) return t;
  }
  return new Date(now.getTime() - 7 * 86400_000);
}
const fmtDay = (d: Date) => new Intl.DateTimeFormat("fr-CH", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" }).format(d);
const fmtDateTime = (d: Date) => new Intl.DateTimeFormat("fr-CH", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d);

// ── Numbers ───────────────────────────────────────────────────────────
function chf(n: number) {
  const [int, dec] = n.toFixed(2).split(".");
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, "’")}.${dec} CHF`;
}
function stats(orders: OrderRecord[]) {
  const ca = orders.reduce((s, o) => s + o.subtotal, 0);
  return { count: orders.length, ca, avg: orders.length ? ca / orders.length : 0 };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function isTestOrder(o: OrderRecord) {
  return /test/i.test(`${o.company} ${o.name} ${o.city}`);
}

// ── Email ─────────────────────────────────────────────────────────────
function kpiRow(s: ReturnType<typeof stats>) {
  const cell = (label: string, value: string) => `
    <td style="width:33%;padding:14px 10px;background:#f7f4f3;border-radius:10px;text-align:center;font-family:Arial,sans-serif">
      <div style="font-size:11px;color:#8a7a74;text-transform:uppercase;letter-spacing:0.5px;font-weight:700">${label}</div>
      <div style="margin-top:6px;font-size:20px;font-weight:700;color:#2d2020">${value}</div>
    </td>`;
  return `<table role="presentation" style="width:100%;border-collapse:separate;border-spacing:8px 0;margin:0 -8px">
    <tr>${cell("Commandes", String(s.count))}${cell("CA HT", chf(s.ca))}${cell("Panier moyen", s.count ? chf(s.avg) : "—")}</tr>
  </table>`;
}

function buildRecapHtml(opts: { label: string; from: Date; to: Date; week: OrderRecord[]; month: OrderRecord[]; monthLabel: string; test: boolean }) {
  const { label, from, to, week, month, monthLabel, test } = opts;
  const th = (t: string, right = false) => `<th style="padding:7px 8px;font-size:11px;color:#2d2020;background:#ede6e3;border:1px solid #ded5d1;text-align:${right ? "right" : "left"};font-family:Arial,sans-serif">${t}</th>`;
  const td = (t: string, right = false) => `<td style="padding:6px 8px;font-size:12px;color:#2d2020;border:1px solid #ded5d1;text-align:${right ? "right" : "left"};white-space:${right ? "nowrap" : "normal"};font-family:Arial,sans-serif">${t}</td>`;
  const rows = week
    .map((o) => `<tr>${td(fmtDateTime(new Date(o.createdAt)))}${td(esc(o.company || o.name))}${td(esc(`${o.postalCode} ${o.city}`.trim()))}${td(chf(o.subtotal), true)}</tr>`)
    .join("");
  const table = week.length
    ? `<table style="width:100%;border-collapse:collapse;margin-top:10px">
        <tr>${th("Date")}${th("Client")}${th("NPA / Localité")}${th("Montant HT", true)}</tr>
        ${rows}
        <tr>${td("<strong>Total</strong>")}${td("")}${td("")}${td(`<strong>${chf(stats(week).ca)}</strong>`, true)}</tr>
      </table>`
    : `<p style="font-size:13px;color:#8a7a74;font-style:italic;font-family:Arial,sans-serif">Aucune commande cette semaine.</p>`;

  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#f7f4f3;font-family:Arial,sans-serif">
  <div style="max-width:640px;margin:24px auto;background:white;border-radius:16px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.08)">
    ${test ? `<div style="background:#fff3cd;color:#7a5b00;padding:8px 32px;font-size:12px;font-weight:700">TEST — cet e-mail n'a été envoyé qu'à Sophie</div>` : ""}
    <div style="background:linear-gradient(135deg,#d598aa,#c47d94);padding:24px 32px">
      <h1 style="margin:0;color:white;font-size:21px;font-weight:700">Récap des commandes — ${label}</h1>
      <p style="margin:6px 0 0;color:rgba(255,255,255,0.9);font-size:13px">Du ${fmtDay(from)} 18:00 au ${fmtDay(to)} ${fmtDateTime(to).slice(-5)}</p>
    </div>
    <div style="padding:24px 32px">
      <p style="margin:0 0 18px;font-size:14px;color:#2d2020">Bonjour Luc,<br>voici les commandes reçues via le bon de commande cette semaine.</p>

      <p style="margin:0 0 10px;font-size:12px;color:#bf7585;font-weight:700;letter-spacing:1px;text-transform:uppercase">Cette semaine</p>
      ${kpiRow(stats(week))}

      <p style="margin:26px 0 10px;font-size:12px;color:#bf7585;font-weight:700;letter-spacing:1px;text-transform:uppercase">Cumul ${monthLabel}</p>
      ${kpiRow(stats(month))}

      <p style="margin:26px 0 0;font-size:12px;color:#bf7585;font-weight:700;letter-spacing:1px;text-transform:uppercase">Détail de la semaine</p>
      ${table}

      <p style="margin:24px 0 0;font-size:11px;color:#8a7a74;line-height:1.5">CA = montant HT des produits, hors frais de port, d'après les bons de commande envoyés (commandes clientes et saisies admin). Région selon le NPA du client, comme pour le reporting cosmétiques.</p>
    </div>
  </div>
</body></html>`;
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const test = req.nextUrl.searchParams.get("test") === "1";
  const force = test || req.nextUrl.searchParams.get("force") === "1";
  const now = new Date();
  const zn = zurichParts(now);

  // The cron fires at 16:00 and 17:00 UTC so that one of them is 18:00 in Zurich (summer/winter time)
  if (!force && !(zn.weekday === "Thu" && zn.h === 18)) {
    return NextResponse.json({ skipped: true, zurich: `${zn.weekday} ${zn.h}h` });
  }

  const from = previousThursday18(now);
  const monthStart = zurichToUtc(zn.y, zn.m, 1);
  const monthLabel = `${MONTHS[zn.m - 1]} ${zn.y}`;
  // Orders mentioning "test" (company, name, city) are ignored
  const orders = (await listOrders(from < monthStart ? from : monthStart, now)).filter((o) => !isTestOrder(o));

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "RESEND_API_KEY manquante" }, { status: 500 });

  const results = [];
  for (const r of REGIONS) {
    const week = orders.filter((o) => o.region === r.region && new Date(o.createdAt) >= from);
    const month = orders.filter((o) => o.region === r.region && new Date(o.createdAt) >= monthStart);
    const html = buildRecapHtml({ label: r.label, from, to: now, week, month, monthLabel, test });
    const subject = `${test ? "[TEST] " : ""}Récap commandes ${r.label} — ${fmtDay(from)} au ${fmtDay(now)}`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "LPG Switzerland <commandes@lpgswitzerland.com>",
        to: [test ? TEST_TO : TO],
        ...(test ? {} : { cc: [r.commerciale, ALWAYS_CC] }),
        subject,
        html,
      }),
    });
    results.push({ region: r.region, ok: res.ok, week: stats(week), month: stats(month) });
  }
  return NextResponse.json({ from: from.toISOString(), to: now.toISOString(), results });
}
