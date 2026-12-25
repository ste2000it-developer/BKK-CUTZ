import type { TransactionHistoryRecord } from "../firebase/repositories/transactions";
import { satang } from "./money";

export function historyAmounts(transaction: TransactionHistoryRecord) {
  const tipAmount = Number(transaction.tipAmount ?? 0);
  const serviceTotal = Number(transaction.serviceTotal ?? transaction.total ?? (transaction.grandTotal == null ? 0 : Number(transaction.grandTotal) - tipAmount));
  return { serviceTotal, tipAmount, grandTotal: Number(transaction.grandTotal ?? serviceTotal + tipAmount) };
}
export function historyServices(transaction: TransactionHistoryRecord): { name: string; detail: string; price: number }[] {
  if (!Array.isArray(transaction.services)) return [];
  return transaction.services.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map((row) => ({ name: String(row.name || "รายการ"), detail: String(row.detail || ""), price: Number(row.price || 0) }));
}
export function historyBarbers(rows: readonly TransactionHistoryRecord[]) {
  const barbers = new Map<string, string>();
  for (const row of rows) if (row.barberId) barbers.set(row.barberId, row.barberName || row.barberId);
  return Array.from(barbers, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "th"));
}
export function filterHistory(rows: readonly TransactionHistoryRecord[], barberId: string) {
  return barberId === "all" ? [...rows] : rows.filter((row) => row.barberId === barberId);
}
export const formatMoney = (value: number) => Number(value || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
export function formatDateTime(value?: unknown) {
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else if (value && typeof value === "object" && "toDate" in value && typeof (value as { toDate?: unknown }).toDate === "function") {
    date = (value as { toDate: () => Date }).toDate();
  } else {
    date = new Date(String(value || ""));
  }
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString("th-TH", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// Recorded receipts follow the original stored final amount, not today's catalog.
// For legacy records without grandTotal use service + tip (integer satang).
export function recordedSaleSatang(transaction: TransactionHistoryRecord): number {
  const numeric = (value: unknown) => { if (typeof value !== "number") throw new Error("พบจำนวนเงินในบิลไม่ถูกต้อง"); return satang(value); };
  if (transaction.grandTotal != null) return numeric(transaction.grandTotal);
  const service = transaction.serviceTotal ?? transaction.total;
  if (service == null) throw new Error("ไม่พบยอดขายที่บันทึกไว้ กรุณาตรวจสอบบิล");
  return numeric(service) + numeric(transaction.tipAmount ?? 0);
}
