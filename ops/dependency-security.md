# Phase 12 — Dependency security review (draft)
 
Review date: 28 December 2026. Baseline is Phase 11 `0eadcd9`. This is a lockfile review against npm's public advisory registry, not a penetration test or evidence of a production compromise.

| Scope | Baseline | Updated candidate |
|---|---:|---:|
| POS/Admin including development tools | 7 (2 critical, 3 high, 2 moderate) | 0 |
| POS/Admin production dependency graph only | 5 (1 critical, 3 high, 1 moderate) | 0 |
| Firebase Functions | 12 (2 critical, 1 high, 9 moderate) | 0 |
| Browser rehearsal tools | 0 (fresh lock generated) | 0 |

Counts are npm audit package entries, not distinct vulnerabilities; advisories and counts change over time. They are **lockfile counts**, not a complete analysis of code in deployed bundles. A separate fail-closed CI audit checks all three committed lockfiles including development dependencies; registry errors, malformed reports and any remaining findings block release. No forced audit fix, no broad Firebase or React upgrade.

## Changes
- Vite 7.3.6 -> 7.3.8 (development-server advisory GHSA-p4f5-76q4-ffq7; not a finding that the static Pages site was exploited). Compatible transitive updates include re2js, semver, websocket-driver 0.8.3 and websocket-extensions.
- Keep ExcelJS 4.4.0; npm's suggested downgrade to 1.7.0 is unsuitable. Scope overrides to ExcelJS's uuid 11.1.1 and unzipper 0.12.5. These cross the original transitive ranges and require real Excel creation/readback regression checks. Do not accept arbitrary imported spreadsheets.
- The precompiled ExcelJS browser distribution still embeds old uuid source; overrides update the installed Node dependency graph, not embedded code. Inspect the package map and dependency call sites: ExcelJS uses only uuid v4 (without a caller buffer); the known uuid advisory GHSA-w5hq-g745-h8pq concerns v3/v5/v6 with external buffers. The browser distribution does not contain unzipper (its Node streaming workbook-reader uses unzipper); BKK-CUTZ creates exports, not arbitrary workbook imports. This is a limited exposure assessment, not proof that all vendored code is patched. Reassess if adding spreadsheet import, if a new advisory applies to the bundled code, or before upgrading/replacing ExcelJS. Track the upstream browser bundle; do not treat lockfile audit as complete SCA.
- Functions retain the exact previously locked direct firebase-admin 14.5.0 and firebase-functions 7.4.0 versions instead of floating latest. Non-forced compatible npm audit resolution changes transitive dependencies, including google-gax 5.0.8 -> 5.0.4 and gcp-metadata 8.1.4 -> 8.1.2 within their parent ranges, removing vulnerable rimraf/glob dependency paths. Verify all server/emulator/acceptance/recovery tests. Other changes include body-parser, fast-xml-parser, qs, semver and websocket-driver. 
- Browser tools retain Playwright 1.56.1 and now use a committed lock and npm ci, not a fresh unpinned transitive install. 
- CI runs read-only `npm audit --package-lock-only --include=dev --json` for root, functions and browser; all findings or errors fail this required release job. Run locally with `npm run audit:dependencies`. The temporary npx Firebase emulator CLI and ephemeral Security Rules test SDK are not in these lockfiles and remain separate tooling to review; GitHub Actions, OS, browser binaries, external CDN and vendored bundles are not covered by npm audit.

No financial formulas, application UI, RFID/PIN, production rules, cloud settings or deployment changed. Existing security-rule findings remain blocking; no release until all checks and staging/owner approval.
