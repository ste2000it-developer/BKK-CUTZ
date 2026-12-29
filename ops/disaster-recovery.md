# BKK-CUTZ — แผนสำรองและกู้คืนข้อมูล (Phase 8)

**สถานะ: สาขาทดลองเท่านั้น** ยังไม่ได้เปิด backup schedule, PITR หรือเปลี่ยน bucket, rules, IAM, Auth, Firebase project หรือ production ใด ๆ การรัน drill ไม่ใช่การสำรองข้อมูลจริงของร้าน และไม่ใช้ข้อมูลลูกค้า พนักงาน หรือรหัสผ่านจริง

## ขอบเขตที่ห้ามตกหล่น

| ส่วน | ข้อมูลที่ต้องเก็บไว้ |
|---|---|
| Cloud Firestore | users, branches, barbers, services, presence/attendance, transactions, expenses, advances, closings, payouts, notifications, guard versions, cash mutation audit, adjustment requests/decisions/heads และทุก collection/subcollection รวมถึงข้อมูล reader เดิม |
| Firebase Authentication | UID เดิมที่เชื่อมกับ users, email, provider, สถานะบัญชี, custom claims, ข้อมูลบัญชีที่จำเป็นสำหรับยืนยันตัวตน |
| Cloud Storage | payment_slips และ object อื่นที่แอปอ้างถึง; เนื้อไฟล์, path, content type, custom metadata และการตั้งค่าสิทธิ์ |
| GitHub / Firebase config | commit ที่ใช้งานจริง, rules/indexes, Functions, การตั้งค่าประกอบและ deployment version; อย่าเก็บ secrets ใน Git |

การสำรองเพียง Excel หรือ collection transactions ไม่ใช่การสำรองระบบครบถ้วน การกู้คืน guard หรือประวัติการจ่ายไม่ครบอาจทำให้บันทึกซ้ำได้

## 1. ทดลองกู้คืนอัตโนมัติ (ไม่ใช้ cloud)

ติดตั้ง Node 24, Java ที่รองรับ Firebase CLI 14 และ npm dependencies:

```sh
npm ci --prefix functions
node --test scripts/recovery-artifact.check.mjs
node scripts/recovery-rehearsal.mjs
```

คำสั่งสุดท้ายกำหนด project ตายตัวเป็น `demo-bkk-cutz-recovery` และ emulator ที่ localhost ทั้ง Firestore/Auth/Storage เท่านั้น ไม่มี option เปลี่ยนเป็น production. ใช้ไดเรกทอรีชั่วคราวที่จำกัดสิทธิ์และลบเมื่อเสร็จ ไม่ upload backup artifact ไป GitHub

1. สร้างข้อมูลสังเคราะห์จาก workflow ขายสด/สแกน, เบิก, ปิดร้าน, จ่ายเงิน, ปรับยอด; สร้าง Auth accounts และ object สลิปตัวอย่าง
2. ใช้ Firebase Emulator Suite export ข้อมูลทั้งสามส่วน; ตรวจ hash/ขนาดไฟล์และ metadata
3. ปิด emulator แล้วเปิด instance ใหม่ด้วย `--import`; เปรียบเทียบ fingerprint ทุก document และ object และตรวจบัญชีเดิมเข้าสู่ระบบได้
4. ทดลอง retry รายการเดิม, ยืนยันว่า close/payout/adjustment ไม่บันทึกซ้ำ และแก้ยอดที่จ่ายแล้วไม่ได้; fingerprint ต้องไม่เปลี่ยน
5. CI แยก recovery rehearsal จาก security tests เพื่อให้ความเสียหายของระบบเดิมมองเห็นได้ ไม่ปิดหรือ skip test RFID/PIN

**ข้อจำกัด:** นี่เป็นการตรวจ recovery flow บน emulator เท่านั้น ไม่ใช่การทดสอบ Cloud Firestore managed backup, production rules ของ Storage หรือการกู้คืน provider จริง; hash ตรวจความครบและการเปลี่ยนไฟล์ ไม่ใช่หลักฐานลายเซ็นหรือระบบ backup encryption. สำเนาสังเคราะห์ถูกลบหลังจบโดยตั้งใจ

## 2. ตรวจความพร้อมของระบบจริง (read-only)

ให้เจ้าของยืนยัน project ID, database ID และ Storage bucket จาก Google Cloud/Firebase Console ก่อน ใช้บัญชีที่ได้รับสิทธิ์ดู metadata เท่านั้น:

```sh
bash ops/inspect-recovery.sh PROJECT_ID '(default)' STORAGE_BUCKET_NAME
```

สคริปต์ข้างต้นอ่าน metadata ของ database, backup schedules/backup list และ bucket เท่านั้น ไม่ดึง records หรือสลิปจริงออกมา ไม่เปลี่ยน configuration. หาก database id ไม่ใช่ `(default)` ให้แทนด้วย id ที่ตรวจสอบแล้ว

เช็คสถานะต่อไปนี้ก่อนอนุมัติค่าใช้จ่ายหรือเปลี่ยน cloud:

