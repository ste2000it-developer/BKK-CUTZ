"use strict";
const { SaleError, validateRequest, checkoutRequestHash, isVoidedSale } = require("./pos-sale");

const REVIEWS = "pending_sale_reviews", RESOLUTIONS = "pending_sale_resolutions";
const fail = (code, message) => { throw new SaleError(code, message); };
const deny = () => fail("permission-denied", "บัญชีนี้ไม่มีสิทธิ์ตรวจสอบบิลดังกล่าว");
const invalid = () => fail("invalid-argument", "ข้อมูลตรวจสอบบิลไม่ถูกต้อง");
const conflict = () => fail("failed-precondition", "เลขบิลหรือข้อมูลไม่ตรงกัน กรุณาตรวจสอบกับแอดมิน");
const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const validId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const matches = (row, scope) => row.branchId === scope.branchId
  && row.checkoutUid === scope.checkoutUid && row.checkoutRequestHash === scope.checkoutRequestHash;
const summary = row => ({
  id: row.id, branchId: row.branchId, branchName: row.branchName, barberName: row.barberName,
  dateKey: row.dateKey, createdAt: row.createdAt, grandTotal: row.grandTotal, paymentMethod: row.paymentMethod,
  checkoutRequestHash: row.checkoutRequestHash,
});
function state(existing, resolution, scope) {
  if (existing && resolution) conflict();
  if (existing) {
    if (!matches(existing, scope)) conflict();
    return isVoidedSale(existing) ? "voided" : "recorded";
  }
  if (resolution) {
    if (!matches(resolution, scope)) conflict();
    return "cancelled";
  }
  return "pending";
}

/**
 * Admin approval is a tombstone for an unrecorded bill, never a void, refund,
 * cash adjustment or synthetic sale. Both documents are server-only and immutable.
 * The review summary is claimed by the POS, not proof of payment.
 */
async function reviewPendingPosSale({ uid, data, db, serverTimestamp }) {
  if (!uid) fail("unauthenticated", "กรุณาเข้าสู่ระบบ");
  const action = data?.action;
  if (!["request", "list", "inspect", "cancel"].includes(action)) invalid();
  if (action === "request") {
    if (!exact(data, ["action", "sale"])) invalid();
    const sale = data.sale;
    validateRequest(sale);
    if (!validId(sale.id)) invalid();
    const scope = { branchId: sale.branchId, checkoutUid: uid, checkoutRequestHash: checkoutRequestHash(sale) };
    return db.run(async tx => {
      const user = await tx.get("users", uid);
      if (!user || user.active !== true || user.role !== "branch" || user.branchId !== sale.branchId) deny();
      const existing = await tx.get("transactions", sale.id);
      const request = await tx.get(REVIEWS, sale.id);
      const resolution = await tx.get(RESOLUTIONS, sale.id);
      if (request && !matches(request, scope)) conflict();
      const status = state(existing, resolution, scope);
      if (status === "pending" && !request) {
        // Branch name as claimed in frozen request (not a financial source of truth).
        tx.create(REVIEWS, sale.id, {
          ...summary({ ...sale, ...scope }), ...scope, reportedAt: serverTimestamp(),
        });
      }
      return { id: sale.id, status };
    });
  }
  if (action === "list") {
    if (!exact(data, ["action"])) invalid();
    return db.run(async tx => {
      const user = await tx.get("users", uid);
      if (!user || user.active !== true || user.role !== "admin") deny();
      const rows = await tx.listPendingSaleReviews();
      return { reviews: rows.map(summary) };
    });
  }
  if (!validId(data.id)) invalid();
  if (action === "inspect" && !exact(data, ["action", "id"])) invalid();
  if (action === "cancel" && (!exact(data, ["action", "id", "checkoutRequestHash", "disposition", "reason", "confirmed"])
    || typeof data.checkoutRequestHash !== "string" || !/^[a-f0-9]{64}$/.test(data.checkoutRequestHash)
    || !["not_received", "refunded"].includes(data.disposition)
    || typeof data.reason !== "string" || data.reason.trim().length < 5 || data.reason.length > 500
    || data.confirmed !== true)) invalid();
  return db.run(async tx => {
    const user = await tx.get("users", uid);
    if (!user || user.active !== true || user.role !== "admin") deny();
    const review = await tx.get(REVIEWS, data.id);
    if (!review) fail("not-found", "ไม่พบคำขอตรวจสอบบิลจากสาขา");
    const existing = await tx.get("transactions", data.id);
    const resolution = await tx.get(RESOLUTIONS, data.id);
    const status = state(existing, resolution, review);
    if (action === "inspect") return { id: data.id, status, review: summary(review),
      ...(resolution ? { disposition: resolution.disposition, reason: resolution.reason } : {}) };
    if (review.checkoutRequestHash !== data.checkoutRequestHash) conflict();
    if (status === "cancelled") return { id: data.id, status, disposition: resolution.disposition, reason: resolution.reason };
    if (status !== "pending") fail("failed-precondition", "บิลนี้ถูกบันทึกแล้ว ไม่สามารถอนุมัติยกเลิกบิลค้างได้");
    const reason = data.reason.trim();
    tx.create(RESOLUTIONS, data.id, {
      ...review, disposition: data.disposition, reason, confirmed: true,
      resolvedByUid: uid, resolvedAt: serverTimestamp(),
    });
    return { id: data.id, status: "cancelled", disposition: data.disposition, reason };
  });
}

module.exports = { reviewPendingPosSale };
