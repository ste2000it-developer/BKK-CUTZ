"use strict";
const { createHash } = require("node:crypto");
const { readDay, requireOpen, touchDay } = require("./cash-day");
const { readUnpaidSources, touchPayoutGuard } = require("./payout-guard");

const MAX_SERVICES = 50;
const BILL_KEYS = ["id", "branchId", "branchName", "serviceGroup", "barberId", "barberName", "services",
  "serviceTotal", "total", "tipAmount", "grandTotal", "paymentMethod", "slipStoragePath", "dateKey", "createdAt", "source"];
const LINE_KEYS = ["id", "serviceCode", "name", "type", "price", "basePrice"];
const DISCOUNT_TYPES = ["free_cut", "half_cut"];

class SaleError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new SaleError(code, message); };
const invalid = () => fail("invalid-argument", "ข้อมูลรายการขายไม่ถูกต้อง");
const changed = () => fail("failed-precondition", "รายการบริการหรือราคาเปลี่ยนแปลง กรุณาตรวจสอบยอดก่อนบันทึก");
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function exactKeys(v, keys) {
  return isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}
const validText = (v, max = 256) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const validId = (v) => validText(v, 128) && !v.includes("/") && !/[\x00-\x1f]/.test(v) && v !== "." && v !== ".." && v.trim() === v;
const money = (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100000000
  && Math.abs(v * 100 - Math.round(v * 100)) < 0.00001;
const cents = (v) => Math.round(v * 100);
function bangkokDate(date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
function stable(v) {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (isObject(v)) return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  return JSON.stringify(v);
}
const checkoutRequestHash = (data) => createHash("sha256").update(stable(data)).digest("hex");
const isVoidedSale = (data) => ["voided", "cancelled"].includes(String(data.status || "").trim().toLowerCase()) || Boolean(data.voidedAt);
const segment = (v) => v.replace(/[^a-zA-Z0-9_-]/g, "_");
function equalLine(actual, expected) {
  if (!exactKeys(actual, Object.keys(expected))) invalid();
  for (const [key, value] of Object.entries(expected)) {
    if (typeof value === "number") {
      if (!money(actual[key]) || cents(actual[key]) !== cents(value)) changed();
    } else if (actual[key] !== value) changed();
  }
}
function validateRequest(data) {
  if (!exactKeys(data, BILL_KEYS) || ![data.id, data.branchId, data.barberId].every(validId)
      || ![data.branchName, data.barberName, data.serviceGroup].every((v) => validText(v))
      || data.source !== "pos" || !Array.isArray(data.services) || data.services.length < 1 || data.services.length > MAX_SERVICES
      || ![data.total, data.serviceTotal, data.tipAmount, data.grandTotal].every((v) => money(v) && v >= 0)
      || typeof data.dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.dateKey)
      || typeof data.createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.createdAt)
      || !Number.isFinite(Date.parse(data.createdAt)) || bangkokDate(new Date(data.createdAt)) !== data.dateKey) invalid();
  if (data.paymentMethod === "cash") {
    if (data.tipAmount !== 0 || data.slipStoragePath !== null) invalid();
  } else if (data.paymentMethod === "scan") {
    if (!Number.isInteger(data.tipAmount) ||
        data.slipStoragePath !== `payment_slips/${segment(data.branchId)}/${data.dateKey}/${segment(data.id)}.jpg`) invalid();
  } else invalid();
  const ids = new Set();
  for (const line of data.services) {
    if (!isObject(line) || !validId(line.id) || ids.has(line.id) || !validText(line.type, 64) ||
        !validText(line.name) || !(line.serviceCode === null || validText(line.serviceCode, 128)) ||
        !money(line.price) || !money(line.basePrice) || line.basePrice < 0) invalid();
    const keys = LINE_KEYS.concat(line.type === "custom" ? ["detail"] : DISCOUNT_TYPES.includes(line.type)
      ? ["discountAmount", "targetServiceCode", "discountPercent"] : []);
    if (!exactKeys(line, keys)) invalid();
    if (line.type === "custom" && (!validText(line.detail, 500) || line.detail !== line.detail.trim())) invalid();
    if (DISCOUNT_TYPES.includes(line.type) && (!money(line.discountAmount) || line.discountAmount < 0 ||
        !["haircut", "kids"].includes(line.targetServiceCode) || !money(line.discountPercent) ||
        line.discountPercent < 0 || line.discountPercent > 100)) invalid();
    ids.add(line.id);
  }
}

