import { useEffect, useRef, useState } from "react";
import { logout } from "../shared/firebase/auth";
import { auth } from "../shared/firebase/client";
import { requestPendingSaleReview } from "../shared/firebase/repositories/pending-sale-review";
import { savePosTransaction } from "../shared/firebase/repositories/pos-transactions";
import { acknowledgePendingSale, pendingSaleKey, readPendingSale, stagePendingSale, verifyPendingSale } from "./features/payment/pending-sale";
import type { Barber, PosBranch } from "../shared/domain/pos-attendance";
import type { Checkout, PosTransaction } from "../shared/domain/pos-payment";
import { formatDateTime } from "../shared/domain/pos-history";
import { listServicesByGroup, type ServiceRecord } from "../shared/firebase/repositories/services";
import { useAttendance } from "./features/attendance/useAttendance";
import { AttendanceModal } from "./features/attendance/AttendanceModal";
import { BarberSelectionPage } from "./features/barbers/BarberSelectionPage";
import { ServiceSelectionPage } from "./features/services/ServiceSelectionPage";
import { PaymentPage } from "./features/payment/PaymentPage";
import { HistoryModal } from "./features/history/HistoryModal";
import { TransactionSummary } from "./features/history/TransactionSummary";
import { LoadingScreen } from "../shared/components/LoadingScreen";
import { ShopExpenseModal } from "./features/expenses/ShopExpenseModal";

