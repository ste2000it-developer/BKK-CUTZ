"use strict";
const { profile, fail, id, text, validDate, bangkokDate, money, exactKeys } = require("./cash-day");

const MAX = 10000000000; // integer satang; same 100,000,000 baht bound as other financial operations
const amount = v => Number.isSafeInteger(v) && v >= 0 && v <= MAX;
const version = v => Number.isSafeInteger(v) && v >= 0 && v < Number.MAX_SAFE_INTEGER;
const requestId = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const kinds = { cash: "daily_closings", payout: "barber_payouts" };
const kind = v => typeof v === "string" && Object.hasOwn(kinds, v);
const keyOf = (k, i) => k + "_" + i;
const invalid = () => fail("invalid-argument", "ข้อมูลการปรับยอดไม่ถูกต้อง");
const stale = () => fail("failed-precondition", "ยอดล่าสุดเปลี่ยนแล้ว กรุณาโหลดข้อมูลใหม่และสร้างคำขอใหม่");
const trimText = (v, max, min) => text(v,max,min) && v.trim() === v;

async function readTarget(tx, type, targetId, now) {
  if (!kind(type) || !id(targetId)) invalid();
  const original = await tx.get(kinds[type], targetId);
  if (!original) fail("not-found", "ไม่พบประวัติเดิมที่ต้องการปรับยอด");
  const cash = type === "cash";
  const dateKey = cash ? original.dateKey || original.businessDate : original.payoutCycleId || original.payoutDate;
  const subjectId = cash ? original.branchId : original.barberId;
  const subjectName = (cash ? original.branchName : original.barberName) || subjectId;
  const originalAmount = cash ? original.actualCash : original.totalAmount;
  if (!validDate(dateKey) || dateKey > bangkokDate(now()) || !id(subjectId) || !text(subjectName,256) || !money(originalAmount) ||
      (cash ? targetId !== subjectId+"_"+dateKey || (original.dateKey && original.businessDate && original.dateKey !== original.businessDate)
        : targetId !== dateKey+"_"+subjectId || !/(?:-01|-16)$/.test(dateKey) || (original.status && original.status !== "paid") ||
          (original.payoutCycleId && original.payoutDate && original.payoutCycleId !== original.payoutDate)))
    fail("failed-precondition", "ประวัติเดิมไม่สมบูรณ์หรือยังไม่ปิดรอบ กรุณาตรวจสอบก่อนปรับยอด");
  const targetKey = keyOf(type,targetId);
  const originalSatang = Math.round(originalAmount*100);
  const head = await tx.get("financial_adjustment_heads",targetKey);
  if (head && (head.targetKey !== targetKey || head.targetType !== type || head.targetId !== targetId ||
      head.originalSatang !== originalSatang || !amount(head.effectiveSatang) || !version(head.version) ||
      head.version < 1 || !requestId(head.lastAdjustmentId)))
    fail("failed-precondition", "พบประวัติการปรับยอดที่ไม่สอดคล้องกับต้นฉบับ กรุณาตรวจสอบ");
  return { targetKey, targetType:type,targetId,dateKey,subjectId,subjectName,originalSatang,
    effectiveSatang:head?.effectiveSatang ?? originalSatang,version:head?.version ?? 0 };
}

