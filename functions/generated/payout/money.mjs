// Generated from src/shared/domain/money.ts; do not edit.
export function satang(value         )         {
  const n = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  const cents = Math.round((n + Number.EPSILON) * 100);
  if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(cents)) throw new Error("พบจำนวนเงินไม่ถูกต้อง กรุณาตรวจสอบข้อมูล");
  return cents;
}

export function sumMoney(values                    )         {
  const total = values.reduce        ((n, value) => n + satang(value), 0);
  if (!Number.isSafeInteger(total)) throw new Error("ยอดรวมเกินขอบเขตที่รองรับ");
  return total / 100;
}

