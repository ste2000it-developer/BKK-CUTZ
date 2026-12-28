import { useEffect, useRef, useState, type FormEvent } from "react";
import { cancelPendingSaleReview, inspectPendingSaleReview, listPendingSaleReviews, markPendingSalePaid, recoverPaidPendingSale, reconcileLateSale, type CashHandling, type LatePayoutMode, type Disposition, type ReviewDetail, type ReviewSummary } from "../../../shared/firebase/repositories/pending-sale-review";
import "./pending-sales.css";

const labels = { pending: "ยังไม่พบบิลในระบบ", recorded: "บิลถูกบันทึกแล้ว", voided: "บิลถูกยกเลิกแล้ว", cancelled: "อนุมัติยกเลิกบิลค้างแล้ว", paid_pending: "รับเงินแล้ว — รอกระทบยอด", reconciled: "กระทบยอดย้อนหลังแล้ว" };
const methods = { cash: "เงินสด", scan: "สแกนจ่าย" };
const amount = (n: number) => n.toLocaleString("th-TH", { style: "currency", currency: "THB" });
const errorText = (e: unknown) => e instanceof Error ? e.message : "ตรวจสอบไม่สำเร็จ กรุณาลองใหม่";
export function PendingSaleReviewsPage() {
  const [cashHandling,setCashHandling]=useState<CashHandling|"">("");
  const [cashEvidence,setCashEvidence]=useState("");
  const [serviceEvidence,setServiceEvidence]=useState("");
  const [payoutMode,setPayoutMode]=useState<LatePayoutMode|"">("");
  const [adjustmentId,setAdjustmentId]=useState("");
  const [extraPaid,setExtraPaid]=useState("");
  const [payrollEvidence,setPayrollEvidence]=useState("");
  const [lateConfirmed,setLateConfirmed]=useState(false);
  const [rows, setRows] = useState<ReviewSummary[]>([]);
  const [paidRows,setPaidRows]=useState<ReviewSummary[]>([]);
  const [morePaid,setMorePaid]=useState(false);
  const [verifiedAmount,setVerifiedAmount]=useState("");
  const verifiedSatang=/^\d{1,9}(?:\.\d{1,2})?$/.test(verifiedAmount.trim())?Math.round(Number(verifiedAmount)*100):null;
  const [id, setId] = useState("");
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [disposition, setDisposition] = useState<Disposition | "received" | "">("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const lock = useRef(false);
  useEffect(() => {
    let live = true;
    void listPendingSaleReviews().then(result => { if (live) {setRows(result.reviews);setPaidRows(result.paidOpen);setMorePaid(result.morePaid);} })
      .catch(e => { if (live) setError(errorText(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);
  async function refresh() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { const result=await listPendingSaleReviews();setRows(result.reviews);setPaidRows(result.paidOpen);setMorePaid(result.morePaid); }
    catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }
  async function inspect(billId: string) {
    if (!billId.trim() || lock.current) return;
    lock.current = true; setBusy(true); setError(""); setDetail(null);
    setCashHandling("");setCashEvidence("");setServiceEvidence("");setPayoutMode("");setAdjustmentId("");setExtraPaid("");setPayrollEvidence("");setLateConfirmed(false);
    setId(billId.trim()); setReason(""); setDisposition(""); setVerifiedAmount(""); setConfirmed(false);
    try { setDetail(await inspectPendingSaleReview(billId.trim())); }
    catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }
  async function reloadLists() {
    const result=await listPendingSaleReviews();
    setRows(result.reviews);setPaidRows(result.paidOpen);setMorePaid(result.morePaid);
  }
  async function submitReview(e: FormEvent) {
    e.preventDefault();
    if (lock.current || !detail || !["pending","paid_pending"].includes(detail.status) || !disposition || reason.trim().length < 5 || !confirmed) return;
    if (detail.status==="paid_pending" && disposition!=="refunded") return;
    if (disposition==="received" && (!detail.payloadAvailable || verifiedSatang===null || verifiedSatang<=0 || verifiedSatang!==Math.round(detail.review.grandTotal*100))) return;
    lock.current = true; setBusy(true); setError("");
    try {
      if(disposition==="received") await markPendingSalePaid(detail.review,verifiedSatang!,reason.trim());
      else await cancelPendingSaleReview(detail.review, disposition, reason.trim());
      setDetail(await inspectPendingSaleReview(detail.id));setDisposition("");setReason("");setVerifiedAmount("");
      await reloadLists();
    } catch (e) {
      setError(errorText(e));
      // A competing sale may have committed. A fresh inspection is required
      // before the form is enabled again, including ambiguous network errors.
      setDetail(null);
    } finally { setConfirmed(false); lock.current = false; setBusy(false); }
  }
  async function recover() {
    if(lock.current || !detail || detail.status!=="paid_pending")return;
    lock.current=true;setBusy(true);setError("");
    try {
      await recoverPaidPendingSale(detail.review);
      setDetail(await inspectPendingSaleReview(detail.id));await reloadLists();
    }catch(e){
      setError(errorText(e));
      try{setDetail(await inspectPendingSaleReview(detail.id));}catch{setDetail(null);}
    }finally{lock.current=false;setBusy(false);setConfirmed(false);}
  }
  const preview=detail?.latePreview;
  const effectiveMode:LatePayoutMode|""=preview?.allowed&&!preview.paid?"unpaid_include":payoutMode;
  const extraSatang=/^\d{1,9}(?:\.\d{1,2})?$/.test(extraPaid.trim())?Math.round(Number(extraPaid)*100):0;
  const lateReady=Boolean(detail?.status==="paid_pending"&&preview?.allowed&&cashHandling&&cashEvidence.trim().length>=5&&
    serviceEvidence.trim().length>=5&&effectiveMode&&payrollEvidence.trim().length>=5&&lateConfirmed&&
    (effectiveMode!=="paid_adjustment"||extraSatang>0&&adjustmentId.trim().length===36));
  async function postLate(e:FormEvent){
    e.preventDefault();
    if(lock.current||!lateReady||!detail||!cashHandling||!effectiveMode)return;
    lock.current=true;setBusy(true);setError("");
    try{
      await reconcileLateSale(detail.review,{cashHandling,cashEvidence:cashEvidence.trim(),serviceEvidence:serviceEvidence.trim(),
        payoutMode:effectiveMode,payoutAdjustmentId:effectiveMode==="paid_adjustment"?adjustmentId.trim():"",
        extraPaidSatang:effectiveMode==="paid_adjustment"?extraSatang:0,payrollEvidence:payrollEvidence.trim(),confirmed:true});
      setDetail(await inspectPendingSaleReview(detail.id));await reloadLists();
    }catch(err){
      setError(errorText(err));
      try{setDetail(await inspectPendingSaleReview(detail.id));}catch{setDetail(null);}
    }finally{lock.current=false;setBusy(false);setLateConfirmed(false);}
  }
  const cashLabels:Record<CashHandling,string>={counted_in_close:"เงินสดรวมอยู่ในยอดนับเดิมแล้ว",separate_cash:"เงินสดแยกจากยอดนับเดิม (มีหลักฐาน)",bank_verified:"ตรวจสอบรายการโอนแล้ว",no_close_manual:"ไม่มีใบปิดยอดเดิม ตรวจเงินสดจากหลักฐานแยก"};
  return <section className="pending-reviews">
    <header><h1>ตรวจสอบบิลค้าง</h1><p>ตรวจสอบคำขอจากเครื่อง POS โดยไม่แก้ไขยอดขายหรือทำรายการคืนเงินอัตโนมัติ</p></header>
    <section className="pending-reviews-card">
      <form onSubmit={e => { e.preventDefault(); void inspect(id); }} className="pending-reviews-search">
        <label>เลขบิล<input value={id} disabled={busy} maxLength={128} onChange={e => { setId(e.target.value); setDetail(null); }} placeholder="เลขบิลจาก POS" /></label>
        <button type="submit" disabled={busy || !id.trim()}>ตรวจสอบเลขบิล</button>
      </form>
      <div className="pending-reviews-heading"><h2>รับเงินแล้ว รอกระทบยอด</h2></div>
      {morePaid && <p role="status">แสดง 100 รายการล่าสุด ยังมีรายการเพิ่มเติม กรุณาค้นจากเลขบิล</p>}
      {loading ? <p>กำลังโหลด...</p> : paidRows.length===0 ? <p>ไม่มีบิลรับเงินรอกระทบยอด</p> :
        <ul className="pending-reviews-list">{paidRows.map(row=><li key={row.id}><button type="button" disabled={busy} onClick={()=>void inspect(row.id)}>
          <strong>{row.branchName} · {amount(row.grandTotal)}</strong><span>{row.dateKey} · {methods[row.paymentMethod]} · {row.barberName}</span><small>{row.id}</small>
        </button></li>)}</ul>}
      <div className="pending-reviews-heading"><h2>คำขอล่าสุด (50 รายการ)</h2><button type="button" disabled={busy || loading} onClick={() => void refresh()}>รีเฟรชรายการ</button></div>
      {loading ? <p role="status">กำลังโหลด...</p> : rows.length === 0 ? <p>ไม่มีคำขอตรวจสอบ</p> :
        <ul className="pending-reviews-list">{rows.map(row => <li key={row.id}><button type="button" disabled={busy} onClick={() => void inspect(row.id)}>
          <strong>{row.branchName} · {amount(row.grandTotal)}</strong><span>{row.dateKey} · {methods[row.paymentMethod]} · {row.barberName}</span><small>{row.id}</small>
        </button></li>)}</ul>}
    </section>
    {error && <p className="pending-reviews-error" role="alert">{error}</p>}
    {detail && <section className="pending-reviews-card">
      <h2>{labels[detail.status]}</h2><dl>
        <dt>เลขบิล</dt><dd>{detail.id}</dd><dt>สาขา</dt><dd>{detail.review.branchName} ({detail.review.branchId})</dd>
        <dt>วันที่</dt><dd>{detail.review.dateKey}</dd><dt>ช่าง</dt><dd>{detail.review.barberName}</dd>
        <dt>ยอดที่ POS แจ้ง</dt><dd>{amount(detail.review.grandTotal)}</dd><dt>วิธีจ่าย</dt><dd>{methods[detail.review.paymentMethod]}</dd>
      </dl>
      {detail.paid && <p>ยอดเงินจริงที่ยืนยัน: {amount(detail.paid.verifiedSatang/100)} · หลักฐาน: {detail.paid.evidence}</p>}
      {detail.status==="paid_pending" && <>
        <p>รายการนี้ยังไม่ใช่ยอดขาย ไม่รับชำระซ้ำ บันทึกได้เฉพาะบิลเดิมที่ยังผ่านเงื่อนไขวันทำการและรอบจ่ายของระบบ หากปิดวันแล้วห้ามแก้ย้อนหลัง</p>
        <button type="button" disabled={busy} onClick={()=>void recover()}>บันทึกบิลเดิม (ไม่รับเงินเพิ่ม)</button>
        {preview?.allowed ? <form onSubmit={postLate} className="pending-reviews-form">
          <h3>บันทึกรายรับตกหล่นหลังปิดบัญชี</h3>
          <p>ค่าบริการ {amount(preview.serviceTotal)} · ทิป {amount(preview.tipAmount)} · รอบจ่าย {preview.cycleId}</p>
          <ul>{preview.services.map((line,i)=><li key={i}>{line.name} · {amount(line.price)}</li>)}</ul>
          <label>ตรวจสอบเงินรับ<select aria-label="ตรวจสอบเงินรับ" value={cashHandling} disabled={busy} onChange={e=>{setCashHandling(e.target.value as CashHandling|"");setLateConfirmed(false);}}>
            <option value="">เลือกผลตรวจสอบ</option>{preview.cashOptions.map(v=><option value={v} key={v}>{cashLabels[v]}</option>)}
          </select></label>
          <label>หลักฐานเงินรับ<textarea aria-label="หลักฐานเงินรับ" value={cashEvidence} maxLength={500} disabled={busy} onChange={e=>{setCashEvidence(e.target.value);setLateConfirmed(false);}} /></label>
          <label>หลักฐานบริการและทิปเดิม<textarea aria-label="หลักฐานบริการและทิปเดิม" value={serviceEvidence} maxLength={500} disabled={busy} onChange={e=>{setServiceEvidence(e.target.value);setLateConfirmed(false);}} /></label>
          {preview.paid?<><label>ผลตรวจสอบเงินช่างรอบเดิม<select aria-label="ผลตรวจสอบเงินช่างรอบเดิม" value={payoutMode} disabled={busy} onChange={e=>{setPayoutMode(e.target.value as LatePayoutMode|"");setLateConfirmed(false);}}>
            <option value="">เลือกรายการ</option><option value="paid_adjustment">จ่ายส่วนเพิ่มแล้วและมีใบปรับยอดที่อนุมัติ</option><option value="paid_no_difference">ตรวจสอบแล้วไม่มียอดจ่ายเพิ่ม</option>
          </select></label>
          {payoutMode==="paid_adjustment"&&<>
            <p>ใช้รหัสอ้างอิง <strong>late-sale:{detail.id}</strong> ในคำขอปรับยอดจ่ายจริงที่ตรงกับบิลนี้ และต้องอนุมัติก่อน</p>
            <a href={"#admin-adjustments?kind=payout&date="+encodeURIComponent(preview.cycleId)+"&target="+encodeURIComponent(preview.payoutId??"")}>เปิดหน้าปรับยอดจ่ายจริง</a>
            <label>เลขคำขอปรับยอดที่อนุมัติ<input value={adjustmentId} disabled={busy} maxLength={36} onChange={e=>{setAdjustmentId(e.target.value);setLateConfirmed(false);}} /></label>
            <label>ยอดจ่ายเพิ่มที่ตรวจสอบ (บาท)<input inputMode="decimal" value={extraPaid} disabled={busy} maxLength={13} onChange={e=>{setExtraPaid(e.target.value);setLateConfirmed(false);}} /></label>
          </>}</>:<p>รอบนี้ยังไม่จ่าย: บิลตกหล่นจะเข้าคำนวณเงินช่างในรอบเดิมตามสูตรปัจจุบัน ไม่จ่ายเพิ่มด้วยมือซ้ำ</p>}
          <label>หลักฐานตรวจสอบเงินช่าง<textarea aria-label="หลักฐานตรวจสอบเงินช่าง" value={payrollEvidence} maxLength={500} disabled={busy} onChange={e=>{setPayrollEvidence(e.target.value);setLateConfirmed(false);}} /></label>
          <label className="pending-reviews-check"><input type="checkbox" checked={lateConfirmed} disabled={busy} onChange={e=>setLateConfirmed(e.target.checked)} />ยืนยันตรวจสอบเงินจริง บริการ ทิป และเงินช่างแล้ว ไม่บันทึกซ้ำ และเข้าใจว่าเก็บยอดตกหล่นแยก ไม่แก้ใบปิดยอดหรือใบจ่ายเดิม</label>
          <button type="submit" disabled={busy||!lateReady}>ยืนยันบันทึกรายรับตกหล่น</button>
        </form>:preview&&<p>ยังบันทึกยอดตกหล่นไม่ได้: {preview.reason}</p>}
      </>}
      {detail.status==="reconciled"&&detail.late&&<div role="status">
        <p>รายรับตกหล่น {amount(detail.late.grandTotal)} · {cashLabels[detail.late.cashHandling]}</p>
        <p>หลักฐานเงินรับ: {detail.late.cashEvidence} · บริการ: {detail.late.serviceEvidence}</p>
        <p>รอบจ่าย {detail.late.cycleId} · {detail.late.payoutMode==="unpaid_include"?"รวมในรอบที่ยังไม่จ่าย":detail.late.payoutMode==="paid_adjustment"?"อ้างอิงคำขอปรับยอด "+detail.late.payoutAdjustmentId:"ยืนยันไม่มียอดจ่ายเพิ่ม"} · {detail.late.payrollEvidence}</p>
      </div>}
      {(detail.status === "pending" || detail.status==="paid_pending") ? <form onSubmit={submitReview} className="pending-reviews-form">
        <p>ตรวจสอบเงินสดหรือรายการโอนและหลักฐานจริงก่อนอนุมัติ {detail.status==="paid_pending"?"หากคืนเงินครบจริงแล้วจึงอนุมัติยกเลิก":"หากยังรับเงินไว้ ให้รับช่วงบิลแทนการยกเลิก"}</p>
        {detail.status==="pending" && !detail.payloadAvailable && <p>หากรับเงินจริง ให้ POS ส่งคำขอเดิมอีกครั้งก่อนเริ่มรับช่วงบิล</p>}
        <label>ผลตรวจสอบการชำระเงิน<select value={disposition} disabled={busy} onChange={e => { setDisposition(e.target.value as Disposition | "received" | ""); setConfirmed(false); }}>
          <option value="">เลือกผลตรวจสอบ</option>{detail.status==="pending" && <><option value="not_received">ไม่ได้รับเงิน</option><option value="received" disabled={!detail.payloadAvailable}>รับเงินจริงแล้ว</option></>}<option value="refunded">คืนเงินครบแล้ว</option>
        </select></label>
        {disposition==="received" && <label>ยอดเงินจริงที่ตรวจสอบ (บาท)<input inputMode="decimal" value={verifiedAmount} maxLength={13} disabled={busy} onChange={e=>{setVerifiedAmount(e.target.value);setConfirmed(false);}} placeholder="ระบุยอดที่ตรวจจากหลักฐาน" /></label>}
        <label>เหตุผลและหลักฐานอ้างอิง<textarea value={reason} maxLength={500} disabled={busy} onChange={e => { setReason(e.target.value); setConfirmed(false); }} rows={3} placeholder="ระบุผลตรวจสอบและหลักฐานที่ใช้อ้างอิง (ไม่ใส่ข้อมูลส่วนตัว)" /></label>
        <label className="pending-reviews-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />{disposition==="received"?"ยืนยันว่ารับเงินครบตรงกับบิลและตรวจหลักฐานจริงแล้ว เข้าใจว่ายังไม่บันทึกยอดขาย":"ยืนยันว่าตรวจสอบเงินและหลักฐานจริงแล้ว และเข้าใจว่าเลขบิลนี้จะถูกปิดถาวร"}</label>
        <button type="submit" disabled={busy || !disposition || reason.trim().length < 5 || !confirmed || (disposition==="received" && (!detail.payloadAvailable || verifiedSatang===null || verifiedSatang<=0 || verifiedSatang!==Math.round(detail.review.grandTotal*100)))}>{disposition==="received"?"รับช่วงบิลที่รับเงินแล้ว":"อนุมัติยกเลิกบิลที่ยังไม่บันทึก"}</button>
      </form> : detail.status==="reconciled"?null:detail.status === "cancelled" ? <p>ผลตรวจสอบ: {detail.disposition === "refunded" ? "คืนเงินครบแล้ว" : "ไม่ได้รับเงิน"} · {detail.reason}</p> : <p>ไม่สามารถอนุมัติยกเลิกบิลค้างนี้ได้</p>}
    </section>}
  </section>;
}
