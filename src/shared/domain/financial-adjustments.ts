// Adjustment amounts are integer satang in storage and on the wire.
export const MAX_ADJUSTMENT_SATANG = 10_000_000_000;
export type AdjustmentKind = "cash" | "payout";
export function adjustmentAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_ADJUSTMENT_SATANG;
}
export function parseAdjustmentBaht(value: string): number | null {
  const input = value.trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(input)) return null;
  const [whole, decimals = ""] = input.split(".");
  const amount = Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
  return adjustmentAmount(amount) ? amount : null;
}
export function sourceAmountToSatang(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  return Math.abs(value * 100 - cents) < 0.00001 && adjustmentAmount(cents) ? cents : null;
}
export type AdjustmentTarget = {
  targetType: AdjustmentKind; targetId: string; targetKey: string; dateKey: string;
  subjectName: string; subjectId: string; originalSatang: number;
};
export function parseAdjustmentTarget(kind: AdjustmentKind, id: string, date: string, row: Record<string, unknown>): AdjustmentTarget | null {
  const cash = kind === "cash";
  const subjectId = cash ? row.branchId : row.barberId;
  const name = cash ? row.branchName : row.barberName;
  const dateKey = cash ? row.dateKey || row.businessDate : row.payoutCycleId || row.payoutDate;
  const source = sourceAmountToSatang(cash ? row.actualCash : row.totalAmount);
  const conflict = cash ? row.dateKey && row.businessDate && row.dateKey !== row.businessDate
    : row.payoutCycleId && row.payoutDate && row.payoutCycleId !== row.payoutDate;
  if (typeof subjectId !== "string" || !subjectId || subjectId.length > 256 || subjectId.includes("/") ||
      id !== (cash ? subjectId + "_" + date : date + "_" + subjectId) || conflict || dateKey !== date || source === null ||
      (!cash && (!/(?:-01|-16)$/.test(date) || (row.status && row.status !== "paid")))) return null;
  return {targetType:kind,targetId:id,targetKey:kind+"_"+id,dateKey:date,subjectId,
    subjectName:typeof name==="string" && name.trim()?name:subjectId,originalSatang:source};
}
