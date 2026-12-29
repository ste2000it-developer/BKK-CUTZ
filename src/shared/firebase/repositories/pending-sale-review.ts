import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../client";
import type { PosTransaction } from "../../domain/pos-payment";

export type PendingSaleStatus = "pending" | "recorded" | "voided" | "cancelled" | "paid_pending" | "reconciled";
export type Disposition = "not_received" | "refunded";
export type ReviewSummary = {
  id: string; branchId: string; branchName: string; barberName: string;
  dateKey: string; createdAt: string; grandTotal: number; paymentMethod: "cash" | "scan";
  checkoutRequestHash: string;
};
export type ReviewDetail = {
  id: string; status: PendingSaleStatus; review: ReviewSummary;
  disposition?: Disposition; reason?: string;
  payloadAvailable: boolean; paid?: { verifiedSatang: number; evidence: string };
  latePreview?: LatePreview; late?: LateDetail;
};
type StatusResult = { id: string; status: PendingSaleStatus; disposition?: Disposition; reason?: string };
const invoke = <T, R>(data: T) => httpsCallable<T, R>(getFunctions(app, "asia-southeast1"), "reviewPendingPosSale")(data).then(r => r.data);
function verifyStatus(result: StatusResult, id: string) {
  if (result?.id !== id || !["pending", "recorded", "voided", "cancelled", "paid_pending", "reconciled"].includes(result.status))
    throw new Error("ยังยืนยันสถานะบิลไม่ได้ กรุณาลองใหม่");
}
export async function requestPendingSaleReview(sale: PosTransaction) {
  const result = await invoke<{action: "request"; sale: PosTransaction}, StatusResult>({ action: "request", sale });
  verifyStatus(result, sale.id);
  return result.status;
}
export async function listPendingSaleReviews() {
  return invoke<{action: "list"}, {reviews: ReviewSummary[]; paidOpen: ReviewSummary[]; morePaid: boolean}>({ action: "list" });
}
export async function inspectPendingSaleReview(id: string) {
  const result = await invoke<{action: "inspect"; id: string}, ReviewDetail>({ action: "inspect", id });
  verifyStatus(result, id);
  if (result.review?.id !== id) throw new Error("ข้อมูลคำขอไม่ตรงกับเลขบิล");
  return result;
}
export async function cancelPendingSaleReview(review: ReviewSummary, disposition: Disposition, reason: string) {
  const result = await invoke({ action: "cancel", id: review.id, checkoutRequestHash: review.checkoutRequestHash,
    disposition, reason, confirmed: true }) as StatusResult;
  verifyStatus(result, review.id);
  if (result.status !== "cancelled") throw new Error("ยังไม่ยืนยันการยกเลิก");
  return result;
}

export async function markPendingSalePaid(review: ReviewSummary, verifiedSatang: number, evidence: string) {
  const result = await invoke({ action: "markPaid", id: review.id, checkoutRequestHash: review.checkoutRequestHash,
    verifiedSatang, evidence, confirmed: true }) as StatusResult;
  verifyStatus(result,review.id);
  if (result.status !== "paid_pending") throw new Error("ยังไม่ยืนยันการรับช่วงบิล");
  return result;
}
export async function recoverPaidPendingSale(review: ReviewSummary) {
  const result=await invoke({action:"recoverPaid",id:review.id,checkoutRequestHash:review.checkoutRequestHash}) as StatusResult;
  verifyStatus(result,review.id);
  if (result.status!=="recorded") throw new Error("ยังไม่ยืนยันการบันทึกบิล");
  return result;
}

export type CashHandling="counted_in_close"|"separate_cash"|"bank_verified"|"no_close_manual";
export type LatePayoutMode="unpaid_include"|"paid_adjustment"|"paid_no_difference";
export type LatePreview={allowed:boolean;reason:string;closed:boolean;cycleId:string;payoutId:string|null;paid:boolean;cashOptions:CashHandling[];
  serviceTotal:number;tipAmount:number;services:{name:string;price:number}[]};
export type LateReceipt={id:string;branchId:string;branchName:string;barberId:string;barberName:string;dateKey:string;createdAt:string;
  serviceTotal:number;total:number;tipAmount:number;grandTotal:number;paymentMethod:"cash"|"scan";payoutMode:LatePayoutMode;services:{price:number}[]};
export type LateInput={cashHandling:CashHandling;cashEvidence:string;serviceEvidence:string;payoutMode:LatePayoutMode;
  payoutAdjustmentId:string;extraPaidSatang:number;payrollEvidence:string;confirmed:true};
export type LateDetail=LateReceipt&Omit<LateInput,"confirmed">&{cycleId:string;closingId:string|null};
export async function reconcileLateSale(review:ReviewSummary,input:LateInput){
  const result=await invoke({action:"reconcileLate",id:review.id,checkoutRequestHash:review.checkoutRequestHash,...input}) as StatusResult;
  verifyStatus(result,review.id);
  if(result.status!=="reconciled")throw new Error("ยังยืนยันการกระทบยอดไม่ได้");
  return result;
}
type Cursor={dateKey:string;id:string};
export async function listLateSales(start:string,end:string):Promise<LateReceipt[]> {
  let cursor:Cursor|null=null;
  const result:LateReceipt[]=[],ids=new Set<string>();
  // Never silently truncate a finance or payroll preview.
  for(let i=0;i<100;i++){
    const page: {rows:LateReceipt[];next:Cursor|null}=await invoke<{action:"listLate";start:string;end:string;cursor:Cursor|null},{rows:LateReceipt[];next:Cursor|null}>({action:"listLate",start,end,cursor});
    for(const row of page.rows){
      if(ids.has(row.id)||row.dateKey<start||row.dateKey>end||!Number.isFinite(row.grandTotal))throw new Error("ข้อมูลยอดตกหล่นไม่สอดคล้องกัน");
      ids.add(row.id);result.push(row);
    }
    if(!page.next)return result;
    cursor=page.next;
  }
  throw new Error("รายการยอดตกหล่นเกินขอบเขต กรุณาตรวจสอบช่วงวันที่");
}
