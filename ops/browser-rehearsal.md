# Phase 11 — Browser and interrupted checkout (draft only)

Run the `browser-flow` CI job on Ubuntu 24.04 (supported by the pinned Playwright test version; dependencies are isolated in browser/node_modules): Chromium, actual POS/Admin React pages and Firebase Web SDK, local Auth/Firestore/Functions/Storage emulators with the Phase 9 synthetic seed. The separate Vite configuration aliases only Firebase initialization to fixed localhost emulators; the production client/build is unchanged. External requests and service workers are blocked. No actual camera/FCM/payment, accounts or production deploy. Fonts/CDN resources are intentionally unavailable, so this is functional browser/device viewport QA, not pixel-perfect or physical device testing.

## POS pending sale
- Record the exact frozen callable payload under a localStorage key scoped to Firebase UID and branch **before** invoking recordPosSale; if local storage is blocked or corrupt, do not submit a new sale.
- The same pending payload may be retried; no different bill can overwrite it. Reload after an ambiguous result (including after a successful receipt but before acknowledgement) shows an explicit recovery page. Retry sends the original payload to the authoritative callable, using its existing idempotency checks. The operator acknowledges a successful receipt to remove the journal.
- For scan checkout, the journal is written after slip upload and before the financial callable. The actual image is not in localStorage; it remains in Storage. No PIN/password is persisted by the journal. Pending journal entries may contain the bill, barber and service data, so restrict device access and avoid shared browser profiles.
- Deliberately not an offline POS: no automatic offline queue or confirmation without server success. It covers one device/browser profile and the same account with intact browser storage. Clearing site data, another browser/account/device, or simultaneous racing tabs are not guaranteed; operate a single POS tab per cashier and never create a second bill for the same payment while recovery is pending. Storage upload failure prior to sale dispatch, other mutation types, full offline restart/auth, physical device and production Storage rules remain distinct tests.
- If the server permanently rejects a pending bill, **do not delete local storage or recreate the sale**; tell Admin the bill ID, confirm ledger and payment state, and resolve it through an authorized support procedure. There is no arbitrary discard or auto-repair in this draft.

## Browser scenario
1. Login with fixture cashier and PIN, select a service.
2. Double submit, drop the callable request before commit, then retry same bill. Assert exact payload equality and count.
3. Let the real callable commit but drop its response; reload and replay exact bill, including a second reload before operator acknowledgement. Verify exact count and journal cleanup.
4. Upload a synthetic PNG through actual browser canvas JPEG compression and demo Storage, complete scan checkout, inspect POS history.
5. Admin desktop: dashboard, sales and bill detail; phone viewport: drawer navigation. Verify underlying demo ledger count and total. Browser preflight is required in the future main release gate along with the prior five jobs.
