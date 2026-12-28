"use strict";
const { SaleError, validateRequest, checkoutRequestHash, isVoidedSale, recordPosSaleInTransaction, bangkokDate } = require("./pos-sale");
const { readDay, touchDay } = require("./cash-day");
const { readPayoutGuard, touchPayoutGuard } = require("./payout-guard");
const { validDate } = require("./cash-day");
const { LATE, validLateInput, lateContext, latePreview, latePublic, lateDetail, writeLate, sameLateInput } = require("./late-sale-reconciliation");

const REVIEWS = "pending_sale_reviews", RESOLUTIONS = "pending_sale_resolutions",
  PAYLOADS = "pending_sale_payloads", PAID = "pending_sale_paid_claims", OPEN = "pending_sale_paid_open";
const fail = (code, message) => { throw new SaleError(code, message); };
const deny = () => fail("permission-denied", "บัญชีนี้ไม่มีสิทธิ์ตรวจสอบบิลดังกล่าว");
const invalid = () => fail("invalid-argument", "ข้อมูลตรวจสอบบิลไม่ถูกต้อง");
const conflict = () => fail("failed-precondition", "เลขบิลหรือข้อมูลไม่ตรงกัน กรุณาตรวจสอบกับแอดมิน");
const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const validId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const validHash = hash => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
const evidence = value => typeof value === "string" && value.trim().length >= 5 && value.length <= 500;
const matches = (row, scope) => row && row.branchId === scope.branchId
  && row.checkoutUid === scope.checkoutUid && row.checkoutRequestHash === scope.checkoutRequestHash;
const summary = row => ({
  id: row.id, branchId: row.branchId, branchName: row.branchName, barberName: row.barberName,
  dateKey: row.dateKey, createdAt: row.createdAt, grandTotal: row.grandTotal, paymentMethod: row.paymentMethod,
  checkoutRequestHash: row.checkoutRequestHash,
});
function state({ existing, resolution, paid, open, late }, scope) {
  if (existing && resolution || late && (existing || resolution || !paid) || open && (!paid || existing || resolution || late) ||
      paid && !open && !existing && !resolution && !late ||
      paid && resolution && resolution.disposition !== "refunded") conflict();
  for (const row of [existing,resolution,paid,open,late]) if (row && !matches(row,scope)) conflict();
  if (paid && (!Number.isSafeInteger(paid.verifiedSatang) || paid.verifiedSatang<=0 || !evidence(paid.evidence) ||
      open && (open.verifiedSatang!==paid.verifiedSatang || open.barberId!==paid.barberId))) conflict();
  if (late) {
    if(late.verifiedSatang!==paid.verifiedSatang) conflict();
    return "reconciled";
  }
  if (existing) return isVoidedSale(existing) ? "voided" : "recorded";
  if (resolution) return "cancelled";
  if (paid) return "paid_pending";
  return "pending";
}
async function readCase(tx,id) {
  const existing=await tx.get("transactions",id), review=await tx.get(REVIEWS,id),
    resolution=await tx.get(RESOLUTIONS,id), payload=await tx.get(PAYLOADS,id),
    paid=await tx.get(PAID,id), open=await tx.get(OPEN,id), late=await tx.get(LATE,id);
  return {existing,review,resolution,payload,paid,open,late};
}
function frozenPayload(payload, review) {
  if (!payload || !matches(payload,review) || !payload.sale || payload.sale.id !== review.id) conflict();
  validateRequest(payload.sale);
  if (checkoutRequestHash(payload.sale) !== review.checkoutRequestHash || payload.sale.branchId !== review.branchId) conflict();
  return payload.sale;
}
async function readCaseGuards(tx,sale) {
  return {day:await readDay(tx,sale.branchId,sale.dateKey),barber:await readPayoutGuard(tx,sale.barberId)};
}
function touchCaseGuards(tx,guards,stamp) {
  // Do not rewrite historical closing/paid receipts. Only serialize new operations.
  if (!guards.day.closing) touchDay(tx,guards.day,stamp);
  touchPayoutGuard(tx,guards.barber,stamp);
}
const paidDetail = row => ({verifiedSatang:row.verifiedSatang, evidence:row.evidence});

/**
 * Normal sale, paid handoff and cancellation contend on the same documents.
 * The payment claim is immutable, is NOT recognized revenue, and is backed by a
 * server-only open index until a canonical sale or a verified full refund.
 */
