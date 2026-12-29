import { collection, doc, getDocFromServer, getDocsFromServer, limit, query, where } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { app, db } from "../client";
import { adjustmentAmount, parseAdjustmentTarget, type AdjustmentKind, type AdjustmentTarget } from "../../domain/financial-adjustments";

const LIMIT = 500;
type RequestRow = {
  id: string; targetKey: string; expectedVersion: number; originalSatang: number; beforeSatang: number; afterSatang: number;
  deltaSatang: number; reason: string; evidenceRef: string; requestedByUid: string; requestedAt: unknown;
};
type DecisionRow = { id: string; targetKey: string; decision: "approved" | "rejected"; note: string; decidedByUid: string; decidedAt: unknown; version?: number };
export type AdjustmentRow = RequestRow & { decisionRecord?: DecisionRow };
export type AdjustmentHistory = { version: number; effectiveSatang: number; rows: AdjustmentRow[] };
type RequestInput = {
  action: "request"; id: string; targetType: AdjustmentKind; targetId: string; expectedVersion: number;
  beforeSatang: number; afterSatang: number; reason: string; evidenceRef: string;
};
type DecisionInput = { action: "decide"; id: string; decision: "approved" | "rejected"; note: string };
const bad = () => new Error("พบข้อมูลประวัติปรับยอดไม่ครบหรือไม่สอดคล้อง กรุณาโหลดใหม่และตรวจสอบ");
const stamp = (x: unknown): number => {
  if (!x || typeof (x as {toMillis?:unknown}).toMillis !== "function") throw bad();
  const time = (x as {toMillis():number}).toMillis();
  if (!Number.isFinite(time)) throw bad();
  return time;
};
const validVersion = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
async function lookup(name: string, field: string, value: string) {
  const rows = await getDocsFromServer(query(collection(db,name),where(field,"==",value),limit(LIMIT+1)));
  if(rows.size>LIMIT) throw new Error("รายการมากเกินขอบเขตที่รองรับ กรุณาตรวจสอบกับผู้ดูแลระบบ");
  return rows.docs;
}
export async function listAdjustmentTargets(kind: AdjustmentKind, dateKey: string) {
  const name=kind==="cash"?"daily_closings":"barber_payouts";
  const fields=kind==="cash"?["dateKey","businessDate"]:["payoutCycleId","payoutDate"];
  const snapshots=await Promise.all(fields.map(field=>lookup(name,field,dateKey)));
  const unique=new Map(snapshots.flat().map(d=>[d.id,d]));
  const all=[...unique.values()].map(d=>parseAdjustmentTarget(kind,d.id,dateKey,d.data()));
  const targets=all.filter((x):x is AdjustmentTarget=>x!==null).sort((a,b)=>a.subjectName.localeCompare(b.subjectName,"th"));
  return {targets,unsupported:all.length-targets.length};
}
export async function loadAdjustmentHistory(target: AdjustmentTarget): Promise<AdjustmentHistory> {
  const [headSnap,requests,decisions]=await Promise.all([
    getDocFromServer(doc(db,"financial_adjustment_heads",target.targetKey)),
    lookup("financial_adjustments","targetKey",target.targetKey),
    lookup("financial_adjustment_decisions","targetKey",target.targetKey),
  ]);
  const head=headSnap.exists()?headSnap.data():null;
  if(head && (head.targetKey!==target.targetKey || head.targetType!==target.targetType || head.targetId!==target.targetId ||
    head.originalSatang!==target.originalSatang || !validVersion(head.version) || head.version<1 || !adjustmentAmount(head.effectiveSatang))) throw bad();
  const decisionsById=new Map<string,DecisionRow>();
  for(const d of decisions){
    const row=d.data() as DecisionRow;
    if(row.id!==d.id || row.targetKey!==target.targetKey || !["approved","rejected"].includes(row.decision) ||
      typeof row.decidedByUid!=="string" || typeof row.note!=="string") throw bad();
    stamp(row.decidedAt);
    decisionsById.set(d.id,row);
  }
  const rows:AdjustmentRow[]=requests.map(d=>{
    const row=d.data() as RequestRow;
    if(row.id!==d.id || row.targetKey!==target.targetKey || row.originalSatang!==target.originalSatang ||
      !adjustmentAmount(row.beforeSatang) || !adjustmentAmount(row.afterSatang) || row.beforeSatang===row.afterSatang ||
      row.deltaSatang!==row.afterSatang-row.beforeSatang || !validVersion(row.expectedVersion) ||
      typeof row.reason!=="string" || typeof row.evidenceRef!=="string" || typeof row.requestedByUid!=="string") throw bad();
    stamp(row.requestedAt);
    const decisionRecord=decisionsById.get(d.id);decisionsById.delete(d.id);
    return {...row,decisionRecord};
  });
  if(decisionsById.size) throw bad();
  let total=target.originalSatang,version=0,lastId="";
  const approved=rows.filter(r=>r.decisionRecord?.decision==="approved").sort((a,b)=>(a.decisionRecord?.version??-1)-(b.decisionRecord?.version??-1));
  for(const row of approved){
    if(row.expectedVersion!==version || row.beforeSatang!==total || row.decisionRecord?.version!==version+1) throw bad();
    total=row.afterSatang;version+=1;lastId=row.id;
  }
  if((head?.version??0)!==version || (head?.effectiveSatang??target.originalSatang)!==total || (head&&head.lastAdjustmentId!==lastId)) throw bad();
  return {version,effectiveSatang:total,rows:rows.sort((a,b)=>stamp(b.requestedAt)-stamp(a.requestedAt)||a.id.localeCompare(b.id))};
}
export async function adjustFinance(input: RequestInput | DecisionInput): Promise<void> {
  const call=httpsCallable<RequestInput | DecisionInput,{id:string;alreadySaved:boolean}>(getFunctions(app,"asia-southeast1"),"adjustFinance");
  const result=await call(input);
  if(result.data.id!==input.id) throw new Error("ไม่สามารถยืนยันผลการบันทึก กรุณาโหลดรายการใหม่");
}
export function adjustmentTimestamp(value: unknown) {
  return new Intl.DateTimeFormat("th-TH",{timeZone:"Asia/Bangkok",dateStyle:"medium",timeStyle:"short"}).format(new Date(stamp(value)));
}
