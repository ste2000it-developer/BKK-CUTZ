import { describe, expect, it } from "vitest";
import { holdPosTab, posTabKey, type TabState } from "./pos-tab";

const scope = { uid: "cashier", branchId: "branch" };
function fakeLocks() {
  const held = new Set<string>();
  const request = async (name: string, _options: LockOptions, callback: (lock: Lock | null) => Promise<void>) => {
    await Promise.resolve();
    if (held.has(name)) return callback(null);
    held.add(name);
    try { await callback({ name, mode: "exclusive" }); } finally { held.delete(name); }
  };
  return { held, manager: { request } as Pick<LockManager, "request"> };
}
describe("POS single-window guard", () => {
  it("blocks the same account in another tab until the first releases; different scope can work", async () => {
    const { manager, held } = fakeLocks();
    const first: TabState[] = [], second: TabState[] = [], other: TabState[] = [];
    const release = holdPosTab(manager, scope, state => first.push(state));
    const stopSecond = holdPosTab(manager, scope, state => second.push(state));
    const stopOther = holdPosTab(manager, { ...scope, branchId: "other" }, state => other.push(state));
    await Promise.resolve();
    expect(first).toEqual(["active"]); expect(second).toEqual(["blocked"]); expect(other).toEqual(["active"]);
    expect(held.has(posTabKey(scope))).toBe(true);
    release(); stopSecond(); await Promise.resolve(); await Promise.resolve();
    const stop = holdPosTab(manager, scope, state => second.push(state)); await Promise.resolve();
    expect(second).toEqual(["blocked", "active"]); stop(); stopOther();
  });
  it("does not enter or leak a lock if unmounted during acquisition", async () => {
    const { manager, held } = fakeLocks(); const states: TabState[] = [];
    const stop = holdPosTab(manager, scope, state => states.push(state)); stop();
    await Promise.resolve(); await Promise.resolve();
    expect(states).toEqual([]); expect(held.size).toBe(0);
  });
  it("fails closed without Web Locks or when the request rejects", async () => {
    const states: TabState[] = [];
    holdPosTab(undefined, scope, state => states.push(state))();
    const manager = { request: () => Promise.reject(new Error("denied")) } as Pick<LockManager, "request">;
    const stop = holdPosTab(manager, scope, state => states.push(state)); await Promise.resolve();
    expect(states).toEqual(["unavailable", "unavailable"]); stop();
  });
});
