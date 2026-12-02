// Every order sent through the app is saved as one JSON file in a private GitHub repo
// (orders/YYYY-MM/<timestamp>_<rand>.json). Used by the weekly recap emails.
import type { Region } from "@/lib/region";

export interface OrderRecord {
  createdAt: string; // ISO UTC
  company: string;
  name: string;
  postalCode: string;
  city: string;
  lang: "fr" | "de";
  region: Region;
  commerciale?: string;
  admin?: boolean;
  subtotal: number; // HT, products only (without shipping)
  shipping: number;
  totalHT: number;
  totalTTC?: number;
  source?: "app" | "resend-backfill";
}

const REPO = process.env.ORDERS_DATA_REPO || "Sophugento/lpg-bdc-commandes-data";

function headers(raw = false) {
  return {
    Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    Accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "lpg-bon-de-commande",
  };
}

export function isStoreConfigured() {
  return !!process.env.GITHUB_TOKEN;
}

export async function saveOrder(order: OrderRecord): Promise<void> {
  if (!isStoreConfigured()) return;
  const month = order.createdAt.slice(0, 7);
  const stamp = order.createdAt.slice(0, 19).replace(/:/g, "-");
  const rand = Math.random().toString(36).slice(2, 8);
  const path = `orders/${month}/${stamp}Z_${rand}.json`;
  const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, {
    method: "PUT",
    headers: headers(),
    body: JSON.stringify({
      message: `Commande ${order.company || order.name}`,
      content: Buffer.from(JSON.stringify(order, null, 2)).toString("base64"),
    }),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${await res.text()}`);
}

// File name "2026-12-01T17-06-37Z_xxxx.json" → Date
function fileDate(name: string): Date | null {
  const m = name.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z/);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : null;
}

/** Orders with from <= createdAt < to */
export async function listOrders(from: Date, to: Date): Promise<OrderRecord[]> {
  const months: string[] = [];
  const cur = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  while (cur < to) {
    months.push(cur.toISOString().slice(0, 7));
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
  const files: string[] = [];
  for (const month of months) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/contents/orders/${month}`, { headers: headers(), cache: "no-store" });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`GitHub ${res.status}: ${await res.text()}`);
    const list = (await res.json()) as { name: string; path: string }[];
    for (const f of list) {
      const d = fileDate(f.name);
      if (d && d >= from && d < to) files.push(f.path);
    }
  }
  const orders = await Promise.all(
    files.map(async (path) => {
      const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, { headers: headers(true), cache: "no-store" });
      if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
      return (await res.json()) as OrderRecord;
    })
  );
  return orders.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