function deriveLine(line, service, group, preceding) {
  if (!service || service.active !== true || service.groupId !== group) changed();
  const type = service.type || "fixed";
  const serviceCode = service.serviceCode || null;
  const basePrice = Number(service.price || 0);
  if (!money(basePrice) || basePrice < 0) changed();
  const discountPercent = Number(service.discountPercent || 0);
  const name = type === "free_cut" ? "ตัดผมฟรี 1 ครั้ง" :
    type === "half_cut" ? `ส่วนลดค่าตัดผม ${discountPercent}%` : service.name || "-";
  const result = { id: line.id, serviceCode, name, type, price: basePrice, basePrice };
  if (type === "choice") {
    const choices = Array.isArray(service.choices) ? service.choices.map(Number).filter(Number.isFinite) : [];
    if (serviceCode === "shave" || serviceCode === "trim") {
      const min = choices.length ? Math.min(...choices) : 150;
      const max = choices.length ? Math.max(...choices) : 200;
      if (!Number.isInteger(line.price) || line.price < min || line.price > max || line.price < 0) changed();
    } else if (line.price < 0 || !choices.includes(line.price)) changed();
    result.price = line.price;
  } else if (type === "custom") {
    if (line.price < 0) invalid();
    result.price = line.price;
    result.detail = line.detail;
  } else if (DISCOUNT_TYPES.includes(type)) {
    if (preceding.some((row) => DISCOUNT_TYPES.includes(row.type))) invalid();
    const target = preceding.filter((row) => row.serviceCode === "haircut" || row.serviceCode === "kids").at(-1);
    if (!target || !money(discountPercent) || discountPercent < 0 || discountPercent > 100) changed();
    // UI applies the discount to the last eligible haircut when it is selected.
    const discountAmount = type === "free_cut" ? target.price : Math.round(target.price * discountPercent / 100);
    if (discountAmount > target.price) changed();
    Object.assign(result, { price: -discountAmount, discountAmount, targetServiceCode: target.serviceCode, discountPercent });
  } else if (type !== "fixed") changed();
  equalLine(line, result);
  return result;
}

/**
 * The only sale creation path. db.run executes all document reads and create
 * in one Firestore transaction. Server-side authorization is mandatory:
 * the Admin SDK is not restricted by Security Rules.
 */
async function recordPosSale({ uid, data, db, now = () => new Date(), serverTimestamp, verifySlip }) {
  if (!uid) fail("unauthenticated", "กรุณาเข้าสู่ระบบก่อนบันทึกการขาย");
  validateRequest(data);
  return db.run(tx => recordPosSaleInTransaction({ tx, uid, data, now, serverTimestamp, verifySlip }));
}

