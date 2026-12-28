# BKK-CUTZ — เตรียมเปิดใช้งานจริงและย้อนกลับ (Phase 10)

**สถานะ: NO-GO / Draft.** ยังไม่ได้เปิด staging cloud, deploy, merge, เปลี่ยน Rules/ข้อมูลจริง หรือการตั้งค่า GitHub Pages. ห้ามนำไฟล์ demo ไปใช้กับ production.

## 1. สิ่งที่ระบบตรวจได้อัตโนมัติ

- ทุก commit ทดสอบ TypeScript, app, server, Firestore, recovery, workflow POS/Admin, release preflight และตรวจช่องโหว่จาก lockfile ทั้ง 3 ชุด โดยไม่ deploy. เพิ่มการทดสอบบน `main` สำหรับ commit ที่จะเผยแพร่จริงด้วย
- Workflow เผยแพร่ที่เสนอใน draft เปลี่ยนจาก auto deploy หลัง push เป็น manual dispatch เท่านั้น. ต้องเลือก main, กรอก SHA เต็มที่ตรงกับ workflow/checkout/main ล่าสุด, project ID และ bucket ที่ตรงกับตัวแปรของ build, ระบุอ้างอิงเอกสาร cutover และยืนยัน Backend พร้อมแล้ว
- ตรวจ GitHub Pages API ว่าใช้ GitHub Actions ไม่ใช่ branch publishing; ตรวจ CI push run ล่าสุดของ SHA เดียวกัน (รวม dependency-audit) และทุก job ที่จำเป็นผ่านจริง ไม่ใช้ผล green ของ commit เก่า ไม่ยอมรับ skip/failure/pending และตรวจซ้ำก่อน publish. ไม่มีข้อยกเว้นสำหรับ security failures
- สร้าง `dist/release-info.json` ระบุ source SHA, project ID และ SHA-256/ขนาดของทุกไฟล์ build (ยกเว้นตัว manifest) ตรวจ POS/Admin HTML ชี้ compiled asset ที่มีอยู่และไฟล์ PWA; ปฏิเสธ raw source, symlink หรือไฟล์ credential-shaped ที่ตรวจพบ. Manifest ช่วยตรวจ version และความครบถ้วน ไม่ใช่ cryptographic signature หรือหลักฐานว่า backend พร้อม. Workflow เสนอเก็บ Pages artifact ของ release ที่อนุมัติ 30 วัน ภายใต้ retention policy ของ repo; ต้องดาวน์โหลดเก็บในคลังที่ได้รับอนุญาตสำหรับ rollback ระยะยาว ไม่ใช่ backup ข้อมูลร้าน
- ไม่ส่ง fixture และ integration/unit tests ของ Functions ไปใน Firebase upload จาก `firebase.json`; ไม่แก้ handler หรือสูตรการเงิน. CI ใช้ config สังเคราะห์และไม่มีสิทธิ์ deploy

## 2. Checklist ก่อน merge (ทุกข้อยังรอหลักฐานจริง)

| ตรวจอะไร | เกณฑ์ GO | สถานะ |
|---|---|---|
| CI | ทุก job ผ่าน; ไม่ skip RFID/PIN tests | **BLOCKED**: 2 findings เดิม |
| GitHub Pages | Source = GitHub Actions; ยืนยันไม่มี Jekyll/branch publisher อื่น; environment จำกัด main และ reviewer ถ้า plan รองรับ | ยังไม่ตรวจ Settings |
| Backend | ยืนยัน Firebase project, database, region, Storage bucket และ Web app config ตรงกัน; rules/functions/คอมโพสิต indexes ตรง candidate | ยังไม่ตรวจ cloud |
| Staging | isolated project, synthetic/sanitized fixtures, ไม่มี production device/credential/FCM token | ยังไม่สร้าง |
| Storage | เก็บ snapshot rules จริงและตรวจ read/write/auth/metadata ที่ staging; ไม่ใช้ demo rules | ยังไม่ทราบ production rules |
| ข้อมูลจริง | ตรวจ schema แบบเก่า, วันทำการ Bangkok, รอบจ่าย 1/16, ยอดยกมา, ประวัติจ่ายเดิมผิดปกติ, เงินสด/สลิป, attendance | synthetic เท่านั้น |
| สำรองข้อมูล | มี backup กู้คืนได้ของ Firestore/Auth/Storage; ทดสอบ restore แยกและกระทบยอด; owner อนุมัติ billing | emulator ผ่าน; cloud ยังไม่ตรวจ |
| เครื่องหน้างาน | POS Android/iPad, Admin PC/mobile, กล้อง, สลิป, notification และ reload/cache ทดสอบ staging; deployment version ตรงกัน | ยังไม่ทดสอบอุปกรณ์ |
| Maintenance | มีวิธีหยุด write ของ POS/Admin/reader/backend ที่ทดสอบแล้ว และป้องกันการเขียนจากแท็บหรือ client เก่า | ยังไม่มีแผน freeze ที่ยืนยัน |
| Rollback | รู้ previous deployed SHA, artifact (ไม่ใช่แค่ source), rules revisions, functions versions, indexes และวิธี restore ใน staging | ยังไม่ยืนยัน |

