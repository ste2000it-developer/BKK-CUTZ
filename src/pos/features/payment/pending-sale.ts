import type { PosTransaction } from "../../../shared/domain/pos-payment";
export type SaleScope = { uid: string; branchId: string };
type JournalStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const fail = () => new Error("ไม่สามารถตรวจสอบรายการค้างบนเครื่องได้ กรุณาติดต่อแอดมินก่อนทำรายการใหม่");
export const pendingSaleKey = (scope: SaleScope) => {
  if (!scope.uid || !scope.branchId) throw fail();
  return "bkk-cutz:pending-sale:v1:" + encodeURIComponent(scope.uid) + ":" + encodeURIComponent(scope.branchId);
};
const same = (a: PosTransaction, b: PosTransaction) => JSON.stringify(a) === JSON.stringify(b);
export function readPendingSale(storage: JournalStorage, scope: SaleScope): PosTransaction | null {
  const raw = storage.getItem(pendingSaleKey(scope));
  if (raw === null) return null;
  try {
    const row = JSON.parse(raw), tx = row?.transaction;
    if (row.version !== 1 || row.uid !== scope.uid || row.branchId !== scope.branchId
      || !tx || tx.branchId !== scope.branchId || !/^[a-zA-Z0-9_-]{1,256}$/.test(tx.id)
      || tx.source !== "pos" || !["cash","scan"].includes(tx.paymentMethod)
      || !Array.isArray(tx.services) || !tx.services.length || tx.services.length > 50
      || !Number.isFinite(tx.grandTotal) || tx.grandTotal < 0
      || (tx.paymentMethod === "scan" && typeof tx.slipStoragePath !== "string")
      || (tx.paymentMethod === "cash" && tx.slipStoragePath !== null)) throw fail();
    return tx as PosTransaction;
  } catch { throw fail(); }
}
/** Save complete, frozen callable payload before invoking the server. No PINs or image bytes. */
export function stagePendingSale(storage: JournalStorage, scope: SaleScope, transaction: PosTransaction) {
  if (transaction.branchId !== scope.branchId) throw fail();
  const previous = readPendingSale(storage, scope);
  if (previous && !same(previous, transaction)) throw new Error("มีบิลค้างอยู่ กรุณาตรวจสอบบิลเดิมก่อนทำรายการใหม่");
  if (!previous) storage.setItem(pendingSaleKey(scope), JSON.stringify({ version: 1, uid: scope.uid, branchId: scope.branchId, transaction }));
  const stored = readPendingSale(storage, scope);
  if (!stored || !same(stored, transaction)) throw fail();
}
export function verifyPendingSale(storage: JournalStorage, scope: SaleScope, transaction: PosTransaction) {
  const stored = readPendingSale(storage, scope);
  if (!stored || !same(stored, transaction)) throw fail();
}
/** Clear only after the server verified the exact frozen bill (recorded, voided, Admin-approved cancellation, or verified Admin paid-case handoff) and the operator acknowledges the outcome. */
export function acknowledgePendingSale(storage: JournalStorage, scope: SaleScope, transaction: PosTransaction) {
  verifyPendingSale(storage, scope, transaction);
  storage.removeItem(pendingSaleKey(scope));
  if (readPendingSale(storage, scope)) throw fail();
}
