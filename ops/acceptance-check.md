# Phase 9: integrated POS/Admin rehearsal

Run `npm ci`, `npm ci --prefix functions`, then `node scripts/acceptance-rehearsal.mjs` with Node 24 and Java 21. The fixed demo project uses fresh Auth, Firestore, Functions and Storage emulators; it refuses non-local endpoints and seeds only synthetic data. The CI job never deploys.

The workflow uses actual app repositories, Firebase JS SDK requests, production-draft Firestore rules and callable exports. It checks authentication, repeated PIN check-in, cash and transfer checkout, slip metadata, replay, void, expenses, tip withdrawal, stale close, closing, attempted reactivation, branch isolation, admin dashboard, historical payout with stale/replay protection, Excel readback and append-only financial correction.

Only Firebase client initialization and browser image compression are replaced. The historical payout fixture uses the latest completed payout cycle rather than attempting early payout. Closed days cannot be reopened by POS check-in; a stale presence cannot make the live dashboard look open. Historical attendance remains visible.

**Coverage limits:** Node SDK acceptance is not visual browser/device QA. The JPEG fixture tests upload and binding, not camera/compression or image validity. Storage rules here are synthetic demo rules only, not the production rules. No push devices, actual push delivery, physical hardware, real customer data, project credentials, or production deployment. Existing RFID/PIN security issues are deferred, not waived. Review draft rules against production before a controlled staging rollout.