RFID ถูกพักตามที่เจ้าของขอ: อย่าแก้ firmware/device ใน Phase นี้. การอ่าน PIN ใน client และ anonymous RFID write ยังเป็นความเสี่ยง ไม่ถือว่าผ่าน release. ถ้ายังไม่พร้อมแก้ ให้ระบบเดิมทำงานต่อและเก็บ PR เป็น draft.

**ก่อน merge:** Workflow ใน draft ยังไม่ได้เปิดใช้งานที่ main. ระบบเผยแพร่เดิมบน main และ Pages settings สามารถทำงานได้เอง; ห้ามสมมติว่า draft gate หยุด publisher เดิม. ตรวจแหล่งเผยแพร่และปรับ Settings เฉพาะหลังเจ้าของอนุมัติ เพราะการตั้งค่า branch source อาจเผยแพร่ทันทีจาก push/merge.

### ข้อมูลอ้างอิง baseline จาก GitHub (ตรวจ 28 ธ.ค. 2026)

- main SHA: `e3b2dd1594ee17b0c85269a470c4f6ee65e8cf57`; [งาน build/deploy เดิม](https://github.com/ste2000it-developer/BKK-CUTZ/actions/runs/45552522294) รายงาน build และ deploy สำเร็จ แต่ยังไม่ได้ตรวจเวอร์ชันที่เสิร์ฟจริงหรือเทียบ Firebase รุ่นที่ใช้งาน
- รายการ artifacts ของ run ดังกล่าวไม่ส่งคืน artifact ให้ตรวจ จึงยังไม่พิสูจน์ว่าสามารถดาวน์โหลดแพ็กเกจเดิมได้. การเพิ่ม retention 30 วันใน draft ไม่กู้ artifact ในอดีต. เก็บคู่ app/Backend เดิมที่ใช้งานจริงแยกก่อน cutover

## 3. ลำดับการเตรียม staging (รออนุมัติ project และค่าใช้จ่าย)

1. ยืนยัน project ที่แยกจาก production จริง พร้อม database location, Auth providers, bucket, IAM และ Web app config. ไม่ใช้ alias production และไม่แชร์ credentials. ตั้ง staging website แยกและตรวจ project ID ที่แสดงจาก bundle
2. เก็บ snapshot ของ rules/indexes/functions และ data shape ที่ได้รับอนุญาต ไม่ดึงข้อมูลจริงมาใส่ fixture; ตรวจรายการ legacy ด้วยข้อมูลสังเคราะห์ที่มีรูปร่างเดียวกัน
3. เตรียม composite indexes สำหรับ server payout queries และรอ ready. ตรวจ indexes เดิมที่จำเป็น ก่อนอนุญาตการเปลี่ยนแปลง; ห้ามลบ index เดิมโดยไม่ตรวจ
4. ติดตั้ง callable candidate 6 ตัว (`pushAdminAttendance`, `recordPosSale`, `closeStore`, `mutateCash`, `recordPayout`, `adjustFinance`) และตรวจ region `asia-southeast1`; ติดตั้ง rules Firestore ที่ตรวจแล้วและ Storage rules จริงที่ review แล้วเฉพาะ staging. อย่า deploy demo rules
5. ทดสอบทั้งแอปกับ Backend candidate: ทำ acceptance Phase 9 ซ้ำบน staging, ตรวจ slip จากกล้องจริง, ใบจ่าย/Excel, notification และ role/cross-branch. ทดลอง client รุ่นเก่าหลัง rules ใหม่เพื่อยืนยันว่า financial direct-write ถูกปฏิเสธ ไม่ต้องลด rules เพื่อแก้ client เก่า
6. ซ้อม maintenance/freeze, backup/restore และ rollback ด้วยเวอร์ชันเดิมและ candidate ใน staging ก่อนขออนุมัติ production. จดเวลา RTO/RPO ที่วัดได้; ห้ามรับประกันจาก emulator

## 4. Production cutover (แผนเท่านั้น; ยังห้ามรัน)

ทำหลังข้อ 2–3 ผ่านทั้งหมด และเจ้าของอนุมัติช่วงพักงานของทุกสาขา. ให้ผู้มีสิทธิ์จำกัดตามงานทำทีละขั้น; Firebase CLI สามารถเขียนทับ rules ที่แก้ใน console ได้ จึงต้องเก็บและเปรียบเทียบ revisions ก่อนเสมอ

1. สร้าง cutover record ระบุ candidate SHA, previous deployed SHA + artifact hash, verified Firebase project/database/bucket, rules/indexes/functions revisions, ผู้รับผิดชอบ, ช่วงเวลา, backup IDs, ผล staging และหลักฐาน review. อย่าเก็บ slip, password, API credentials หรือข้อมูลลูกค้าใน GitHub
2. ตรวจ source GitHub Pages และ environment ตามข้อ 2 ก่อน merge ที่ได้รับอนุมัติ. หลัง merge รอ exact-commit main CI ครบ 7 jobs (รวม browser-flow และ dependency-audit); ถ้าผิดแม้เพียง 1 ให้หยุด
3. หยุดการเขียนจริง (รวมแท็บเก่า, POS/Admin, reader และ server-side mutation). ตรวจว่า freeze ทำงานจริงก่อนเริ่ม บันทึกยอด/จำนวนรายการ ณ จุดตัดและ backup ที่กู้คืนได้. ถ้า freeze ไม่ครอบคลุม ห้ามเริ่ม
4. ตรวจ indexes พร้อม; อัปเดต server callable และ reviewed Security Rules/Storage policy ที่เข้ากับ commit เดียวกันตามแผนที่ซ้อมแล้ว. ต้องตรวจการแพร่ผลของ Rules และ backend availability. **อย่าเปิดรับรายการระหว่างขั้นนี้** เพราะ client รุ่นเดิมและ Rules ใหม่ไม่เข้ากัน
5. เมื่อ backend ผ่านการตรวจที่อนุญาตและเจ้าของยืนยัน record ให้ manual workflow `Publish approved BKK-CUTZ release` โดยกรอก SHA, confirmed project/bucket, record reference และข้อความยืนยันที่ workflow ระบุ. Gate ตรวจ metadata และ CI เท่านั้น; ไม่สามารถรู้เองว่า backup, rules หรือการตรวจ Backend นั้นทำจริงหรือไม่. Reviewer ต้องเทียบหลักฐานด้วย
6. ตรวจ URL POS/Admin และ `/BKK-CUTZ/release-info.json` ว่าตรง candidate SHA/project; reload ทุกเครื่องที่ได้รับอนุญาต. ใช้ staging สำหรับ synthetic write; ห้ามสร้างยอดทดลองในบัญชีจริงโดยไม่ได้รับอนุญาต
7. เมื่อผู้รับผิดชอบยืนยันทุกสาขาใช้งานเวอร์ชันที่ถูกต้องและกระทบยอดก่อนหลังได้จึงปลด freeze; เฝ้าดูรายการแรกจริงที่ได้รับอนุญาต, server errors, slip upload, close/payout, duplicate และ cash totals. หากพบยอดผิด/รายการหาย/ข้อมูลข้ามสาขา/เขียนซ้ำ ให้หยุดการเขียนทันที

## 5. Rollback / incident decision

| เมื่อใด | ทำอย่างไร |
|---|---|
| ก่อน merge / publish | หยุดแผน เก็บ draft; ไม่กระทบ POS เดิม |
| Candidate backend เปลี่ยนแต่ยังไม่เปิดรับงาน | คง freeze, บันทึก state, ตรวจว่ามี write ใหม่หรือไม่; คืน **ชุด** app+functions+rules ที่เข้ากันได้เฉพาะเมื่อยืนยันว่าไม่มีข้อมูลใหม่ที่ขัดกันและผลซ้อม rollback ผ่าน |
| หลังมีธุรกรรมใหม่ | คง freeze, เก็บ snapshot ปัจจุบัน, กระทบยอดบิล เงินสด เบิก สลิป ยอดจ่ายและ adjustment guards; ใช้ forward fix ที่รักษาข้อมูลและความปลอดภัยเป็นหลัก. ห้ามเปิด direct writes รุ่นเก่าหรือ undo receipt/guard เพื่อให้เว็บเก่าทำงาน |
| ข้อมูลเสียหาย/สูญหาย | ใช้ [แผนกู้คืน](disaster-recovery.md); restore ไปสภาพแวดล้อมแยกก่อน ไม่ overwrite production; reconcile รายการหลังเวลาสำรองและอนุมัติ cutover แยก |

Workflow ปกติยอมให้เผยแพร่เฉพาะ main SHA ล่าสุดที่ CI ผ่าน จึง **ไม่ใช่ปุ่ม rollback ไป commit เก่า**. การคืนเวอร์ชันต้องเป็น release ใหม่ที่ผ่าน gate หลังตัดสินใจว่าข้อมูลและ backend compatible แล้ว หรือผ่านแผน disaster recovery ที่เจ้าของอนุมัติแยก. ไม่คืน rules ที่อ่อนแอลงเพื่อแก้หน้าแอป; รักษาข้อมูลเงินจริงก่อนเสมอ.

## 6. ทดสอบ preflight ในเครื่อง (ไม่ติดต่อ cloud)

```sh
node --test scripts/release-gate.check.mjs scripts/release-bundle.check.mjs
```

Release preflight CI build ใช้ project จำลอง `demo-bkk-cutz-release` และทดสอบการสร้าง/ตรวจ manifest แบบไม่มี upload. การจำลอง metadata ของ GitHub ใน unit tests ไม่ใช่หลักฐานการตั้งค่า Pages หรือ permission ของ runner จริง. ยังไม่ได้เรียก workflow เผยแพร่.

เอกสารทางการ: [Pages publishing source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site), [workflow dispatch](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow), [Actions run metadata](https://docs.github.com/en/rest/actions/workflow-runs), [Firebase CLI](https://firebase.google.com/docs/cli).
