import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "firebase/auth";
import { NotificationCenter } from "./components/NotificationCenter";
import { DashboardPage } from "./features/dashboard/DashboardPage";
// Keep feature styles in their existing order. Load non-home JS only on navigation.
import "./components/admin-date-navigator.css";
import "./features/withdrawals/withdrawals.css";
import "./features/payouts/payroll.css";
import "./features/pending-sales/pending-sales.css";
import "./features/adjustments/adjustments.css";
import "./features/sales/sales-history.css";
import { LoadingScreen } from "../shared/components/LoadingScreen";
import { login, logout, watchAuth } from "../shared/firebase/auth";
import { getUserProfile } from "../shared/firebase/repositories/identity";
import "./admin-reset.css";

const BarbersPage = lazy(() => import("./features/barbers/BarbersPage").then(m => ({ default: m.BarbersPage })));
const WithdrawalsPage = lazy(() => import("./features/withdrawals/WithdrawalsPage").then(m => ({ default: m.WithdrawalsPage })));
const PayrollPage = lazy(() => import("./features/payouts/PayrollPage").then(m => ({ default: m.PayrollPage })));
const PendingSaleReviewsPage = lazy(() => import("./features/pending-sales/PendingSaleReviewsPage").then(m => ({ default: m.PendingSaleReviewsPage })));
const AdjustmentsPage = lazy(() => import("./features/adjustments/AdjustmentsPage").then(m => ({ default: m.AdjustmentsPage })));
const SalesHistoryPage = lazy(() => import("./features/sales/SalesHistoryPage").then(m => ({ default: m.SalesHistoryPage })));

class PageLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <section className="ui-page" role="alert"><p>เปิดหน้านี้ไม่สำเร็จ กรุณาลองใหม่</p><button className="ui-button-secondary" type="button" onClick={() => window.location.reload()}>โหลดหน้าใหม่</button></section>;
    return this.props.children;
  }
}

type AdminPage = "dashboard" | "barbers" | "withdrawals" | "payroll" | "sales" | "adjustments" | "pending-sales";
const pageFromHash = (): AdminPage => window.location.hash === "#admin-pending-sales" ? "pending-sales"
  : window.location.hash.split("?")[0] === "#admin-adjustments" ? "adjustments"
  : window.location.hash === "#admin-barbers" ? "barbers"
  : window.location.hash === "#admin-withdrawals" ? "withdrawals"
  : window.location.hash === "#admin-payroll" ? "payroll"
  : window.location.hash === "#admin-sales" ? "sales" : "dashboard";

/**
 * Minimal Admin workspace: preserve login and existing notification functions,
 * while keeping former Admin feature modules on disk for future redesign.
 * Desktop has a permanent sidebar; smaller screens use the drawer.
 * The main workspace now shows a restrained, live overview of today.
 */
