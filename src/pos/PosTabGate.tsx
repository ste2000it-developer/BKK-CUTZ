import { useEffect, useState } from "react";
import type { PosBranch } from "../shared/domain/pos-attendance";
import { LoadingScreen } from "../shared/components/LoadingScreen";
import { PosWorkspace } from "./PosWorkspace";
import { holdPosTab, type TabState } from "./pos-tab";

export function PosTabGate({ branch, uid }: { branch: PosBranch; uid: string }) {
  const [status, setStatus] = useState<TabState>("checking");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let manager: LockManager | undefined;
    try { manager = navigator.locks; } catch { /* Fail closed when the browser denies access. */ }
    // Do not mount the workspace (including financial actions/listeners) before acquiring the lock.
    const stop = holdPosTab(manager, { uid, branchId: branch.id }, setStatus);
    // A restored frozen document must acquire a new lock, never reuse its old UI state.
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener("pageshow", restore);
    return () => { stop(); window.removeEventListener("pageshow", restore); };
  }, [uid, branch.id, attempt]);
  if (status === "active") return <PosWorkspace branch={branch} />;
  if (status === "checking") return <section className="loading-page"><LoadingScreen message="กำลังตรวจสอบหน้าต่าง POS..." spinnerClassName="loading-spinner" /></section>;
  return <section className="login-page"><header className="login-topbar"><div><div className="system-brand">BKK-CUTZ</div><div className="system-subbrand">BARBER POS SYSTEM</div></div></header>
    <section className="login-stage"><div className="login-card">
      <h1>{status === "blocked" ? "POS เปิดอยู่ในอีกหน้าต่าง" : "ไม่สามารถเปิด POS อย่างปลอดภัยได้"}</h1>
      <p className="login-subtitle" role="status">{status === "blocked" ? "กรุณากลับไปใช้หน้าต่างเดิม หรือปิดหน้าต่างเดิมก่อนเปิดที่นี่ ระบบไม่อนุญาตให้เปิด POS ซ้ำในเบราว์เซอร์เดียวกัน" : "เบราว์เซอร์ไม่รองรับหรือไม่อนุญาตให้ล็อกหน้าต่าง กรุณาใช้เบราว์เซอร์รุ่นใหม่ผ่าน HTTPS หรือติดต่อแอดมิน"}</p>
      <button className="primary-button" type="button" onClick={() => { setStatus("checking"); setAttempt(n => n + 1); }}>ลองเปิด POS อีกครั้ง</button>
    </div></section></section>;
}