- Database edition/location, delete protection, PITR และเวลา earliest recoverable version
- เวลา backup ที่อยู่ในสถานะพร้อมกู้คืนล่าสุด และ schedule/retention จริง ไม่สมมติว่าเปิดอยู่
- Storage soft-delete/retention policy, versioning, lifecycle และสำเนาแยกที่ได้รับอนุญาต
- Auth provider, UID, password migration requirements, วิธีเก็บข้อมูลลับและผู้ที่มีสิทธิ์ restore
- Rules ของ Firestore และ Storage ในระบบจริง (ขณะนี้ไม่มี production storage.rules ใน repo; demo rule ใช้แทนไม่ได้)

## 3. นโยบายที่เสนอ (รออนุมัติก่อนเปิด)

- Firestore managed daily backup เก็บ 30 วัน + weekly backup เก็บ 12 สัปดาห์; ตั้ง alert หาก backup ล่าสุดที่กู้คืนได้เกิน 36 ชั่วโมง. Google Cloud เป็นผู้กำหนดเวลาสำรองรายวัน ไม่รับประกันช่วงเวลาที่แน่นอน
- เปิด PITR เพื่อช่วยกู้ข้อมูลภายในหน้าต่างที่รองรับ (สูงสุด 7 วันหลังสะสมครบ) และ delete protection; ประเมิน billing ก่อนเปิด
- สลิป: ตรวจว่า soft delete เปิดจริงและ retention เหมาะสม; สำเนาที่เข้ารหัสใน bucket แยกแบบจำกัดสิทธิ์ตามระยะที่เจ้าของอนุมัติ เก็บ path/metadata ไม่ใช่เฉพาะรูป
- Auth: ใช้ Firebase CLI/Admin export ภายใต้สิทธิ์ต่ำสุดที่จำเป็น; backup ที่มี hash/salt หรือข้อมูลบัญชีต้องเข้ารหัส จำกัดสิทธิ์และแยกจาก code. ห้าม commit ไฟล์ Auth หรือ password hash parameters.
- เลือกช่วงพักการเขียนสำหรับสำเนาที่ต้องสอดคล้องกัน หรือระบุเวลาของแต่ละระบบและกระทบยอดก่อน cutover. Firestore, Auth และ Storage ไม่ได้เป็น snapshot atomic ร่วมกัน
- กำหนดผู้รับผิดชอบตรวจ backup ทุกวันและซ้อม restore แยกทุกเดือน. ตั้งเป้าสูญหายข้อมูล (RPO) ไม่เกินหนึ่งรอบ daily backup และกำหนด RTO หลังวัดจริง; ไม่รับประกันทั้งสองจนกว่าจะผ่านการซ้อมใน cloud

## 4. กู้คืนจริง — ขั้นตอนอนุมัติโดยเจ้าของเท่านั้น

1. เมื่อพบความเสียหาย ให้หยุด write ที่เกี่ยวข้องด้วยแผน maintenance ที่ทดสอบแล้ว; แจ้งทุกสาขา ห้าม POS หรือแอดมินบันทึกซ้ำจากความเข้าใจว่ารายการหาย
2. เก็บสำเนาสถานะปัจจุบันและ commit/rules ที่ใช้งาน; จดเวลาปัญหาและเลือก backup ที่สร้างก่อนเกิดเหตุ
3. จาก Firestore disaster recovery UI เลือก restore ไป **database ใหม่** ชื่อ recovery ที่ไม่ใช้ `(default)` และไม่แทนที่ production. ตรวจ IAM, rules, indexes, TTL และการตั้งค่าอื่นก่อนเชื่อม client; ไม่สันนิษฐานว่า rules/TTL กู้มาครบ.
4. ตรวจปริมาณเอกสาร, ยอดขาย/เงินสด/เบิก/ยอดจ่าย, ประวัติปรับยอดและ guard/version เทียบกับหลักฐานจริง; ตรวจสลิปมีอยู่และ metadata ตรงกับ transaction ทุกอัน และ UID เชื่อม users ถูกต้อง. ตรวจ red tests RFID/PIN แยก ไม่แก้ระหว่าง restore.
5. กู้ Auth หรือสลิปเฉพาะส่วนที่เสียหายไปยังสภาพแวดล้อมที่แยกก่อน; Auth import ที่ UID ซ้ำอาจเขียนทับบัญชีเดิม. ห้ามนำไฟล์ export ไป import เข้า live เพื่อทดลอง.
6. ทดสอบ role และสิทธิ์, retry bill/close/payout/adjustment, แยกกรณีรายการหลังเวลาสำรองที่ยังต้องกระทบยอด. อย่าให้ Functions ที่ใช้ default database หรือ reader ที่ชี้ production เขียนเข้า recovery โดยไม่ได้ตรวจ configuration แยก.
7. เจ้าของต้องอนุมัติ cutover หลังตรวจผล แนวทางสำหรับ named database ต้องปรับการเชื่อมต่อทั้ง client, Functions และ rules ให้ตรงกันก่อน; ไม่สลับ production อัตโนมัติ. เก็บต้นฉบับและสำรองก่อนเกิดเหตุไว้ตามนโยบาย.

เอกสารทางการ: [Firestore backups](https://firebase.google.com/docs/firestore/backups), [PITR](https://firebase.google.com/docs/firestore/pitr), [Auth import/export](https://firebase.google.com/docs/auth/import-export-users-cli), [Cloud Storage soft delete](https://cloud.google.com/storage/docs/soft-delete), [Emulator import/export](https://firebase.google.com/docs/emulator-suite/install_and_configure).