// Called only by trusted server operations; client callable never accepts recoveryAdminUid.
async function recordPosSaleInTransaction({ tx, uid, data, now, serverTimestamp, verifySlip, recoveryAdminUid }) {
    validateRequest(data);
    const hash = checkoutRequestHash(data);
    const user = await tx.get("users", uid);
    if (!user || user.active !== true || user.role !== "branch" || user.branchId !== data.branchId)
      fail("permission-denied", "บัญชีนี้ไม่มีสิทธิ์บันทึกยอดขายสาขานี้");
    const branch = await tx.get("branches", data.branchId);
    if (!branch || branch.active !== true) fail("permission-denied", "สาขานี้ปิดใช้งานแล้ว");
    const existing = await tx.get("transactions", data.id);
    // Reading the resolution and receipt in the same transaction makes approval
    // and a delayed checkout mutually exclusive, including concurrent retries.
    const resolution = await tx.get("pending_sale_resolutions", data.id);
    const paidClaim = await tx.get("pending_sale_paid_claims", data.id);
    const paidOpen = await tx.get("pending_sale_paid_open", data.id);
    const late = await tx.get("late_sale_reconciliations", data.id);
    const match = row => row && row.branchId === data.branchId && row.checkoutUid === uid && row.checkoutRequestHash === hash;
    if(late){
      if(!paidClaim||!match(paidClaim)||!match(late)||paidOpen||existing||resolution)
        fail("failed-precondition","สถานะกระทบยอดย้อนหลังไม่สอดคล้องกัน");
      fail("failed-precondition","บิลนี้กระทบยอดย้อนหลังแยกแล้ว กรุณาตรวจสถานะบิลค้าง");
    }
    if (paidOpen && (!paidClaim || !match(paidOpen) || !match(paidClaim) || existing || resolution) ||
        paidClaim && (!match(paidClaim) || (!paidOpen && !existing && !resolution)))
      fail("failed-precondition", "สถานะบิลรับเงินรอกระทบยอดไม่สอดคล้องกัน");
    if (recoveryAdminUid) {
      const admin = await tx.get("users", recoveryAdminUid);
      if (!admin || admin.active !== true || admin.role !== "admin" || !match(paidClaim))
        fail("permission-denied", "บัญชีนี้ไม่มีสิทธิ์บันทึกบิลที่รับเงินแล้ว");
    }
    if (resolution) fail("failed-precondition", "แอดมินอนุมัติยกเลิกบิลค้างนี้แล้ว กรุณาตรวจสถานะบิลค้าง");
    if (existing) {
      if (existing.branchId !== data.branchId || existing.checkoutRequestHash !== hash || existing.checkoutUid !== uid)
        fail("already-exists", "เลขบิลนี้ถูกใช้กับข้อมูลอื่นแล้ว");
      if (isVoidedSale(existing)) fail("failed-precondition", "บิลนี้ถูกยกเลิกแล้ว กรุณาตรวจสถานะบิลค้าง");
      return { id: data.id, alreadySaved: true };
    }
    if (paidClaim && !recoveryAdminUid)
      fail("failed-precondition", "แอดมินรับช่วงบิลที่รับเงินแล้ว กรุณาตรวจสถานะบิลค้าง");
    if (data.dateKey !== bangkokDate(now())) fail("failed-precondition", "วันที่บิลไม่ตรงกับวันทำการปัจจุบัน");
    if (branch.serviceGroup !== data.serviceGroup || (branch.name || data.branchId) !== data.branchName) changed();
    const day = await readDay(tx, data.branchId, data.dateKey);
    requireOpen(day);
    const barber = await tx.get("barbers", data.barberId);
    const presence = await tx.get("barber_presence", data.barberId);
    if (!barber || barber.active !== true || !presence || presence.active !== true ||
        presence.barberId !== data.barberId || presence.branchId !== data.branchId ||
        presence.dateKey !== data.dateKey || presence.barberName !== data.barberName)
      fail("failed-precondition", "ช่างไม่ได้เข้างานที่สาขานี้ในวันทำการปัจจุบัน");
    const services = [];
    for (const line of data.services) {
      const catalog = await tx.get("services", line.id);
      services.push(deriveLine(line, catalog, branch.serviceGroup, services));
    }
    const serviceTotal = Math.max(0, services.reduce((sum, line) => sum + cents(line.price), 0)) / 100;
    const grandTotal = (cents(serviceTotal) + cents(data.tipAmount)) / 100;
    if (![serviceTotal, grandTotal].every(money) ||
        cents(data.total) !== cents(serviceTotal) || cents(data.serviceTotal) !== cents(serviceTotal) ||
        cents(data.grandTotal) !== cents(grandTotal)) changed();
    if (data.paymentMethod === "scan") await verifySlip(data);
    if (data.dateKey !== bangkokDate(now())) fail("failed-precondition", "วันที่บิลไม่ตรงกับวันทำการปัจจุบัน");
    const payoutGuards = await readUnpaidSources(tx, [data], { legacyCheck: Boolean(recoveryAdminUid) });
    touchDay(tx, day, serverTimestamp);
    for (const guard of payoutGuards) touchPayoutGuard(tx, guard, serverTimestamp);
    tx.create("transactions", data.id, {
      ...data, services, serviceTotal, total: serviceTotal, grandTotal,
      createdAtServer: serverTimestamp(), checkoutRequestHash: hash, checkoutUid: uid,
      ...(recoveryAdminUid ? { recoveredByUid: recoveryAdminUid, recoveredAt: serverTimestamp() } : {}),
    });
    if (recoveryAdminUid) tx.delete("pending_sale_paid_open", data.id);
    return { id: data.id, alreadySaved: false };
}

function validateSlipMetadata(data, metadata) {
  const custom = metadata?.metadata || {};
  if (metadata?.contentType !== "image/jpeg" || !Number.isFinite(Number(metadata.size)) ||
      Number(metadata.size) <= 0 || Number(metadata.size) > 10 * 1024 * 1024 ||
      ["transactionId", "branchId", "barberId", "barberName", "serviceTotal", "tipAmount", "grandTotal", "paymentMethod", "createdAt"]
        .some((key) => custom[key] !== String(key === "transactionId" ? data.id : data[key]))) {
    fail("failed-precondition", "ไฟล์สลิปไม่ตรงกับรายการขาย กรุณาตรวจสอบสลิป");
  }
}
module.exports = { recordPosSale, recordPosSaleInTransaction, validateSlipMetadata, SaleError, MAX_SERVICES, bangkokDate, validateRequest, checkoutRequestHash, isVoidedSale };

