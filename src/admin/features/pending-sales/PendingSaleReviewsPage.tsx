import { useEffect, useRef, useState, type FormEvent } from "react";
import { cancelPendingSaleReview, inspectPendingSaleReview, listPendingSaleReviews, type Disposition, type ReviewDetail, type ReviewSummary } from "../../../shared/firebase/repositories/pending-sale-review";
import "./pending-sales.css";

const labels = { pending: "ยังไม่พบบิลในระบบ", recorded: "บิลถูกบันทึกแล้ว", voided: "บิลถูกยกเลิกแล้ว", cancelled: "อนุมัติยกเลิกบิลค้างแล้ว" };
const methods = { cash: "เงินสด", scan: "สแกนจ่าย" };
const amount = (n: number) => n.toLocaleString("th-TH", { style: "currency", currency: "THB" });
const errorText = (e: unknown) => e instanceof Error ? e.message : "ตรวจสอบไม่สำเร็จ กรุณาลองใหม่";
export function PendingSaleReviewsPage() {
  const [rows, setRows] = useState<ReviewSummary[]>([]);
  const [id, setId] = useState("");
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [disposition, setDisposition] = useState<Disposition | "">("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const lock = useRef(false);
  useEffect(() => {
    let live = true;
    void listPendingSaleReviews().then(rows => { if (live) setRows(rows); })
      .catch(e => { if (live) setError(errorText(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);
  async function refresh() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { setRows(await listPendingSaleReviews()); }
    catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }
  async function inspect(billId: string) {
    if (!billId.trim() || lock.current) return;
    lock.current = true; setBusy(true); setError(""); setDetail(null);
    setId(billId.trim()); setReason(""); setDisposition(""); setConfirmed(false);
    try { setDetail(await inspectPendingSaleReview(billId.trim())); }
    catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }
  async function cancel(e: FormEvent) {
    e.preventDefault();
    if (lock.current || !detail || detail.status !== "pending" || !disposition || reason.trim().length < 5 || !confirmed) return;
    lock.current = true; setBusy(true); setError("");
    try {
      await cancelPendingSaleReview(detail.review, disposition, reason.trim());
      setDetail(await inspectPendingSaleReview(detail.id));
    } catch (e) {
      setError(errorText(e));
      // A competing sale may have committed. A fresh inspection is required
      // before the form is enabled again, including ambiguous network errors.
      setDetail(null);
    } finally { setConfirmed(false); lock.current = false; setBusy(false); }
  }
  return <section className="pending-reviews">
    <header><h1>ตรวจสอบบิลค้าง</h1><p>ตรวจสอบคำขอจากเครื่อง POS โดยไม่แก้ไขยอดขายหรือทำรายการคืนเงินอัตโนมัติ</p></header>
    <section className="pending-reviews-card">
      <form onSubmit={e => { e.preventDefault(); void inspect(id); }} className="pending-reviews-search">
        <label>เลขบิล<input value={id} disabled={busy} maxLength={128} onChange={e => { setId(e.target.value); setDetail(null); }} placeholder="เลขบิลจาก POS" /></label>
        <button type="submit" disabled={busy || !id.trim()}>ตรวจสอบเลขบิล</button>
      </form>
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
      {detail.status === "pending" ? <form onSubmit={cancel} className="pending-reviews-form">
        <p>ตรวจสอบเงินสดหรือรายการโอนและหลักฐานจริงก่อนอนุมัติ หากยังรับเงินไว้ ห้ามยกเลิกบิล ให้ประสานงานแก้ไขยอดก่อน</p>
        <label>ผลตรวจสอบการชำระเงิน<select value={disposition} disabled={busy} onChange={e => { setDisposition(e.target.value as Disposition | ""); setConfirmed(false); }}>
          <option value="">เลือกผลตรวจสอบ</option><option value="not_received">ไม่ได้รับเงิน</option><option value="refunded">คืนเงินครบแล้ว</option>
        </select></label>
        <label>เหตุผลและหลักฐานอ้างอิง<textarea value={reason} maxLength={500} disabled={busy} onChange={e => { setReason(e.target.value); setConfirmed(false); }} rows={3} placeholder="ระบุผลตรวจสอบและหลักฐานที่ใช้อ้างอิง (ไม่ใส่ข้อมูลส่วนตัว)" /></label>
        <label className="pending-reviews-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />ยืนยันว่าตรวจสอบเงินและหลักฐานจริงแล้ว และเข้าใจว่าเลขบิลนี้จะถูกปิดถาวร</label>
        <button type="submit" disabled={busy || !disposition || reason.trim().length < 5 || !confirmed}>อนุมัติยกเลิกบิลที่ยังไม่บันทึก</button>
      </form> : detail.status === "cancelled" ? <p>ผลตรวจสอบ: {detail.disposition === "refunded" ? "คืนเงินครบแล้ว" : "ไม่ได้รับเงิน"} · {detail.reason}</p> : <p>ไม่สามารถอนุมัติยกเลิกบิลค้างนี้ได้</p>}
    </section>}
  </section>;
}
