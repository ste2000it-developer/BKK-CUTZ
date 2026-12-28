import { useEffect, useRef, useState, type FormEvent } from "react";
import { bangkokBusinessDate } from "../../../shared/domain/cash-closing";
import { parseAdjustmentBaht, type AdjustmentKind, type AdjustmentTarget } from "../../../shared/domain/financial-adjustments";
import { adjustFinance, adjustmentTimestamp, listAdjustmentTargets, loadAdjustmentHistory, type AdjustmentHistory, type AdjustmentRow } from "../../../shared/firebase/repositories/financial-adjustments";
import "./adjustments.css";

const baht = (satang:number) => (satang/100).toLocaleString("th-TH",{style:"currency",currency:"THB"});
const delta = (n:number) => (n>0?"+":n<0?"−":"")+baht(Math.abs(n));
const lastCycle = (date:string) => date.slice(0,8)+(Number(date.slice(8))>=16?"16":"01");
const errorMessage=(e:unknown)=>e instanceof Error?e.message:"ไม่สามารถทำรายการได้ กรุณาลองใหม่";
const initial = () => new URLSearchParams(window.location.hash.split("?")[1]||"");
type Preview = {id:string;target:AdjustmentTarget;version:number;before:number;after:number;reason:string;evidence:string};
type Review = {row:AdjustmentRow;decision:"approved"|"rejected";note:string};