export function PosWorkspace({ branch }: { branch: PosBranch }) {
  const attendance = useAttendance(branch);
  const saleScope = useRef({ uid: auth.currentUser?.uid || "", branchId: branch.id }).current;
  const [journal, setJournal] = useState<{ sale: PosTransaction | null; error: string }>(() => {
    try { return { sale: readPendingSale(window.localStorage, saleScope), error: "" }; }
    catch { return { sale: null, error: "ไม่สามารถตรวจสอบรายการค้างบนเครื่องได้ กรุณาติดต่อแอดมินก่อนทำรายการใหม่" }; }
  });
  const recovering = useRef(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [reviewMessage, setReviewMessage] = useState("");
  const [reviewed, setReviewed] = useState<{ sale: PosTransaction; status: "cancelled" | "voided" | "paid_pending" | "reconciled" } | null>(null);
  const pendingSale = journal.sale;
  const journalBlocked = Boolean(pendingSale || journal.error);
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key !== null && event.key !== pendingSaleKey(saleScope)) return;
      try { setJournal({ sale: readPendingSale(window.localStorage, saleScope), error: "" }); }
      catch { setJournal({ sale: null, error: "ไม่สามารถตรวจสอบรายการค้างบนเครื่องได้ กรุณาติดต่อแอดมิน" }); }
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [saleScope]);
  const headerRef = useRef<HTMLElement>(null);
  const appRef = useRef<HTMLElement>(null);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [error, setError] = useState("");
  const [barber, setBarber] = useState<Barber | null>(null);
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [transaction, setTransaction] = useState<PosTransaction | null>(null);
  const [shift, setShift] = useState(false);
  const [history, setHistory] = useState(false);
  const [expense, setExpense] = useState(false);
  const [paymentScan, setPaymentScan] = useState(false);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    let live = true;
    setCatalogReady(false);
    setCatalogError("");
    void listServicesByGroup(branch.serviceGroup).then((rows) => { if (live) { setServices(rows.filter((row) => row.active === true)); setCatalogReady(true); } })
      .catch((issue: unknown) => { if (live) setCatalogError(issue instanceof Error ? issue.message : "โหลดบริการไม่สำเร็จ"); });
    return () => { live = false; };
  }, [branch.serviceGroup, catalogAttempt]);
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date().toISOString()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    const header = headerRef.current;
    const app = appRef.current;
    if (!header || !app) return;
    const updateHeaderSpace = () => {
      const mobile = window.matchMedia("(max-width: 600px)").matches;
      app.style.setProperty("--pos-phone-header-height", mobile ? `${header.getBoundingClientRect().height}px` : "0px");
    };
    updateHeaderSpace();
    const observer = new ResizeObserver(updateHeaderSpace);
    observer.observe(header);
    window.addEventListener("resize", updateHeaderSpace);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateHeaderSpace);
      app.style.removeProperty("--pos-phone-header-height");
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("modal-open", shift || history || expense || logoutConfirm || Boolean(checkout && !paymentScan));
    return () => document.body.classList.remove("modal-open");
  }, [shift, history, expense, checkout, paymentScan, logoutConfirm]);
  useEffect(() => {
    if (!logoutConfirm) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLogoutConfirm(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [logoutConfirm]);
  function selectBarber(next: Barber) {
    try {
      const outstanding = readPendingSale(window.localStorage, saleScope);
      if (outstanding) { setJournal({ sale: outstanding, error: "" }); return; }
      setBarber(next);
    } catch { setJournal({ sale: null, error: "ตรวจสอบรายการค้างไม่ได้ กรุณาติดต่อแอดมิน" }); }
  }
  function stageSale(saved: PosTransaction) {
    if (auth.currentUser?.uid !== saleScope.uid) throw new Error("บัญชีสาขาเปลี่ยน กรุณาเข้าสู่ระบบเดิม");
    stagePendingSale(window.localStorage, saleScope, saved);
    setJournal({ sale: saved, error: "" });
  }
  async function recoverSale() {
    if (!pendingSale || recovering.current || auth.currentUser?.uid !== saleScope.uid) return;
    recovering.current = true; setBusy(true); setRecoveryError("");
    try {
      verifyPendingSale(window.localStorage, saleScope, pendingSale);
      await savePosTransaction(pendingSale);
      if (auth.currentUser?.uid === saleScope.uid) setTransaction(pendingSale);
    } catch (issue) { setRecoveryError(issue instanceof Error ? issue.message : "ยังยืนยันบิลไม่ได้ กรุณาลองใหม่หรือติดต่อแอดมิน"); }
    finally { recovering.current = false; setBusy(false); }
  }
  async function checkReview() {
    if (!pendingSale || recovering.current || auth.currentUser?.uid !== saleScope.uid) return;
    recovering.current = true; setBusy(true); setRecoveryError(""); setReviewMessage(""); setReviewed(null);
    try {
      verifyPendingSale(window.localStorage, saleScope, pendingSale);
      const status = await requestPendingSaleReview(pendingSale);
      if (auth.currentUser?.uid !== saleScope.uid) return;
      verifyPendingSale(window.localStorage, saleScope, pendingSale);
      if (status === "recorded") setTransaction(pendingSale);
      else if (status === "pending") setReviewMessage("ส่งให้แอดมินแล้ว กรุณารอตรวจสอบและกดตรวจสถานะอีกครั้ง");
      else setReviewed({ sale: pendingSale, status });
    } catch (issue) { setRecoveryError(issue instanceof Error ? issue.message : "ยังตรวจสอบไม่ได้ กรุณาลองใหม่"); }
    finally { recovering.current = false; setBusy(false); }
  }
  function finishReviewedSale() {
    if (!pendingSale || reviewed?.sale.id !== pendingSale.id || busy || auth.currentUser?.uid !== saleScope.uid) return;
    try {
      acknowledgePendingSale(window.localStorage, saleScope, reviewed.sale);
      setJournal({ sale: null, error: "" }); setReviewed(null); setReviewMessage(""); setRecoveryError(""); reset();
    } catch { setRecoveryError("ไม่สามารถปิดรายการค้างได้ กรุณาติดต่อแอดมิน"); }
  }
  function finishSale() {
    if (!transaction || auth.currentUser?.uid !== saleScope.uid) return;
    try {
      acknowledgePendingSale(window.localStorage, saleScope, transaction);
      setJournal({ sale: null, error: "" }); setRecoveryError(""); reset();
    } catch { setRecoveryError("ไม่สามารถปิดรายการค้างได้ กรุณาติดต่อแอดมิน"); }
  }
  function reset() { setBarber(null); setCheckout(null); setPaymentScan(false); setTransaction(null); window.scrollTo({ top: 0, behavior: "smooth" }); }
  async function confirmLogout() {
    setLogoutConfirm(false);
    try { await logout(); } catch { setError("ออกจากระบบไม่สำเร็จ"); }
  }
  // The barber step only needs attendance; the service/price step still
  // waits for the full catalog. No pricing or checkout uses a partial load.
  const ready = attendance.ready;
  return <main id="mainApp" ref={appRef} className="app"><header ref={headerRef} className="app-header">
    <div><div className="system-brand">BKK-CUTZ</div><div className="system-subbrand">BARBER POS SYSTEM</div></div>
    <div className="branch-block"><svg className="branch-pin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s6-5.2 6-11a6 6 0 1 0-12 0c0 5.8 6 11 6 11Z" /><circle cx="12" cy="10" r="2" /></svg><div><div className="branch-caption">สาขาปัจจุบัน</div><strong>{branch.name || branch.id}</strong></div></div>
    <div className="header-actions"><div className="pos-datetime" aria-label="วันที่และเวลาปัจจุบัน">{formatDateTime(now)}</div><button className="expense-header-button" aria-label="เบิกเงินร้านไปซื้อของ" title="เบิกเงินร้านไปซื้อของ" disabled={busy || journalBlocked} onClick={() => setExpense(true)}><span className="material-symbols-outlined">shopping_bag</span></button><button className="history-header-button" aria-label="ประวัติรายการ" title="ประวัติรายการ" disabled={busy || journalBlocked} onClick={() => setHistory(true)}><span className="material-symbols-outlined">receipt_long</span></button><button className="shift-header-button" aria-label="จัดการช่างวันนี้" title="จัดการช่างวันนี้" disabled={busy || journalBlocked || !attendance.ready} onClick={() => setShift(true)}><span className="material-symbols-outlined">person_check</span></button><button className="shift-header-button" aria-label="ออกจากระบบ" title="ออกจากระบบ" disabled={busy || Boolean(pendingSale)} onClick={() => setLogoutConfirm(true)}><span className="material-symbols-outlined">logout</span></button></div>
  </header>
    {logoutConfirm && <div className="modal"><button className="modal-backdrop" type="button" aria-label="ยกเลิกออกจากระบบ" onClick={() => setLogoutConfirm(false)} /><section className="logout-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="logoutConfirmTitle" aria-describedby="logoutConfirmDescription"><button className="modal-close" type="button" aria-label="ปิด" onClick={() => setLogoutConfirm(false)}>×</button><h2 id="logoutConfirmTitle">ออกจากระบบ?</h2><p id="logoutConfirmDescription">ต้องการออกจากระบบสาขานี้หรือไม่</p><div className="logout-confirm-actions"><button className="secondary-button" type="button" autoFocus onClick={() => setLogoutConfirm(false)}>ยกเลิก</button><button className="primary-button" type="button" onClick={() => void confirmLogout()}>ออกจากระบบ</button></div></section></div>}
    {(error || attendance.error) && <div className="error-box" role="alert">{error || attendance.error}</div>}
    {!ready && !journalBlocked && !error && !attendance.error && <section className="pos-workspace-loading" aria-live="polite"><LoadingScreen message="กำลังโหลดข้อมูลสาขา..." spinnerClassName="loading-spinner" /></section>}
    {journal.error && <div className="error-box" role="alert">{journal.error}</div>}
    {pendingSale && !checkout && !transaction && <section className="page"><div className="payment-page-card">
      <h1>มีรายการรอตรวจสอบ</h1>
      <p>เลขบิล {pendingSale.id}</p>
      <p>{pendingSale.grandTotal.toLocaleString("th-TH")} บาท · {pendingSale.barberName}</p>
      <p>ห้ามสร้างบิลใหม่สำหรับรายการนี้ ระบบจะตรวจสอบหรือส่งบิลเดิมเท่านั้น</p>
      {recoveryError && <div className="error-box" role="alert">{recoveryError}</div>}
      {reviewMessage && <p role="status">{reviewMessage}</p>}
      {reviewed?.sale.id === pendingSale.id ? <>
        <p role="status">{reviewed.status === "reconciled" ? "แอดมินบันทึกรายรับตกหล่นแยกแล้ว ห้ามรับเงินซ้ำ" : reviewed.status === "paid_pending" ? "แอดมินรับช่วงบิลที่รับเงินจริงแล้ว — ยังไม่บันทึกยอดขาย ห้ามรับเงินซ้ำ" : reviewed.status === "cancelled" ? "แอดมินอนุมัติยกเลิกบิลค้างแล้ว (ไม่มีการบันทึกยอดขาย)" : "บิลที่บันทึกไว้ถูกยกเลิกแล้ว"}</p>
        <button className="primary-button" disabled={busy || Boolean(journal.error)} onClick={finishReviewedSale}>{reviewed.status === "paid_pending" ? "รับทราบ / ส่งต่อแอดมิน" : "รับทราบ / ปิดรายการค้าง"}</button>
      </> : <>
        <button className="primary-button" disabled={busy || Boolean(journal.error)} onClick={() => void recoverSale()}>{busy ? "กำลังตรวจสอบ..." : "ตรวจสอบ / บันทึกบิลเดิม"}</button>
        <button className="secondary-button" disabled={busy || Boolean(journal.error)} onClick={() => void checkReview()}>ส่งให้แอดมิน / ตรวจสถานะ</button>
      </>}
    </div></section>}
    {ready && !journal.error && (!pendingSale || checkout || transaction) && <>
      <section id="barberPage" className={`page${barber || transaction ? " hidden" : ""}`}>
<div id="barberReactRoot"><BarberSelectionPage barbers={attendance.barbers} onSelect={selectBarber} onOpenShift={() => setShift(true)} /></div></section>
      {barber && !transaction && <section id="servicePage" className={`page${paymentScan ? " hidden" : ""}`}><div id="serviceReactRoot">
        {catalogReady ? <ServiceSelectionPage key={barber.id} services={services} barber={barber} onBack={reset} onCheckout={(services) => { setPaymentScan(false); setCheckout({ barber, services }); }} />
          : <div className="payment-page-card">
              <button className="secondary-button" type="button" onClick={reset}>กลับไปเลือกช่าง</button>
              {catalogError ? <><div className="error-box" role="alert">{catalogError}</div><button className="primary-button" type="button" onClick={() => setCatalogAttempt(n => n + 1)}>ลองโหลดบริการใหม่</button></>
                : <LoadingScreen message="กำลังโหลดบริการ..." spinnerClassName="loading-spinner" />}
            </div>}
      </div></section>}
      {checkout && <PaymentPage branch={branch} checkout={checkout} onCancel={() => setCheckout(null)} onBusy={setBusy} onBeforeSave={stageSale} canReview={Boolean(pendingSale)} onReview={reset} onScanChange={setPaymentScan} onSuccess={(saved) => { setTransaction(saved); setCheckout(null); setBusy(false); window.scrollTo({ top: 0, behavior: "smooth" }); }} />}
    </>}
    {transaction && <section id="successPage" className="page"><TransactionSummary transaction={transaction} onDone={finishSale} />{recoveryError && <div className="error-box" role="alert">{recoveryError}</div>}</section>}
    {shift && <AttendanceModal attendance={attendance} onClose={() => setShift(false)} />}
    {history && <HistoryModal branchId={branch.id} barbers={attendance.barbers} onClose={() => setHistory(false)} />}
    {expense && <ShopExpenseModal branch={branch} barbers={attendance.barbers} onClose={() => setExpense(false)} />}
  </main>;
}
