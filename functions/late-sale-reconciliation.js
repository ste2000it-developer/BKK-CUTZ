"use strict";
const { SaleError, validateRequest, checkoutRequestHash, bangkokDate } = require("./pos-sale");
const { validDate, money, readDay } = require("./cash-day");
const { calculation, paid, cycleKey } = require("./payout-guard");
const LATE="late_sale_reconciliations", LINKS="late_sale_payout_links";
const fail=(message)=>{throw new SaleError("failed-precondition",message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const cents=n=>Math.round(n*100);
const validCycle=v=>validDate(v)&&/(?:-01|-16)$/.test(v);
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const text=v=>typeof v==="string"&&v.trim().length>=5&&v.length<=500;
const validSatang=v=>Number.isSafeInteger(v)&&v>=0&&v<=10000000000;
const INPUT_KEYS=["action","id","checkoutRequestHash","cashHandling","cashEvidence","serviceEvidence","payoutMode","payoutAdjustmentId","extraPaidSatang","payrollEvidence","confirmed"];
function validLateInput(data){
  return data&&Object.keys(data).length===INPUT_KEYS.length&&INPUT_KEYS.every(k=>Object.hasOwn(data,k))&&
    ["counted_in_close","separate_cash","bank_verified","no_close_manual"].includes(data.cashHandling)&&
    text(data.cashEvidence)&&text(data.serviceEvidence)&&text(data.payrollEvidence)&&
    ["unpaid_include","paid_adjustment","paid_no_difference"].includes(data.payoutMode)&&
    validSatang(data.extraPaidSatang)&&data.confirmed===true&&
    (data.payoutMode==="paid_adjustment"?uuid(data.payoutAdjustmentId)&&data.extraPaidSatang>0:
      data.payoutAdjustmentId===""&&data.extraPaidSatang===0);
}
function normalizedInput(data){
  return {cashHandling:data.cashHandling,cashEvidence:data.cashEvidence.trim(),serviceEvidence:data.serviceEvidence.trim(),
    payoutMode:data.payoutMode,payoutAdjustmentId:data.payoutAdjustmentId,extraPaidSatang:data.extraPaidSatang,
    payrollEvidence:data.payrollEvidence.trim()};
}
// The historical catalog may have changed. Validate the original payload and
// arithmetic, and require an explicit historic service/slip attestation instead
// of inventing new prices from today's catalog.
function checkHistoricalTotals(sale,claim){
  validateRequest(sale);
  const services=sale.services;
  let discount=false;
  for(let i=0;i<services.length;i++){
    const line=services[i];
    if(["fixed","choice","custom"].includes(line.type)){
      if(line.price<0 || line.type==="fixed" && cents(line.price)!==cents(line.basePrice))
        fail("รายละเอียดบริการเดิมไม่สอดคล้องกัน");
    }else if(["free_cut","half_cut"].includes(line.type)){
      const target=services.slice(0,i).filter(r=>["haircut","kids"].includes(r.serviceCode)).at(-1);
      const expected=line.type==="free_cut"?target?.price:Math.round((target?.price??0)*line.discountPercent/100);
      if(discount||!target||target.serviceCode!==line.targetServiceCode||cents(line.discountAmount)!==cents(expected)||
        cents(line.price)!==-cents(line.discountAmount)||line.discountAmount>target.price)
        fail("ส่วนลดในบิลเดิมไม่สอดคล้องกัน");
      discount=true;
    }else fail("ประเภทรายการเดิมไม่รองรับ");
  }
  const subtotal=Math.max(0,services.reduce((sum,line)=>sum+cents(line.price),0));
  if(!validSatang(subtotal)||!validSatang(subtotal+cents(sale.tipAmount))||
     subtotal!==cents(sale.serviceTotal)||subtotal!==cents(sale.total)||
     subtotal+cents(sale.tipAmount)!==cents(sale.grandTotal)||claim.verifiedSatang!==cents(sale.grandTotal))
    fail("ยอดบริการ ทิป หรือยอดเงินจริงไม่ตรงกับบิลเดิม");
}
async function lateContext(tx,sale,now){
  const {getPayoutCycleForWorkDate}=await calculation();
  const cycle=getPayoutCycleForWorkDate(sale.dateKey);
  if(!cycle||sale.dateKey>bangkokDate(now())) return {allowed:false,reason:"วันที่บิลไม่ถูกต้อง"};
  const day=await readDay(tx,sale.branchId,sale.dateKey),closed=day.closing;
  const cycleId=cycle.payoutDateKey;
  const history=(await tx.listBarber("barber_payouts",sale.barberId)).filter(paid);
  const settled=history.filter(r=>cycleKey(r)===cycleId);
  const blocked=reason=>({allowed:false,reason,cycleId,closed:Boolean(closed)});
  if(history.some(r=>!validCycle(cycleKey(r))|| (r.payoutCycleId&&r.payoutDate&&r.payoutCycleId!==r.payoutDate))||
    new Set(history.map(cycleKey)).size!==history.length) return blocked("ประวัติรอบจ่ายเดิมไม่สมบูรณ์");
  if(closed&&(closed.branchId!==sale.branchId||(closed.dateKey||closed.businessDate)!==sale.dateKey||
    closed.dateKey&&closed.businessDate&&closed.dateKey!==closed.businessDate)) return blocked("ข้อมูลวันปิดยอดเดิมไม่ตรงกัน");
  if(!closed&&!settled.length)return blocked("ยังไม่พบวันปิดยอดหรือรอบจ่ายที่ปิดแล้ว ให้ลองบันทึกบิลเดิมก่อน");
  if(!settled.length&&history.some(r=>cycleKey(r)>cycleId))return blocked("มีรอบถัดไปจ่ายแล้ว แต่ไม่พบประวัติรอบนี้");
  const cashOptions=sale.paymentMethod==="scan"?["bank_verified"]:closed?["counted_in_close","separate_cash"]:["no_close_manual"];
  if(settled.length){
    const original=settled[0],payoutId=cycleId+"_"+sale.barberId;
    if(original.id!==payoutId||original.barberId!==sale.barberId||
       !money(original.totalAmount)||!Array.isArray(original.transactionIds)||
       original.transactionIds.some(id=>typeof id!=="string")||original.transactionIds.includes(sale.id))
      return blocked("ใบจ่ายเดิมไม่ครบหรือมีบิลนี้อยู่แล้ว ต้องตรวจสอบด้วยตนเอง");
    return {allowed:true,closed:Boolean(closed),cycleId,payoutId,paid:true,cashOptions,day,original};
  }
  // A late receipt must not invent a day of attendance for payroll.
  const attendance=await tx.get("barber_attendance",sale.dateKey+"_"+sale.branchId+"_"+sale.barberId);
  if(!attendance||attendance.attended!==true||attendance.branchId!==sale.branchId||
      attendance.barberId!==sale.barberId||attendance.dateKey!==sale.dateKey)
    return blocked("ไม่พบหลักฐานเข้างานเดิมที่ตรงกับบิล");
  return {allowed:true,closed:true,cycleId,payoutId:null,paid:false,cashOptions,day};
}
const latePreview=(sale,context)=>({allowed:context.allowed,reason:context.reason??"",closed:Boolean(context.closed),
  cycleId:context.cycleId??"",payoutId:context.payoutId??null,paid:context.paid===true,cashOptions:context.cashOptions??[],
  serviceTotal:sale.serviceTotal,tipAmount:sale.tipAmount,services:sale.services.map(({name,price})=>({name,price}))});
const latePublic=row=>({id:row.id,branchId:row.branchId,branchName:row.branchName,barberId:row.barberId,
  barberName:row.barberName,dateKey:row.dateKey,createdAt:row.createdAt,serviceTotal:row.serviceTotal,total:row.serviceTotal,
  tipAmount:row.tipAmount,grandTotal:row.grandTotal,paymentMethod:row.paymentMethod,payoutMode:row.payoutMode,
  services:row.services.map(({price})=>({price}))});
const lateDetail=row=>({...latePublic(row),cashHandling:row.cashHandling,cashEvidence:row.cashEvidence,
  serviceEvidence:row.serviceEvidence,payrollEvidence:row.payrollEvidence,
  payoutAdjustmentId:row.payoutAdjustmentId,extraPaidSatang:row.extraPaidSatang,cycleId:row.cycleId,closingId:row.closingId});
async function writeLate({tx,uid,sale,claim,review,data,guards,now,serverTimestamp,verifySlip,touchCaseGuards}){
  if(!validLateInput(data))throw new SaleError("invalid-argument","ข้อมูลกระทบยอดย้อนหลังไม่ถูกต้อง");
  checkHistoricalTotals(sale,claim);
  const context=await lateContext(tx,sale,now);
  if(!context.allowed)fail(context.reason);
  const input=normalizedInput(data);
  if(!context.cashOptions.includes(input.cashHandling)||
    (context.paid?input.payoutMode==="unpaid_include":input.payoutMode!=="unpaid_include"))
    fail("สถานะบัญชีหรือรอบจ่ายเปลี่ยน กรุณาตรวจสอบใหม่");
  if(sale.paymentMethod==="scan") await verifySlip(sale);
  let adjustment=null;
  if(input.payoutMode==="paid_adjustment"){
    const id=input.payoutAdjustmentId;
    adjustment=await tx.get("financial_adjustments",id);
    const decision=await tx.get("financial_adjustment_decisions",id),
      head=await tx.get("financial_adjustment_heads","payout_"+context.payoutId),link=await tx.get(LINKS,id);
    if(link||!adjustment||!decision||!head||adjustment.id!==id||
       adjustment.targetType!=="payout"||adjustment.targetId!==context.payoutId||
       adjustment.targetKey!=="payout_"+context.payoutId||adjustment.subjectId!==sale.barberId||
       adjustment.dateKey!==context.cycleId||adjustment.evidenceRef!=="late-sale:"+sale.id||
       decision.id!==id||decision.targetKey!==adjustment.targetKey||decision.decision!=="approved"||
       head.targetId!==context.payoutId||head.lastAdjustmentId!==id||head.version!==decision.version||
       decision.version!==adjustment.expectedVersion+1||head.effectiveSatang!==adjustment.afterSatang||
       adjustment.originalSatang!==cents(context.original.totalAmount)||
       adjustment.deltaSatang!==input.extraPaidSatang||
       adjustment.afterSatang-adjustment.beforeSatang!==input.extraPaidSatang)
      fail("ต้องอ้างอิงคำขอปรับยอดจ่ายจริงที่อนุมัติและตรงกับบิลนี้");
  }
  const stamp=serverTimestamp();
  tx.create(LATE,sale.id,{
    id:sale.id,branchId:sale.branchId,branchName:sale.branchName,barberId:sale.barberId,barberName:sale.barberName,
    dateKey:sale.dateKey,createdAt:sale.createdAt,serviceTotal:sale.serviceTotal,tipAmount:sale.tipAmount,
    grandTotal:sale.grandTotal,paymentMethod:sale.paymentMethod,services:sale.services,
    checkoutUid:review.checkoutUid,checkoutRequestHash:checkoutRequestHash(sale),
    verifiedSatang:claim.verifiedSatang,cycleId:context.cycleId,closingId:context.closed?context.day.key:null,
    payoutId:context.payoutId,...input,reconciledByUid:uid,reconciledAt:stamp,
  });
  if(adjustment)tx.create(LINKS,adjustment.id,{billId:sale.id,payoutId:context.payoutId,deltaSatang:input.extraPaidSatang,linkedByUid:uid,linkedAt:stamp});
  tx.delete("pending_sale_paid_open",sale.id);
  touchCaseGuards(tx,guards,serverTimestamp);
}
function sameLateInput(record,data){
  return validLateInput(data)&&same(normalizedInput(record),normalizedInput(data));
}
module.exports={LATE,LINKS,validLateInput,lateContext,latePreview,latePublic,lateDetail,writeLate,sameLateInput};