async function requestAdjustment({tx, uid, data, now, serverTimestamp}) {
  if (!exactKeys(data,["action","id","targetType","targetId","expectedVersion","beforeSatang","afterSatang","reason","evidenceRef"]) ||
      !requestId(data.id) || !kind(data.targetType) || !id(data.targetId) || !version(data.expectedVersion) ||
      !amount(data.beforeSatang) || !amount(data.afterSatang) || data.beforeSatang === data.afterSatang ||
      !trimText(data.reason,1000,3) || !trimText(data.evidenceRef,500,3)) invalid();
  const previous = await tx.get("financial_adjustments",data.id);
  if (previous) {
    if (previous.requestedByUid !== uid || !["targetType","targetId","expectedVersion","beforeSatang","afterSatang","reason","evidenceRef"].every(k=>previous[k]===data[k]))
      fail("already-exists","เลขคำขอนี้ถูกใช้กับรายการอื่นแล้ว");
    return {id:data.id,alreadySaved:true};
  }
  const target = await readTarget(tx,data.targetType,data.targetId,now);
  if (target.version !== data.expectedVersion || target.effectiveSatang !== data.beforeSatang) stale();
  const { effectiveSatang, version: currentVersion, ...base } = target;
  tx.create("financial_adjustments", data.id, {
    id:data.id,...base,expectedVersion:currentVersion,beforeSatang:effectiveSatang,afterSatang:data.afterSatang,
    deltaSatang:data.afterSatang-effectiveSatang,reason:data.reason,evidenceRef:data.evidenceRef,
    requestedByUid:uid,requestedAt:serverTimestamp(),
  });
  return {id:data.id,alreadySaved:false};
}

async function decideAdjustment({tx,uid,data,now,serverTimestamp}) {
  if (!exactKeys(data,["action","id","decision","note"]) || !requestId(data.id) ||
      !["approved","rejected"].includes(data.decision) || !trimText(data.note,1000,data.decision==="rejected"?3:0)) invalid();
  const request = await tx.get("financial_adjustments",data.id);
  if (!request) fail("not-found","ไม่พบคำขอปรับยอด");
  const decision = await tx.get("financial_adjustment_decisions",data.id);
  if (decision) {
    if (decision.decision !== data.decision || decision.note !== data.note) fail("already-exists","คำขอนี้มีผลการตรวจสอบแล้ว");
    return {id:data.id,alreadySaved:true};
  }
  if (request.id !== data.id || !kind(request.targetType) || !id(request.targetId) ||
      request.targetKey !== keyOf(request.targetType,request.targetId) ||
      !version(request.expectedVersion) || !amount(request.beforeSatang) || !amount(request.afterSatang) ||
      !amount(request.originalSatang) || request.afterSatang === request.beforeSatang ||
      request.deltaSatang !== request.afterSatang-request.beforeSatang)
    fail("failed-precondition","พบคำขอเดิมไม่ถูกต้อง กรุณาตรวจสอบ");
  const record = {id:data.id,targetKey:request.targetKey,decision:data.decision,note:data.note,decidedByUid:uid,decidedAt:serverTimestamp()};
  if (data.decision === "approved") {
    const target = await readTarget(tx,request.targetType,request.targetId,now);
    if (target.originalSatang !== request.originalSatang || target.version !== request.expectedVersion ||
        target.effectiveSatang !== request.beforeSatang || target.dateKey !== request.dateKey || target.subjectId !== request.subjectId) stale();
    if (!version(target.version+1)) fail("failed-precondition","จำนวนประวัติปรับยอดเกินขอบเขต");
    const nextVersion = target.version+1;
    tx.set("financial_adjustment_heads",target.targetKey,{
      targetKey:target.targetKey,targetType:target.targetType,targetId:target.targetId,originalSatang:target.originalSatang,
      effectiveSatang:request.afterSatang,version:nextVersion,lastAdjustmentId:data.id,updatedAt:serverTimestamp(),
    });
    record.version=nextVersion;
  }
  tx.create("financial_adjustment_decisions", data.id, record);
  return {id:data.id,alreadySaved:false};
}

async function adjustFinance({uid,data,db,now=()=>new Date(),serverTimestamp}) {
  if (!data || !["request","decide"].includes(data.action)) invalid();
  return db.run(async tx=>{
    const user=await profile(tx,uid);
    if(user.role!=="admin") fail("permission-denied","เฉพาะแอดมินที่มีสิทธิ์ปรับยอด");
    const args={tx,uid,data,now,serverTimestamp};
    return data.action==="request"?requestAdjustment(args):decideAdjustment(args);
  });
}
module.exports={adjustFinance};
