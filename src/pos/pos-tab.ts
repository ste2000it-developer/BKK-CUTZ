import type { SaleScope } from "./features/payment/pending-sale";
export type TabState = "checking" | "active" | "blocked" | "unavailable";
export const posTabKey = (scope: SaleScope) => "bkk-cutz:pos-tab:v1:" + encodeURIComponent(scope.uid) + ":" + encodeURIComponent(scope.branchId);

/** An origin/storage-partition lock, not a distributed lock. Dispose on unmount.
 * Do not steal a lock or use a non-atomic localStorage lease as a fallback. */
export function holdPosTab(manager: Pick<LockManager, "request"> | undefined, scope: SaleScope, update: (state: TabState) => void) {
  let live = true;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const report = (state: TabState) => { if (live) update(state); };
  if (!manager || !scope.uid || !scope.branchId) report("unavailable");
  else {
    try {
      void manager.request(posTabKey(scope), { mode: "exclusive", ifAvailable: true }, async lock => {
        if (!live) return;
        if (!lock) { report("blocked"); return; }
        report("active");
        await held;
      }).catch(() => report("unavailable"));
    } catch { report("unavailable"); }
  }
  return () => { live = false; release(); };
}