export function AdminApp() {
  const [user, setUser] = useState<User | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [page, setPage] = useState<AdminPage>(pageFromHash);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [loginPending, setLoginPending] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);
  const hamburger = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const topbar = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const header = topbar.current;
    const root = shell.current;
    if (!header || !root) return;
    const measure = () => root.style.setProperty("--admin-mobile-header-height", `${header.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [user]);

  useLayoutEffect(() => {
    if (user) window.scrollTo({ top: 0, behavior: "auto" });
  }, [page, user]);

  useEffect(() => watchAuth(async (nextUser) => {
    if (!nextUser) {
      setUser(null);
      setInitializing(false);
      return;
    }

    try {
      const profile = await getUserProfile(nextUser.uid);
      if (profile.active !== true || profile.role !== "admin") {
        await logout();
        setUser(null);
        setLoginError("บัญชีนี้ไม่มีสิทธิ์ Admin");
      } else {
        setUser(nextUser);
        setLoginError("");
      }
    } catch (error) {
      console.error("Admin profile check failed:", error);
      setUser(null);
      setLoginError(error instanceof Error ? error.message : "ตรวจสอบบัญชีไม่สำเร็จ");
    } finally {
      setInitializing(false);
    }
  }), []);

  useEffect(() => {
    const dialog = menu.current;
    if (!dialog) return;
    if (menuOpen && !dialog.open) {
      dialog.showModal();
    } else if (!menuOpen && dialog.open) {
      dialog.close();
      hamburger.current?.focus({ preventScroll: true });
    }
  }, [menuOpen, user]);

  useEffect(() => {
    const handleHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeMobileDrawer = () => {
      if (desktop.matches) setMenuOpen(false);
    };
    desktop.addEventListener("change", closeMobileDrawer);
    closeMobileDrawer();
    return () => desktop.removeEventListener("change", closeMobileDrawer);
  }, []);

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginPending(true);
    setLoginError("");
    try {
      await login(email.trim(), password);
      setPassword("");
    } catch (error) {
      console.error("Admin login failed:", error);
      setLoginError("เข้าสู่ระบบไม่สำเร็จ ตรวจสอบอีเมลและรหัสผ่าน");
    } finally {
      setLoginPending(false);
    }
  }

  if (initializing) {
    return <section className="loading-page"><LoadingScreen message="กำลังตรวจสอบบัญชี..." spinnerClassName="spinner" /></section>;
  }

  if (!user) {
    return (
      <section className="login-page">
        <form className="login-card" onSubmit={(event) => void submitLogin(event)}>
          <h1>Admin</h1>
          <p className="subtitle">ระบบจัดการ BKK-CUTZ</p>
          <label htmlFor="reactAdminEmail">อีเมล</label>
          <input id="reactAdminEmail" type="email" autoComplete="username" value={email} required onChange={(event) => setEmail(event.target.value)} />
          <label htmlFor="reactAdminPassword">รหัสผ่าน</label>
          <div className="password-field">
            <input id="reactAdminPassword" type={passwordVisible ? "text" : "password"} autoComplete="current-password" value={password} required onChange={(event) => setPassword(event.target.value)} />
            <button className="password-toggle-button" type="button" aria-label={passwordVisible ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"} onClick={() => setPasswordVisible((visible) => !visible)}><i className={`fa-regular ${passwordVisible ? "fa-eye-slash" : "fa-eye"}`} aria-hidden="true" /></button>
          </div>
          {loginError && <div className="error-box" role="alert">{loginError}</div>}
          <button className="primary-button" type="submit" disabled={loginPending}>{loginPending ? "กำลังเข้าสู่ระบบ..." : "เข้าสู่ระบบ Admin"}</button>
        </form>
      </section>
    );
  }

  return (
    <div className="admin-reset-shell" ref={shell}>
      <aside className="admin-reset-desktop-sidebar" aria-label="แถบเมนู Admin">
        <div className="admin-reset-sidebar-content">
          <div className="admin-reset-sidebar-title">เมนูระบบ</div>
          <nav className="admin-reset-sidebar-nav" aria-label="เมนู Admin">
            <a className={"admin-reset-nav-item" + (page === "dashboard" ? " admin-reset-nav-item--active" : "")} href="#admin-dashboard" aria-current={page === "dashboard" ? "page" : undefined} onClick={() => setPage("dashboard")}>
              <i className="fa-solid fa-chart-pie" aria-hidden="true" />
              <span>ภาพรวมร้าน</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "barbers" ? " admin-reset-nav-item--active" : "")} href="#admin-barbers" aria-current={page === "barbers" ? "page" : undefined} onClick={() => setPage("barbers")}>
              <i className="fa-solid fa-scissors" aria-hidden="true" />
              <span>จัดการช่าง</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "sales" ? " admin-reset-nav-item--active" : "")} href="#admin-sales" aria-current={page === "sales" ? "page" : undefined} onClick={() => setPage("sales")}>
              <i className="fa-solid fa-receipt" aria-hidden="true" />
              <span>ประวัติการขาย</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "withdrawals" ? " admin-reset-nav-item--active" : "")} href="#admin-withdrawals" aria-current={page === "withdrawals" ? "page" : undefined} onClick={() => setPage("withdrawals")}>
              <i className="fa-solid fa-money-bill-transfer" aria-hidden="true" />
              <span>รายการเบิกเงิน</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "payroll" ? " admin-reset-nav-item--active" : "")} href="#admin-payroll" aria-current={page === "payroll" ? "page" : undefined} onClick={() => setPage("payroll")}>
              <i className="fa-solid fa-wallet" aria-hidden="true" />
              <span>จ่ายเงินช่าง</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "adjustments" ? " admin-reset-nav-item--active" : "")} href="#admin-adjustments" aria-current={page === "adjustments" ? "page" : undefined} onClick={() => setPage("adjustments")}>
              <i className="fa-solid fa-clock-rotate-left" aria-hidden="true" />
              <span>ปรับยอดย้อนหลัง</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "pending-sales" ? " admin-reset-nav-item--active" : "")} href="#admin-pending-sales" aria-current={page === "pending-sales" ? "page" : undefined} onClick={() => setPage("pending-sales")}>
              <i className="fa-solid fa-clipboard-check" aria-hidden="true" />
              <span>ตรวจสอบบิลค้าง</span>
            </a>
          </nav>
          <button className="admin-reset-sidebar-logout" type="button" onClick={() => void logout()}>
            <i className="fa-solid fa-right-from-bracket" aria-hidden="true" /> ออกจากระบบ
          </button>
        </div>
      </aside>

      <header ref={topbar} className="admin-reset-topbar">
        <button
          ref={hamburger}
          type="button"
          className="admin-reset-hamburger"
          aria-label="เปิดเมนู"
          aria-haspopup="dialog"
          aria-controls="admin-reset-navigation"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
        >
          <span className="admin-reset-hamburger-lines" aria-hidden="true"><span /><span /><span /></span>
        </button>
        <div className="admin-reset-headline">
          
          <h1>BKK-CUTZ</h1>
          <div className="admin-reset-email">{user.email || "Admin"}</div>
        </div>
        <div className="admin-reset-header-actions">
          <NotificationCenter key={user.uid} userId={user.uid} />
          <button
            className="admin-reset-header-logout"
            type="button"
            onClick={() => void logout()}
            aria-label="ออกจากระบบ"
          >
            <i className="fa-solid fa-right-from-bracket" aria-hidden="true" />
            <span>ออกจากระบบ</span>
          </button>
        </div>
      </header>

      <main id={
        page === "dashboard" ? "admin-dashboard"
          : page === "barbers" ? "admin-barbers"
          : page === "withdrawals" ? "admin-withdrawals"
          : page === "payroll" ? "admin-payroll" : page === "adjustments" ? "admin-adjustments" : page === "pending-sales" ? "admin-pending-sales" : "admin-sales"
      } className="admin-reset-canvas" aria-label={
        page === "dashboard" ? "ภาพรวมร้าน"
          : page === "barbers" ? "จัดการช่าง"
          : page === "withdrawals" ? "รายการเบิกเงิน"
          : page === "payroll" ? "จ่ายเงินช่าง" : page === "adjustments" ? "ปรับยอดย้อนหลัง" : page === "pending-sales" ? "ตรวจสอบบิลค้าง" : "ประวัติการขาย"
      }>
        <PageLoadBoundary key={page}>
          <Suspense fallback={<section className="ui-page" role="status"><LoadingScreen message="กำลังเปิดหน้า..." spinnerClassName="spinner" /></section>}>
        {page === "dashboard" ? <DashboardPage />
          : page === "barbers" ? <BarbersPage />
          : page === "withdrawals" ? <WithdrawalsPage />
          : page === "payroll" ? <PayrollPage admin={{ uid: user.uid, email: user.email }} />
          : page === "adjustments" ? <AdjustmentsPage /> : page === "pending-sales" ? <PendingSaleReviewsPage /> : <SalesHistoryPage />}
          </Suspense>
        </PageLoadBoundary>
      </main>

      <dialog
        ref={menu}
        id="admin-reset-navigation"
        className="admin-reset-menu-dialog"
        aria-label="เมนู Admin"
        onCancel={(event) => { event.preventDefault(); setMenuOpen(false); }}
        onClick={(event) => {
          if (event.target === event.currentTarget) setMenuOpen(false);
        }}
      >
        <div className="admin-reset-menu-content">
          <div className="admin-reset-menu-header">
            <h2>เมนูระบบ</h2>
            <button className="admin-reset-menu-close" type="button" aria-label="ปิดเมนู" onClick={() => setMenuOpen(false)}>×</button>
          </div>
          <nav className="admin-reset-sidebar-nav" aria-label="เมนู Admin">
            <a className={"admin-reset-nav-item" + (page === "dashboard" ? " admin-reset-nav-item--active" : "")} href="#admin-dashboard" aria-current={page === "dashboard" ? "page" : undefined} onClick={() => { setPage("dashboard"); setMenuOpen(false); }}>
              <i className="fa-solid fa-chart-pie" aria-hidden="true" />
              <span>ภาพรวมร้าน</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "barbers" ? " admin-reset-nav-item--active" : "")} href="#admin-barbers" aria-current={page === "barbers" ? "page" : undefined} onClick={() => { setPage("barbers"); setMenuOpen(false); }}>
              <i className="fa-solid fa-scissors" aria-hidden="true" />
              <span>จัดการช่าง</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "sales" ? " admin-reset-nav-item--active" : "")} href="#admin-sales" aria-current={page === "sales" ? "page" : undefined} onClick={() => { setPage("sales"); setMenuOpen(false); }}>
              <i className="fa-solid fa-receipt" aria-hidden="true" />
              <span>ประวัติการขาย</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "withdrawals" ? " admin-reset-nav-item--active" : "")} href="#admin-withdrawals" aria-current={page === "withdrawals" ? "page" : undefined} onClick={() => { setPage("withdrawals"); setMenuOpen(false); }}>
              <i className="fa-solid fa-money-bill-transfer" aria-hidden="true" />
              <span>รายการเบิกเงิน</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "payroll" ? " admin-reset-nav-item--active" : "")} href="#admin-payroll" aria-current={page === "payroll" ? "page" : undefined} onClick={() => { setPage("payroll"); setMenuOpen(false); }}>
              <i className="fa-solid fa-wallet" aria-hidden="true" />
              <span>จ่ายเงินช่าง</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "adjustments" ? " admin-reset-nav-item--active" : "")} href="#admin-adjustments" aria-current={page === "adjustments" ? "page" : undefined} onClick={() => { setPage("adjustments"); setMenuOpen(false); }}>
              <i className="fa-solid fa-clock-rotate-left" aria-hidden="true" />
              <span>ปรับยอดย้อนหลัง</span>
            </a>
            <a className={"admin-reset-nav-item" + (page === "pending-sales" ? " admin-reset-nav-item--active" : "")} href="#admin-pending-sales" aria-current={page === "pending-sales" ? "page" : undefined} onClick={() => { setPage("pending-sales"); setMenuOpen(false); }}>
              <i className="fa-solid fa-clipboard-check" aria-hidden="true" />
              <span>ตรวจสอบบิลค้าง</span>
            </a>
          </nav>
          <button className="admin-reset-logout" type="button" onClick={() => void logout()}>
            <i className="fa-solid fa-right-from-bracket" aria-hidden="true" /> ออกจากระบบ
          </button>
        </div>
      </dialog>
    </div>
  );
}
