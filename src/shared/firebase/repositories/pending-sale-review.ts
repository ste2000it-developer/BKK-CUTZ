import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../client";
import type { PosTransaction } from "../../domain/pos-payment";

export type PendingSaleStatus = "pending" | "recorded" | "voided" | "cancelled" | "paid_pending";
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
};
type StatusResult = { id: string; status: PendingSaleStatus; disposition?: Disposition; reason?: string };
const invoke = <T, R>(data: T) => httpsCallable<T, R>(getFunctions(app, "asia-southeast1"), "reviewPendingPosSale")(data).then(r => r.data);
function verifyStatus(result: StatusResult, id: string) {
  if (result?.id !== id || !["pending", "recorded", "voided", "cancelled", "paid_pending"].includes(result.status))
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