async function reviewPendingPosSale({ uid, data, db, now=()=>new Date(), serverTimestamp, verifySlip }) {
  if (!uid) fail("unauthenticated", "กรุณาเข้าสู่ระบบ");
  const action = data?.action;
  if (!["request", "list", "inspect", "cancel", "markPaid", "recoverPaid", "reconcileLate", "listLate"].includes(action)) invalid();
  if (action === "request") {
    if (!exact(data, ["action", "sale"])) invalid();
    const sale = data.sale;
    validateRequest(sale);
    if (!validId(sale.id)) invalid();
    const scope = { branchId: sale.branchId, checkoutUid: uid, checkoutRequestHash: checkoutRequestHash(sale) };
    return db.run(async tx => {
      const user = await tx.get("users", uid);
      if (!user || user.active !== true || user.role !== "branch" || user.branchId !== sale.branchId) deny();
      const row=await readCase(tx,sale.id);
      if (row.review && !matches(row.review,scope)) conflict();
      const status=state(row,scope);
      if (row.paid && (!row.payload || !row.review)) conflict();
      if (row.payload) frozenPayload(row.payload,{...scope,id:sale.id});
      if (status === "pending") {
        if (!row.review) tx.create(REVIEWS,sale.id,{...summary({...sale,...scope}),...scope,reportedAt:serverTimestamp()});
        // Separate immutable document also supports previously submitted Phase 14 reviews:
        // only an exact, authenticated re-submission may fill the missing snapshot.
        if (!row.payload) tx.create(PAYLOADS,sale.id,{...scope,sale,reportedAt:serverTimestamp()});
      }
      return {id:sale.id,status};
    });
  }
  if (action === "list") {
    if (!exact(data, ["action"])) invalid();
    return db.run(async tx => {
      const user = await tx.get("users", uid);
      if (!user || user.active !== true || user.role !== "admin") deny();
      const rows = await tx.listPendingSaleReviews();
      const paidOpen = await tx.listOpenPaidSales();
      return { reviews: rows.map(summary), paidOpen: paidOpen.slice(0,100).map(summary), morePaid:paidOpen.length>100 };
    });
  }
  if(action==="listLate"){
    if(!exact(data,["action","start","end","cursor"])||!validDate(data.start)||!validDate(data.end)||data.start>data.end||
       !(data.cursor===null||exact(data.cursor,["dateKey","id"])&&validDate(data.cursor.dateKey)&&data.cursor.dateKey>=data.start&&
         data.cursor.dateKey<=data.end&&validId(data.cursor.id)))invalid();
    return db.run(async tx=>{
      const user=await tx.get("users",uid);
      if(!user||user.active!==true||user.role!=="admin")deny();
      const records=await tx.listLateSales(data.start,data.end,data.cursor);
      const page=records.slice(0,100),last=page.at(-1);
      return {rows:page.map(latePublic),next:records.length>100?{dateKey:last.dateKey,id:last.id}:null};
    });
  }
  if (!validId(data.id)) invalid();
  if (action === "inspect" && !exact(data, ["action", "id"])) invalid();
  if(action==="reconcileLate"&&(!validHash(data.checkoutRequestHash)||!validLateInput(data)))invalid();
  if (action === "cancel" && (!exact(data, ["action", "id", "checkoutRequestHash", "disposition", "reason", "confirmed"])
    || !validHash(data.checkoutRequestHash) || !["not_received", "refunded"].includes(data.disposition)
    || !evidence(data.reason) || data.confirmed !== true)) invalid();
  if (action === "markPaid" && (!exact(data,["action","id","checkoutRequestHash","verifiedSatang","evidence","confirmed"]) ||
    !validHash(data.checkoutRequestHash) || !Number.isSafeInteger(data.verifiedSatang) || data.verifiedSatang<=0 ||
    data.verifiedSatang>10000000000 || !evidence(data.evidence) || data.confirmed!==true)) invalid();
  if (action === "recoverPaid" && (!exact(data,["action","id","checkoutRequestHash"]) || !validHash(data.checkoutRequestHash))) invalid();
  return db.run(async tx => {
    const user = await tx.get("users", uid);
    if (!user || user.active !== true || user.role !== "admin") deny();
    const row=await readCase(tx,data.id), {review,resolution,paid,payload,late}=row;
    if (!review) fail("not-found", "ไม่พบคำขอตรวจสอบบิลจากสาขา");
    const status=state(row,review);
    if (paid && !payload) conflict();
    if (payload) frozenPayload(payload,review);
    if (action === "inspect") {
      let preview;
      if(status==="paid_pending"){
        const sale=frozenPayload(payload,review);
        preview=latePreview(sale,await lateContext(tx,sale,now));
      }
      return { id:data.id,status,review:summary(review),payloadAvailable:Boolean(payload),
        ...(paid ? {paid:paidDetail(paid)} : {}),
        ...(preview ? {latePreview:preview} : {}),
        ...(late ? {late:lateDetail(late)} : {}),
        ...(resolution ? {disposition:resolution.disposition,reason:resolution.reason} : {}) };
    }
    if (review.checkoutRequestHash !== data.checkoutRequestHash) conflict();
    if (action === "markPaid") {
      const proof=data.evidence.trim();
      if (status==="paid_pending") {
        if (paid.verifiedSatang!==data.verifiedSatang || paid.evidence!==proof) conflict();
        return {id:data.id,status};
      }
      if (status!=="pending") fail("failed-precondition","บิลมีผลการตรวจสอบแล้ว");
      if (!payload) fail("failed-precondition","กรุณาให้ POS ส่งคำขอตรวจสอบเดิมอีกครั้งเพื่อเก็บข้อมูลบิล");
      const sale=frozenPayload(payload,review);
      if (sale.dateKey>bangkokDate(now()) || Math.round(sale.grandTotal*100)!==data.verifiedSatang)
        fail("failed-precondition","ยอดเงินจริงหรือวันที่ไม่ตรงกับบิลเดิม ห้ามอนุมัติ");
      const guards=await readCaseGuards(tx,sale);
      const stamp=serverTimestamp();
      const record={...summary(review),checkoutUid:review.checkoutUid,barberId:sale.barberId,
        verifiedSatang:data.verifiedSatang,evidence:proof,confirmedByUid:uid,confirmedAt:stamp};
      tx.create(PAID,data.id,record);
      tx.create(OPEN,data.id,record);
      touchCaseGuards(tx,guards,serverTimestamp);
      return {id:data.id,status:"paid_pending"};
    }
    if(action==="reconcileLate"){
      if(status==="reconciled"){
        if(!sameLateInput(late,data))conflict();
        return {id:data.id,status};
      }
      if(status!=="paid_pending")fail("failed-precondition","ต้องเป็นบิลรับเงินที่ยังไม่บันทึกและไม่คืนเงิน");
      const sale=frozenPayload(payload,review);
      const guards=await readCaseGuards(tx,sale);
      await writeLate({tx,uid,sale,claim:paid,review,data,guards,now,serverTimestamp,verifySlip,touchCaseGuards});
      return {id:data.id,status:"reconciled"};
    }
    if (action==="recoverPaid") {
      if (!paid || !["paid_pending","recorded"].includes(status))
        fail("failed-precondition","บิลนี้ไม่อยู่ในรายการรับเงินรอกระทบยอด");
      const sale=frozenPayload(payload,review);
      if (status==="recorded") return {id:data.id,status};
      await recordPosSaleInTransaction({tx,uid:review.checkoutUid,data:sale,now,serverTimestamp,verifySlip,recoveryAdminUid:uid});
      return {id:data.id,status:"recorded"};
    }
    if (status === "cancelled") return { id:data.id,status,disposition:resolution.disposition,reason:resolution.reason };
    if (status !== "pending" && status !== "paid_pending")
      fail("failed-precondition", "บิลนี้ถูกบันทึกแล้ว ไม่สามารถอนุมัติยกเลิกบิลค้างได้");
    if (paid && data.disposition!=="refunded") fail("failed-precondition","ยืนยันว่ารับเงินแล้ว ต้องคืนเงินครบก่อนยกเลิก");
    const guards=paid?await readCaseGuards(tx,frozenPayload(payload,review)):null;
    const reason=data.reason.trim();
    tx.create(RESOLUTIONS,data.id,{...review,disposition:data.disposition,reason,confirmed:true,
      resolvedByUid:uid,resolvedAt:serverTimestamp()});
    if (paid) {
      tx.delete(OPEN,data.id);
      touchCaseGuards(tx,guards,serverTimestamp);
    }
    return {id:data.id,status:"cancelled",disposition:data.disposition,reason};
  });
}

module.exports = { reviewPendingPosSale };