export function AdjustmentsPage() {
  const [kind,setKind]=useState<AdjustmentKind>(()=>initial().get("kind")==="payout"?"payout":"cash");
  const [date,setDate]=useState(()=> {
    const given=initial().get("date");
    return given && /^\d{4}-\d{2}-\d{2}$/.test(given) && given<=bangkokBusinessDate()?given:
      initial().get("kind")==="payout"?lastCycle(bangkokBusinessDate()):bangkokBusinessDate();
  });
  const preferred=useRef(initial().get("target"));
  const [targets,setTargets]=useState<AdjustmentTarget[]>([]);
  const [unsupported,setUnsupported]=useState(0);
  const [selectedId,setSelectedId]=useState("");
  const [loading,setLoading]=useState(true);
  const [historyLoading,setHistoryLoading]=useState(false);
  const [historyState,setHistoryState]=useState<{key:string;data:AdjustmentHistory}|null>(null);
  const [reload,setReload]=useState(0);
  const [targetsReload,setTargetsReload]=useState(0);
  const [error,setError]=useState("");
  const [historyError,setHistoryError]=useState("");
  const [actionError,setActionError]=useState("");
  const [message,setMessage]=useState("");
  const [amount,setAmount]=useState("");
  const [reason,setReason]=useState("");
  const [evidence,setEvidence]=useState("");
  const [preview,setPreview]=useState<Preview|null>(null);
  const [review,setReview]=useState<Review|null>(null);
  const [busy,setBusy]=useState(false);
  const target=targets.find(t=>t.targetId===selectedId&&t.targetType===kind&&t.dateKey===date);
  const history=historyState?.key===target?.targetKey?historyState?.data:undefined;
  const pending=!!preview||!!review;

  useEffect(()=>{
    let active=true;
    setLoading(true);setError("");setTargets([]);setSelectedId("");setHistoryState(null);
    setUnsupported(0);setHistoryError("");setActionError("");setMessage("");
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || date>bangkokBusinessDate()){
      setLoading(false);setError("กรุณาเลือกวันที่ไม่เกินวันนี้");return;
    }
    if(kind==="payout"&&!/-(01|16)$/.test(date)){
      setLoading(false);setError("รอบจ่ายเงินช่างต้องเป็นวันที่ 1 หรือ 16");return;
    }
    void listAdjustmentTargets(kind,date).then(result=>{
      if(!active)return;
      setTargets(result.targets);setUnsupported(result.unsupported);
      setSelectedId(result.targets.find(t=>t.targetId===preferred.current)?.targetId||result.targets[0]?.targetId||"");
      preferred.current=null;
    }).catch(e=>{if(active)setError(errorMessage(e));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[kind,date,targetsReload]);

  useEffect(()=>{
    let active=true;
    setHistoryState(null);setHistoryError("");setHistoryLoading(!!target);
    if(!target)return;
    void loadAdjustmentHistory(target).then(data=>{if(active)setHistoryState({key:target.targetKey,data});})
      .catch(e=>{if(active)setHistoryError(errorMessage(e));}).finally(()=>{if(active)setHistoryLoading(false);});
    return()=>{active=false;};
  },[target,reload]);

  function resetForm(){
    setAmount("");setReason("");setEvidence("");setPreview(null);setReview(null);setActionError("");setMessage("");
  }
  function changeKind(next:AdjustmentKind){
    resetForm();setKind(next);setDate(next==="payout"?lastCycle(bangkokBusinessDate()):bangkokBusinessDate());
  }
  function requestPreview(e:FormEvent){
    e.preventDefault();
    if(!target||!history||busy||pending)return;
    const after=parseAdjustmentBaht(amount);
    if(after===null||after===history.effectiveSatang||reason.trim().length<3||evidence.trim().length<3){
      setActionError("ระบุยอดใหม่ที่ต่างจากยอดล่าสุด เหตุผล และเลขอ้างอิงหลักฐานให้ครบ");return;
    }
    setActionError("");setMessage("");
    setPreview({id:crypto.randomUUID(),target,version:history.version,before:history.effectiveSatang,after,reason:reason.trim(),evidence:evidence.trim()});
  }
  async function confirmRequest(){
    if(!preview||busy)return;
    setBusy(true);setActionError("");
    try{
      await adjustFinance({action:"request",id:preview.id,targetType:preview.target.targetType,targetId:preview.target.targetId,
        expectedVersion:preview.version,beforeSatang:preview.before,afterSatang:preview.after,reason:preview.reason,evidenceRef:preview.evidence});
      resetForm();setMessage("บันทึกคำขอแล้ว ยังไม่เปลี่ยนยอดจนกว่าจะยืนยันอนุมัติ");setReload(v=>v+1);
    }catch(e){setActionError(errorMessage(e));}
    finally{setBusy(false);}
  }
  async function confirmReview(){
    if(!review||busy)return;
    if(review.decision==="rejected"&&review.note.trim().length<3){setActionError("ระบุเหตุผลที่ไม่อนุมัติ");return;}
    setBusy(true);setActionError("");
    try{
      await adjustFinance({action:"decide",id:review.row.id,decision:review.decision,note:review.note.trim()});
      setReview(null);setMessage(review.decision==="approved"?"บันทึกยอดปรับใหม่แล้ว โดยคงประวัติเดิม":"บันทึกผลไม่อนุมัติแล้ว");
      setReload(v=>v+1);
    }catch(e){setActionError(errorMessage(e));}
    finally{setBusy(false);}
  }

  return <section className="adj-page ui-page" aria-label="รายการปรับยอด">
    <header className="ui-page-header adj-header">
      <div><h2>ปรับยอดย้อนหลัง</h2><p>แก้ยอดที่บันทึกคลาดเคลื่อน โดยเก็บต้นฉบับและประวัติแยกไว้</p></div>
      <button className="ui-button-secondary" type="button" disabled={busy||pending||historyLoading||loading}
        onClick={()=>{preferred.current=selectedId;setTargetsReload(v=>v+1);}}>
        <i className="fa-solid fa-rotate-right" aria-hidden="true"/> โหลดใหม่
      </button>
    </header>
    {message&&<p role="status" className="adj-message">{message}</p>}
    <section className="adj-panel ui-section">
      <div className="adj-tabs" aria-label="ประเภทการปรับยอด">
        <button type="button" disabled={busy||pending} aria-pressed={kind==="cash"} onClick={()=>changeKind("cash")}>เงินสดที่นับจริง</button>
        <button type="button" disabled={busy||pending} aria-pressed={kind==="payout"} onClick={()=>changeKind("payout")}>ยอดที่จ่ายช่างจริง</button>
      </div>
      <div className="adj-fields">
        <label>{kind==="cash"?"วันที่ปิดร้าน":"วันจ่ายเงินช่าง (1 หรือ 16)"}
          <input type="date" value={date} max={bangkokBusinessDate()} disabled={busy||pending} onChange={e=>{resetForm();setDate(e.target.value);}}/>
        </label>
        <label>{kind==="cash"?"สาขาที่ปิดยอดแล้ว":"ช่างที่บันทึกจ่ายแล้ว"}
          <select disabled={loading||busy||pending||!targets.length} value={selectedId} onChange={e=>{resetForm();setSelectedId(e.target.value);}}>
            {!targets.length&&<option value="">ไม่พบรายการ</option>}
            {targets.map(t=><option value={t.targetId} key={t.targetId}>{t.subjectName}</option>)}
          </select>
        </label>
      </div>
      {loading&&<p role="status">กำลังโหลดประวัติ...</p>}
      {error&&<p className="adj-error" role="alert">{error}</p>}
      {unsupported>0&&<p className="adj-note">{unsupported} รายการเดิมมีข้อมูลไม่ครบหรือไม่ตรงรูปแบบ จึงไม่เปิดให้ปรับยอด</p>}
      {!loading&&!error&&!target&&<p>ไม่พบรายการที่ปิดยอดและรองรับการปรับในวันที่เลือก</p>}
    </section>

    {target&&<section className="adj-panel ui-section">
      <h3>{target.subjectName}</h3>
      <div className="adj-totals">
        <div><span>ยอดบันทึกเดิม</span><strong>{baht(target.originalSatang)}</strong></div>
        <div><span>ยอดหลังปรับที่อนุมัติแล้ว</span><strong>{history?baht(history.effectiveSatang):"—"}</strong></div>
        <div><span>ส่วนต่างสะสม</span><strong>{history?delta(history.effectiveSatang-target.originalSatang):"—"}</strong></div>
      </div>
      <p className="adj-note">{kind==="cash"?"สำหรับแก้ยอดเงินสดที่นับจริงเท่านั้น ไม่เปลี่ยนยอดขาย ค่าใช้จ่าย หรือยอดคาดหมายเดิม":"สำหรับแก้ยอดที่จ่ายจริงตามหลักฐานเท่านั้น ไม่คำนวณค่ามือ ยอดเบิก หรือยอดยกมาใหม่ และไม่โอนเงิน"} · รายงานและ Excel เดิมยังแสดงต้นฉบับ</p>
      {historyLoading&&<p role="status">กำลังตรวจประวัติการปรับยอด...</p>}
      {historyError&&<p className="adj-error" role="alert">{historyError}</p>}
      {history&&<form className="adj-form" onSubmit={requestPreview}>
        <h3>สร้างคำขอปรับยอด</h3>
        <label>ยอดที่ถูกต้อง (บาท)<input inputMode="decimal" placeholder="0.00" value={amount} onChange={e=>setAmount(e.target.value)} required maxLength={12} disabled={busy||pending}/></label>
        <label>เหตุผล<textarea value={reason} onChange={e=>setReason(e.target.value)} rows={3} required minLength={3} maxLength={1000} disabled={busy||pending}/></label>
        <label>เลขอ้างอิงหลักฐาน<input value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder="เลขสลิป / เลขเอกสาร / สมุดนับเงิน" required minLength={3} maxLength={500} disabled={busy||pending}/></label>
        {actionError&&!preview&&!review&&<p role="alert" className="adj-error">{actionError}</p>}
        <button className="ui-button-primary" type="submit" disabled={busy||pending}>ตรวจสอบคำขอ</button>
      </form>}
      {preview&&<div className="adj-confirm" role="region" aria-label="ตรวจสอบคำขอ">
        <h3>ยืนยันสร้างคำขอ</h3>
        <p>{baht(preview.before)} → {baht(preview.after)} ({delta(preview.after-preview.before)})</p>
        <p>เหตุผล: {preview.reason}</p><p>หลักฐานอ้างอิง: {preview.evidence}</p>
        {actionError&&<p role="alert" className="adj-error">{actionError}</p>}
        <div className="adj-actions"><button className="ui-button-secondary" type="button" disabled={busy} onClick={()=>{setPreview(null);setActionError("");setReload(v=>v+1);}}>กลับ / โหลดใหม่</button>
          <button className="ui-button-primary" type="button" disabled={busy} onClick={()=>void confirmRequest()}>{busy?"กำลังบันทึก...":"สร้างคำขอ"}</button></div>
      </div>}
    </section>}

    {history&&<section className="adj-panel ui-section">
      <h3>ประวัติคำขอและผลการตรวจสอบ</h3>
      {!history.rows.length&&<p>ยังไม่มีประวัติการปรับยอด</p>}
      {history.rows.map(row=>{
        const decision=row.decisionRecord;
        const stale=row.expectedVersion!==history.version||row.beforeSatang!==history.effectiveSatang;
        return <article key={row.id} className="adj-row">
          <div className="adj-row-header"><strong>{baht(row.beforeSatang)} → {baht(row.afterSatang)}</strong>
            <span className={"adj-status "+(decision?.decision||"pending")}>{decision?.decision==="approved"?"อนุมัติแล้ว":decision?.decision==="rejected"?"ไม่อนุมัติ":"รอตรวจสอบ"}</span></div>
          <p>{row.reason}</p><p>หลักฐาน: {row.evidenceRef}</p>
          {typeof row.evidenceRef==="string"&&row.evidenceRef.startsWith("late-sale:")&&<p>เลขคำขอสำหรับอ้างอิงบิลตกหล่น: <code>{row.id}</code></p>}
          <small>{adjustmentTimestamp(row.requestedAt)} · ผู้ขอ: {row.requestedByUid}</small>
          {decision&&<><small>{adjustmentTimestamp(decision.decidedAt)} · ผู้ตรวจสอบ: {decision.decidedByUid}</small>{decision.note&&<p>หมายเหตุ: {decision.note}</p>}</>}
          {!decision&&<><div className="adj-actions">
            <button type="button" className="ui-button-secondary" disabled={busy||pending} onClick={()=>{setActionError("");setReview({row,decision:"rejected",note:""});}}>ไม่อนุมัติ</button>
            <button type="button" className="ui-button-primary" disabled={busy||pending||stale} onClick={()=>{setActionError("");setReview({row,decision:"approved",note:""});}}>อนุมัติ</button>
          </div>{stale&&<small>ยอดเปลี่ยนแล้ว กรุณาไม่อนุมัติคำขอนี้และสร้างคำขอใหม่</small>}</>}
          {review?.row.id===row.id&&<div className="adj-confirm">
            <h4>{review.decision==="approved"?"ยืนยันอนุมัติยอดใหม่":"ยืนยันไม่อนุมัติ"}</h4>
            {review.decision==="approved"&&<p>ปรับจาก {baht(row.beforeSatang)} เป็น {baht(row.afterSatang)} ตามหลักฐานที่ตรวจสอบแล้ว</p>}
            <label>{review.decision==="rejected"?"เหตุผลที่ไม่อนุมัติ":"หมายเหตุ (ถ้ามี)"}<textarea rows={2} maxLength={1000} disabled={busy} value={review.note} onChange={e=>setReview({...review,note:e.target.value})}/></label>
            {actionError&&<p role="alert" className="adj-error">{actionError}</p>}
            <div className="adj-actions">
              <button type="button" className="ui-button-secondary" disabled={busy} onClick={()=>{setReview(null);setActionError("");setReload(v=>v+1);}}>กลับ / โหลดใหม่</button>
              <button type="button" className="ui-button-primary" disabled={busy} onClick={()=>void confirmReview()}>{busy?"กำลังบันทึก...":"ยืนยันผลตรวจสอบ"}</button>
            </div>
          </div>}
        </article>;
      })}
    </section>}
  </section>;
}
