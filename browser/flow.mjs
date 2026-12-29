import assert from "node:assert/strict";
import {spawn,spawnSync} from "node:child_process";
import {createRequire} from "node:module";
import {chromium,expect} from "@playwright/test";
import ExcelJS from "exceljs";
import {PROJECT,requireLocalDemo} from "../acceptance/safety.mjs";
requireLocalDemo();
if(process.env.VITE_FIREBASE_PROJECT_ID!==PROJECT)throw new Error("Wrong browser project");
const require=createRequire(new URL("../functions/package.json",import.meta.url));
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const admin=initializeApp({projectId:PROJECT},"browser-verify"),db=getFirestore(admin);
const origin="http://127.0.0.1:4173/BKK-CUTZ/";
const vite="node_modules/vite/bin/vite.js";
const build=spawnSync(process.execPath,[vite,"build","--config","browser/vite.config.ts"],{stdio:"inherit",timeout:120000});
if(build.status!==0)throw new Error("Browser build failed");
const preview=spawn(process.execPath,[vite,"preview","--config","browser/vite.config.ts","--host","127.0.0.1","--port","4173","--strictPort"],{stdio:"inherit"});
let browser, pos, page, duplicate, second, late, latePaid, releaseLate, releaseLatePaid;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const pass=msg=>console.log("BROWSER PASS: "+msg);
const wait={timeout:25000};
const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Bangkok",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
async function sales(){return (await db.collection("transactions").where("dateKey","==",day).get()).docs.map(d=>({...d.data(),id:d.id}));}
async function safeContext(viewport){
  const ctx=await browser.newContext({viewport,serviceWorkers:"block",timezoneId:"Asia/Bangkok"});
  // No real Firebase, FCM, payment, external resources or CDN connections.
  await ctx.route("**/*",route=>{
    const u=new URL(route.request().url());
    return u.hostname==="127.0.0.1"&&["4173","9099","8080","9199","5001"].includes(u.port)?route.continue():route.abort();
  });
  return ctx;
}
async function login(page,role){
  await page.getByLabel("อีเมล",{exact:true}).fill("acceptance-"+role+"@example.com");
  await page.getByLabel("รหัสผ่าน",{exact:true}).fill("AcceptanceDemoOnly123!");
  await page.getByRole("button",{name:role==="admin"?"เข้าสู่ระบบ Admin":"เข้าสู่ระบบ",exact:true}).click();
}
async function newCart(page){
  await page.getByRole("button",{name:/Acceptance Barber/}).click();
  await page.getByRole("button",{name:/Cut.*100/}).click();
  await page.getByRole("button",{name:/ยืนยันรายการ/}).click();
  await expect(page.getByRole("heading",{name:"เลือกวิธีชำระเงิน"})).toBeVisible(wait);
}
async function openCashReview(p){
  await p.getByRole("button",{name:"จัดการช่างวันนี้"}).click();
  await p.getByRole("button",{name:"ปิดร้าน",exact:true}).click();
  await p.getByLabel("PIN 4 หลัก").fill("1234");
  await p.getByRole("button",{name:"ดูสรุปเงินสด"}).click();
  await expect(p.getByRole("heading",{name:"สรุปเงินสดวันนี้"})).toBeVisible(wait);
}
async function expectedCash(p,amount){
  await expect(p.locator(".cash-closing-expected dd")).toHaveText(amount+" บาท",wait);
}
async function pairedRequests(pages,name,submit,verify){
  const pattern="http://127.0.0.1:5001/**/"+name,payloads=[];
  let release;const barrier=new Promise(resolve=>{release=resolve;});
  const timer=setTimeout(release,15000);
  const handler=async route=>{
    if(route.request().method()!=="POST")return route.continue();
    payloads.push(route.request().postDataJSON().data);
    if(payloads.length>=2)release();
    await barrier;
    return route.continue();
  };
  try{
    await Promise.all(pages.map(p=>p.route(pattern,handler)));
    await Promise.all(pages.map(submit));
    await verify();
    assert.equal(payloads.length,2,name+" must dispatch two browser requests");
    return payloads;
  }finally{
    clearTimeout(timer);release();
    await Promise.all(pages.map(p=>p.unroute(pattern,handler)));
  }
}
try{
  for(let i=0;i<60;i++){try{if((await fetch(origin)).ok)break;}catch{}if(preview.exitCode!==null||i===59)throw new Error("Preview server not ready");await delay(250);}
  browser=await chromium.launch({headless:true});
  const posContext=await safeContext({width:1024,height:768});pos=await posContext.newPage();
  pos.setDefaultTimeout(25000);
  pos.on("pageerror",e=>console.log("POS PAGE ERROR: "+e.message));
  await pos.goto(origin);await login(pos,"cashier");
  await expect(pos.getByRole("heading",{name:"เลือกช่าง"})).toBeVisible(wait);
  await pos.getByRole("button",{name:"เข้างาน",exact:true}).click();
  await pos.getByLabel("PIN 4 หลัก").fill("1234");
  await pos.getByRole("button",{name:"ยืนยันเข้างาน"}).click();
  await expect(pos.getByText("เข้างานเรียบร้อยแล้ว",{exact:true})).toBeVisible(wait);
  await pos.getByRole("button",{name:"ตกลง",exact:true}).click();
  await expect(pos.getByRole("button",{name:/Acceptance Barber/})).toBeVisible(wait);
  pass("tablet POS login and PIN check-in");

  let mode="drop-before",calls=[],dropped=false,routeFailure;
  const saleRoute=async route=>{
    if(route.request().method()!=="POST")return route.continue();
    const payload=route.request().postDataJSON().data;calls.push(payload);
    try{
      if(mode==="drop-before"&&!dropped){dropped=true;return await route.abort("failed");}
      if(mode==="drop-after"&&!dropped){
        dropped=true;const response=await route.fetch();
        assert.equal(response.status(),200,"real callable must commit before response loss");
        const body=await response.json();assert.equal((body.result??body.data).id,payload.id);
        return await route.abort("failed");
      }
      return await route.continue();
    }catch(e){routeFailure=e;await route.abort("failed").catch(()=>{});}
  };
  await pos.route("http://127.0.0.1:5001/**/recordPosSale",saleRoute);
  await newCart(pos);
  await pos.getByRole("button",{name:/เงินสด/}).evaluate(el=>{el.click();el.click();});
  await expect(pos.getByText("ลองบันทึกซ้ำด้วยรายการเดิม")).toBeVisible(wait);
  if(routeFailure)throw routeFailure;
  assert.equal(calls.length,1);assert.equal((await sales()).length,0);
  mode="normal";
  await pos.getByRole("button",{name:/เงินสด/}).click();
  await expect(pos.getByRole("heading",{name:"บันทึกรายการแล้ว"})).toBeVisible(wait);
  assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
  assert.equal((await sales()).length,1);
  await pos.getByRole("button",{name:/กลับหน้าหลัก/}).click();
  pass("double press and failed request before commit: one saved bill on retry");

  await newCart(pos);mode="drop-after";dropped=false;
  await pos.getByRole("button",{name:/เงินสด/}).click();
  await expect(pos.getByText("ลองบันทึกซ้ำด้วยรายการเดิม")).toBeVisible(wait);
  if(routeFailure)throw routeFailure;
  const lost=calls.at(-1);assert.equal((await sales()).length,2);
  duplicate=await posContext.newPage();duplicate.setDefaultTimeout(25000);
  await duplicate.goto(origin);
  await expect(duplicate.getByRole("heading",{name:"POS เปิดอยู่ในอีกหน้าต่าง"})).toBeVisible(wait);
  await expect(duplicate.getByRole("heading",{name:"เลือกช่าง"})).toHaveCount(0);
  await expect(pos.getByText("ลองบันทึกซ้ำด้วยรายการเดิม")).toBeVisible(wait);
  assert.equal((await sales()).length,2);
  // A blocked tab cannot save; closing the original releases the browser lock.
  await pos.close();pos=duplicate;
  await expect.poll(async()=>pos.evaluate(async()=> (await navigator.locks.query()).held.some(lock=>lock.name==="bkk-cutz:pos-tab:v1:acceptance-cashier:acceptance-one")),wait).toBe(false);
  await pos.route("http://127.0.0.1:5001/**/recordPosSale",saleRoute);
  await pos.getByRole("button",{name:"ลองเปิด POS อีกครั้ง"}).click();
  await expect(pos.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toBeVisible(wait);
  await expect(pos.getByText("เลขบิล "+lost.id,{exact:true})).toBeVisible(wait);
  assert.equal(await pos.getByRole("button",{name:"ประวัติรายการ"}).isDisabled(),true);
  pass("same-profile second tab blocked; explicit takeover after close preserves the original journal");
  assert.equal(await pos.getByRole("button",{name:"จัดการช่างวันนี้"}).isDisabled(),true);
  mode="normal";
  await pos.getByRole("button",{name:"ตรวจสอบ / บันทึกบิลเดิม"}).click();
  await expect(pos.getByRole("heading",{name:"บันทึกรายการแล้ว"})).toBeVisible(wait);
  assert.deepEqual(calls.at(-1),lost);assert.equal((await sales()).length,2);
  // A reload after the success receipt but before operator acknowledgement is also safe.
  await pos.reload();await expect(pos.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toBeVisible(wait);
  await pos.getByRole("button",{name:"ตรวจสอบ / บันทึกบิลเดิม"}).click();
  await expect(pos.getByRole("heading",{name:"บันทึกรายการแล้ว"})).toBeVisible(wait);
  assert.equal((await sales()).length,2);
  await pos.getByRole("button",{name:/กลับหน้าหลัก/}).click();
  assert.equal(await pos.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("bkk-cutz:pending-sale:")).length),0);
  pass("server committed but response lost: reload + exact replay, including receipt reload");

  // Rehearse the reported small-screen case: the prior service screen
  // scrolls to its confirmation button, but the new QR must be in view.
  await pos.setViewportSize({width:390,height:680});
  await newCart(pos);await pos.getByRole("button",{name:/สแกนจ่าย/}).click();
  await expect(pos.locator("#qrPage .qr-box")).toBeVisible(wait);
  await expect.poll(()=>pos.evaluate(()=>{
    const qr=document.querySelector("#qrPage .qr-box")?.getBoundingClientRect();
    const header=document.querySelector(".app > .app-header")?.getBoundingClientRect();
    return !!qr&&!!header&&qr.top>=header.bottom-1&&qr.bottom<=innerHeight+1;
  }),wait).toBe(true);
  pass("phone scan transition displays the QR inside the viewport below the fixed header before further interaction");
  await pos.getByRole("button",{name:"+ เพิ่มทิป"}).click();await pos.getByLabel("จำนวนทิป").fill("30");
  const png=await pos.evaluate(()=>{const c=document.createElement("canvas");c.width=32;c.height=24;const x=c.getContext("2d");x.fillStyle="#888";x.fillRect(0,0,32,24);return c.toDataURL("image/png").split(",")[1];});
  await pos.locator('input[type="file"]').setInputFiles({name:"synthetic.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
  await pos.getByRole("button",{name:/ตรวจสลิปแล้ว/}).click();
  await expect(pos.getByRole("heading",{name:"บันทึกรายการแล้ว"})).toBeVisible(wait);
  const rows=await sales();assert.equal(rows.length,3);
  const scan=rows.find(r=>r.paymentMethod==="scan");assert.equal(scan.grandTotal,130);assert.ok(scan.slipStoragePath);
  await pos.getByRole("button",{name:/กลับหน้าหลัก/}).click();
  await pos.getByRole("button",{name:"ประวัติรายการ"}).click();
  await expect(pos.locator(".history-item")).toHaveCount(3,wait);
  await pos.getByRole("button",{name:"ปิดประวัติ"}).click();
  pass("actual browser canvas compression, demo Storage, scan checkout and POS history");
  await pos.setViewportSize({width:1024,height:768});

  const adminContext=await safeContext({width:1280,height:800});page=await adminContext.newPage();page.setDefaultTimeout(25000);
  page.on("pageerror",e=>console.log("ADMIN PAGE ERROR: "+e.message));
  await page.goto(origin+"admin.html");await login(page,"admin");
  await expect(page.getByRole("heading",{name:"ภาพรวมร้าน"})).toBeVisible(wait);
  await expect(page.getByText("Acceptance One",{exact:true}).first()).toBeVisible(wait);
  await page.locator('aside a[href="#admin-sales"]').click();
  await expect(page.getByRole("heading",{name:"ประวัติการขาย"})).toBeVisible(wait);
  await expect(page.locator(".sales-row")).toHaveCount(3,wait);
  await page.locator(".sales-row").first().click();
  await expect(page.getByRole("dialog",{name:"รายละเอียดบิล"})).toBeVisible(wait);
  await page.getByRole("button",{name:"ปิดรายละเอียดบิล"}).click();
  await page.locator('aside a[href="#admin-payroll"]').click();
  await expect(page.getByRole("heading",{name:"จ่ายเงินช่าง"})).toBeVisible(wait);
  const exportButton=page.getByRole("button",{name:"ส่งออก Excel",exact:true});
  await expect(exportButton).toBeEnabled(wait);
  await page.getByRole("button",{name:"งวดก่อนหน้า"}).click();
  await expect(exportButton).toBeEnabled(wait);
  const downloadPromise=page.waitForEvent("download");
  await exportButton.click();
  const download=await downloadPromise;
  assert.match(download.suggestedFilename(),/^BKK-CUTZ-payout-\d{4}-\d{2}-\d{2}\.xlsx$/);
  assert.equal(await download.failure(),null);
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await download.path());
  assert.equal(workbook.worksheets.length,3);
  assert.equal(workbook.getWorksheet("สรุปยอดช่าง").getCell("I9").value,425);
  assert.equal(workbook.getWorksheet("สรุปยอดสาขา").getCell("F9").value,425);
  pass("actual Admin browser Excel download / patched Node readback, historical payout and branch totals 425 THB");
  await page.setViewportSize({width:390,height:844});
  await page.getByRole("button",{name:"เปิดเมนู"}).click();
  await expect(page.getByRole("heading",{name:"เมนูระบบ"})).toBeVisible(wait);
  await page.locator('dialog a[href="#admin-dashboard"]').click();
  await expect(page.getByRole("heading",{name:"ภาพรวมร้าน"})).toBeVisible(wait);
  pass("Admin desktop sales/detail and mobile drawer navigation");
  await expect.poll(()=>page.evaluate(()=>{
    const h=document.querySelector(".admin-reset-topbar").getBoundingClientRect();
    const main=document.querySelector(".admin-reset-canvas").getBoundingClientRect();
    return h.top>=-1&&main.top>=h.bottom-1;
  }),wait).toBe(true);
  await page.setViewportSize({width:390,height:650});
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await expect.poll(()=>page.evaluate(()=>{
    const h=document.querySelector(".admin-reset-topbar").getBoundingClientRect();
    return h.top>=-1&&h.bottom>0&&getComputedStyle(document.querySelector(".admin-reset-topbar")).position==="fixed";
  }),wait).toBe(true);
  await page.getByRole("button",{name:"เปิดเมนู"}).click();
  await page.locator('dialog a[href="#admin-dashboard"]').click();
  await expect(page.getByRole("button",{name:"เปิดเมนู"})).toBeVisible(wait);
  assert.equal(await page.locator('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute("content"),"black");
  pass("phone Admin fixed header remains usable after scrolling; status-bar metadata matches POS");
  assert.equal((await sales()).length,3);assert.equal((await sales()).reduce((n,r)=>n+r.grandTotal,0),330);

  // Independent browser contexts model different devices, intentionally sharing one branch account.
  const secondContext=await safeContext({width:1024,height:768});second=await secondContext.newPage();second.setDefaultTimeout(25000);
  await second.goto(origin);await login(second,"cashier");
  await expect(second.getByRole("button",{name:/Acceptance Barber/})).toBeVisible(wait);
  await Promise.all([newCart(pos),newCart(second)]);
  const pair=await pairedRequests([pos,second],"recordPosSale",p=>p.getByRole("button",{name:/เงินสด/}).click(),async()=>{
    await Promise.all([pos,second].map(p=>expect(p.getByRole("heading",{name:"บันทึกรายการแล้ว"})).toBeVisible(wait)));
  });
  assert.notEqual(pair[0].id,pair[1].id);
  let ledger=await sales();assert.equal(ledger.length,5);assert.equal(ledger.reduce((n,r)=>n+r.grandTotal,0),530);
  assert.ok(pair.every(tx=>ledger.some(row=>row.id===tx.id)));
  await Promise.all([pos,second].map(p=>p.getByRole("button",{name:/กลับหน้าหลัก/}).click()));
  pass("two independent POS devices submitted different bills concurrently: both persisted exactly once");

  await openCashReview(pos);await expectedCash(pos,400);
  // The sixth service was actually paid, but its first POST never reached the server.
  // An Admin takes over the exact frozen receipt, then restores it through the normal sale guards.
  await newCart(second);
  const abortPaid=route=>route.request().method()==="POST"?route.abort("failed"):route.continue();
  const paidPattern="http://127.0.0.1:5001/**/recordPosSale";
  await second.route(paidPattern,abortPaid);
  const paidRequest=second.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/recordPosSale"));
  await second.getByRole("button",{name:/เงินสด/}).click();
  const paidBill=(await paidRequest).postDataJSON().data;
  await expect(second.getByRole("button",{name:"ตรวจสอบรายการค้าง"})).toBeVisible(wait);
  await second.unroute(paidPattern,abortPaid);
  await second.getByRole("button",{name:"ตรวจสอบรายการค้าง"}).click();
  await second.getByRole("button",{name:"ส่งให้แอดมิน / ตรวจสถานะ"}).click();
  await expect(second.getByText("ส่งให้แอดมินแล้ว กรุณารอตรวจสอบและกดตรวจสถานะอีกครั้ง")).toBeVisible(wait);
  await page.setViewportSize({width:1280,height:800});
  await page.locator('aside a[href="#admin-pending-sales"]').click();
  await page.getByLabel("เลขบิล",{exact:true}).fill(paidBill.id);
  await page.getByRole("button",{name:"ตรวจสอบเลขบิล"}).click();
  await expect(page.getByRole("heading",{name:"ยังไม่พบบิลในระบบ"})).toBeVisible(wait);
  await page.getByLabel("ผลตรวจสอบการชำระเงิน").selectOption("received");
  await page.getByLabel("ยอดเงินจริงที่ตรวจสอบ (บาท)").fill("99");
  await page.getByLabel("เหตุผลและหลักฐานอ้างอิง").fill("Acceptance: cash receipt verified");
  await page.getByLabel(/ยืนยันว่ารับเงินครบตรงกับบิล/).check();
  const takeOver=page.getByRole("button",{name:"รับช่วงบิลที่รับเงินแล้ว"});
  await expect(takeOver).toBeDisabled();
  await page.getByLabel("ยอดเงินจริงที่ตรวจสอบ (บาท)").fill("100");
  await page.getByLabel(/ยืนยันว่ารับเงินครบตรงกับบิล/).check();
  await takeOver.click();
  await expect(page.getByRole("heading",{name:"รับเงินแล้ว — รอกระทบยอด"})).toBeVisible(wait);
  assert.equal((await db.collection("pending_sale_paid_claims").doc(paidBill.id).get()).data().verifiedSatang,10000);
  assert.equal((await db.collection("transactions").doc(paidBill.id).get()).exists,false);
  await pos.getByLabel("เงินสดที่นับจริง (บาท)").fill("400");
  await pos.getByRole("button",{name:"ยืนยันปิดร้าน",exact:true}).click();
  await expect(pos.getByText(/^มีบิลที่รับเงินแล้วรอกระทบยอด/)).toBeVisible(wait);
  await second.getByRole("button",{name:"ตรวจสอบ / บันทึกบิลเดิม"}).click();
  await expect(second.getByText(/แอดมินรับช่วงบิลที่รับเงินแล้ว กรุณาตรวจสถานะบิลค้าง/)).toBeVisible(wait);
  await second.getByRole("button",{name:"ส่งให้แอดมิน / ตรวจสถานะ"}).click();
  await expect(second.getByText("แอดมินรับช่วงบิลที่รับเงินจริงแล้ว — ยังไม่บันทึกยอดขาย ห้ามรับเงินซ้ำ")).toBeVisible(wait);
  await second.getByRole("button",{name:"รับทราบ / ส่งต่อแอดมิน"}).click();
  assert.equal(await second.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("bkk-cutz:pending-sale:v1:"))),false);
  await page.getByRole("button",{name:"บันทึกบิลเดิม (ไม่รับเงินเพิ่ม)"}).click();
  await expect(page.getByRole("heading",{name:"บิลถูกบันทึกแล้ว"})).toBeVisible(wait);
  const restoredBill=(await db.collection("transactions").doc(paidBill.id).get()).data();
  assert.equal(restoredBill.grandTotal,100);assert.ok(restoredBill.recoveredByUid);
  assert.equal((await db.collection("pending_sale_paid_open").doc(paidBill.id).get()).exists,false);
  await page.locator('aside a[href="#admin-dashboard"]').click();
  pass("paid but missing checkout: Admin exact amount handoff, close blocked, POS journal released, original bill recovered exactly once");
  await pos.getByLabel("เงินสดที่นับจริง (บาท)").fill("400");
  await pos.getByRole("button",{name:"ยืนยันปิดร้าน",exact:true}).click();
  await expect(pos.getByText(/^รายการเงินสดเปลี่ยนแล้ว กรุณาย้อนกลับและเปิดสรุปใหม่/)).toBeVisible(wait);
  const closing=db.collection("daily_closings").doc("acceptance-one_"+day);
  assert.equal((await closing.get()).exists,false);
  await pos.getByRole("button",{name:"ย้อนกลับ",exact:true}).click();
  await pos.getByLabel("PIN 4 หลัก").fill("1234");await pos.getByRole("button",{name:"ดูสรุปเงินสด"}).click();
  await expectedCash(pos,500);
  await openCashReview(second);await expectedCash(second,500);
  pass("a sale on another device invalidated the stale closing preview; refreshed totals match");

  // Hold a third device's attempted sale before the actual callable while closing proceeds.
  // Release after the closing commits; the stale request must never create a seventh bill.
  const lateContext=await safeContext({width:1024,height:768});late=await lateContext.newPage();late.setDefaultTimeout(25000);
  await late.goto(origin);await login(late,"cashier");
  await newCart(late);
  const lateBarrier=new Promise(resolve=>{releaseLate=resolve;});
  await late.route("http://127.0.0.1:5001/**/recordPosSale",async route=>{
    if(route.request().method()==="POST")await lateBarrier;
    return route.continue();
  });
  const lateRequest=late.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/recordPosSale"));
  await late.getByRole("button",{name:/เงินสด/}).click();
  const lateBill=(await lateRequest).postDataJSON().data;
  // A second held cart represents real money that needs historical reconciliation.
  const latePaidContext=await safeContext({width:1024,height:768});latePaid=await latePaidContext.newPage();latePaid.setDefaultTimeout(25000);
  await latePaid.goto(origin);await login(latePaid,"cashier");await newCart(latePaid);
  const latePaidBarrier=new Promise(resolve=>{releaseLatePaid=resolve;});
  await latePaid.route("http://127.0.0.1:5001/**/recordPosSale",async route=>{
    if(route.request().method()==="POST")await latePaidBarrier;return route.continue();
  });
  const latePaidRequest=latePaid.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/recordPosSale"));
  await latePaid.getByRole("button",{name:/เงินสด/}).click();
  const latePaidBill=(await latePaidRequest).postDataJSON().data;
  await Promise.all([pos,second].map(p=>p.getByLabel("เงินสดที่นับจริง (บาท)").fill("500")));
  const closePair=await pairedRequests([pos,second],"closeStore",p=>p.getByRole("button",{name:"ยืนยันปิดร้าน",exact:true}).click(),async()=>{
    await Promise.all([pos,second].map(p=>expect(p.getByRole("heading",{name:"ปิดร้านเรียบร้อยแล้ว"})).toBeVisible(wait)));
  });
  assert.deepEqual(closePair[0],closePair[1]);
  const saved=(await closing.get()).data();
  assert.equal(saved.expectedCash,500);assert.equal(saved.actualCash,500);assert.equal(saved.difference,0);assert.equal(saved.closedBarberCount,1);
  const closeRows=await db.collection("daily_closings").where("branchId","==","acceptance-one").get();
  assert.equal(closeRows.size,1);
  const notifications=await db.collection("admin_notifications").where("closingId","==",closing.id).get();
  assert.equal(notifications.size,1);
  assert.equal((await db.collection("barber_presence").doc("acceptance-barber").get()).data().active,false);
  pass("simultaneous identical close requests from two devices: one closing and one notification, exact 500 THB counted");

  releaseLate();releaseLatePaid();
  await expect(latePaid.getByText(/^สาขาปิดยอดของวันนี้แล้ว ไม่สามารถแก้ไขรายการเงินสดเดิมได้/)).toBeVisible(wait);
  await expect(late.getByText(/^สาขาปิดยอดของวันนี้แล้ว ไม่สามารถแก้ไขรายการเงินสดเดิมได้/)).toBeVisible(wait);
  assert.equal((await db.collection("transactions").doc(lateBill.id).get()).exists,false);
  await expect(page.locator(".dash-branch").filter({hasText:"Acceptance One"})).toContainText("ปิดร้านแล้ว",wait);
  ledger=await sales();assert.equal(ledger.length,6);assert.equal(ledger.reduce((n,r)=>n+r.grandTotal,0),630);
  assert.equal(ledger.filter(r=>r.paymentMethod==="cash").reduce((n,r)=>n+r.grandTotal,0),500);
  assert.equal((await closing.get()).data().expectedCash,500);
  pass("late checkout after close rejected; Admin real-time closed status and exact ledger verified");

  // Resolve the frozen rejected checkout without deleting a receipt or changing cash totals.
  await late.getByRole("button",{name:"ตรวจสอบรายการค้าง"}).click();
  await expect(late.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toBeVisible(wait);
  await late.getByRole("button",{name:"ส่งให้แอดมิน / ตรวจสถานะ"}).click();
  await expect(late.getByText("ส่งให้แอดมินแล้ว กรุณารอตรวจสอบและกดตรวจสถานะอีกครั้ง")).toBeVisible(wait);
  await page.setViewportSize({width:1280,height:800});
  await page.locator('aside a[href="#admin-pending-sales"]').click();
  await expect(page.getByRole("heading",{name:"ตรวจสอบบิลค้าง"})).toBeVisible(wait);
  await page.getByLabel("เลขบิล",{exact:true}).fill(lateBill.id);
  await page.getByRole("button",{name:"ตรวจสอบเลขบิล"}).click();
  await expect(page.getByRole("heading",{name:"ยังไม่พบบิลในระบบ"})).toBeVisible(wait);
  const approve=page.getByRole("button",{name:"อนุมัติยกเลิกบิลที่ยังไม่บันทึก"});
  await expect(approve).toBeDisabled();
  await page.getByLabel("ผลตรวจสอบการชำระเงิน").selectOption("not_received");
  await page.getByLabel("เหตุผลและหลักฐานอ้างอิง").fill("Acceptance: payment was not received");
  await page.getByLabel(/ยืนยันว่าตรวจสอบเงินและหลักฐานจริงแล้ว/).check();
  await approve.click();
  await expect(page.getByRole("heading",{name:"อนุมัติยกเลิกบิลค้างแล้ว"})).toBeVisible(wait);
  const resolution=await db.collection("pending_sale_resolutions").doc(lateBill.id).get();
  assert.equal(resolution.data().disposition,"not_received");
  assert.equal(resolution.data().grandTotal,lateBill.grandTotal);
  await late.reload();
  await expect(late.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toBeVisible(wait);
  await late.getByRole("button",{name:"ตรวจสอบ / บันทึกบิลเดิม"}).click();
  await expect(late.getByText("แอดมินอนุมัติยกเลิกบิลค้างนี้แล้ว กรุณาตรวจสถานะบิลค้าง")).toBeVisible(wait);
  await late.getByRole("button",{name:"ส่งให้แอดมิน / ตรวจสถานะ"}).click();
  await expect(late.getByText("แอดมินอนุมัติยกเลิกบิลค้างแล้ว (ไม่มีการบันทึกยอดขาย)")).toBeVisible(wait);
  assert.ok(await late.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("bkk-cutz:pending-sale:v1:"))));
  await late.getByRole("button",{name:"รับทราบ / ปิดรายการค้าง"}).click();
  await expect(late.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toHaveCount(0,wait);
  assert.equal(await late.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("bkk-cutz:pending-sale:v1:"))),false);
  await late.reload();
  await expect(late.getByRole("button",{name:"ออกจากระบบ",exact:true})).toBeEnabled(wait);
  await expect(late.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toHaveCount(0,wait);
  assert.equal((await db.collection("transactions").doc(lateBill.id).get()).exists,false);
  assert.equal((await sales()).length,6);
  assert.equal((await closing.get()).data().expectedCash,500);
  pass("Admin-assisted pending-sale cancellation: permanent rejection of replay, journal clears only after server verification, ledger unchanged");
  await latePaid.getByRole("button",{name:"ตรวจสอบรายการค้าง"}).click();
  await latePaid.getByRole("button",{name:"ส่งให้แอดมิน / ตรวจสถานะ"}).click();
  await expect(latePaid.getByText("ส่งให้แอดมินแล้ว กรุณารอตรวจสอบและกดตรวจสถานะอีกครั้ง")).toBeVisible(wait);
  await page.getByLabel("เลขบิล",{exact:true}).fill(latePaidBill.id);
  await page.getByRole("button",{name:"ตรวจสอบเลขบิล"}).click();
  await expect(page.getByRole("heading",{name:"ยังไม่พบบิลในระบบ"})).toBeVisible(wait);
  await page.getByLabel("ผลตรวจสอบการชำระเงิน").selectOption("received");
  await page.getByLabel("ยอดเงินจริงที่ตรวจสอบ (บาท)").fill("100");
  await page.getByLabel("เหตุผลและหลักฐานอ้างอิง").fill("Acceptance: separately received cash");
  await page.getByLabel(/ยืนยันว่ารับเงินครบตรงกับบิล/).check();
  await page.getByRole("button",{name:"รับช่วงบิลที่รับเงินแล้ว"}).click();
  await expect(page.getByRole("heading",{name:"บันทึกรายรับตกหล่นหลังปิดบัญชี"})).toBeVisible(wait);
  await page.getByLabel("ตรวจสอบเงินรับ",{exact:true}).selectOption("separate_cash");
  await page.getByLabel("หลักฐานเงินรับ",{exact:true}).fill("Acceptance: cash outside original count");
  await page.getByLabel("หลักฐานบริการและทิปเดิม",{exact:true}).fill("Acceptance: original haircut confirmed");
  await page.getByLabel("หลักฐานตรวจสอบเงินช่าง",{exact:true}).fill("Acceptance: attendance and unpaid cycle checked");
  await page.getByLabel(/ยืนยันตรวจสอบเงินจริง บริการ ทิป และเงินช่างแล้ว/).check();
  await page.getByRole("button",{name:"ยืนยันบันทึกรายรับตกหล่น"}).click();
  await expect(page.getByRole("heading",{name:"กระทบยอดย้อนหลังแล้ว"})).toBeVisible(wait);
  const lateRecord=(await db.collection("late_sale_reconciliations").doc(latePaidBill.id).get()).data();
  assert.equal(lateRecord.grandTotal,100);assert.equal(lateRecord.payoutMode,"unpaid_include");
  assert.equal((await db.collection("transactions").doc(latePaidBill.id).get()).exists,false);
  assert.equal((await db.collection("pending_sale_paid_open").doc(latePaidBill.id).get()).exists,false);
  await latePaid.getByRole("button",{name:"ตรวจสอบ / บันทึกบิลเดิม"}).click();
  await expect(latePaid.getByText(/บิลนี้กระทบยอดย้อนหลังแยกแล้ว/)).toBeVisible(wait);
  await latePaid.getByRole("button",{name:"ส่งให้แอดมิน / ตรวจสถานะ"}).click();
  await expect(latePaid.getByText("แอดมินบันทึกรายรับตกหล่นแยกแล้ว ห้ามรับเงินซ้ำ")).toBeVisible(wait);
  await latePaid.getByRole("button",{name:"รับทราบ / ปิดรายการค้าง"}).click();
  assert.equal(await latePaid.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("bkk-cutz:pending-sale:v1:"))),false);
  await page.locator('aside a[href="#admin-sales"]').click();
  const supplemental=page.getByRole("region",{name:"รายรับตกหล่น",exact:true});
  await expect(supplemental).toContainText("730.00",wait);
  await expect(supplemental).toContainText("100.00",wait);
  assert.equal((await sales()).length,6);
  assert.equal((await closing.get()).data().expectedCash,500);
  pass("closed-day paid late receipt separately reconciled, payroll routed, original ledger and cash closure unchanged");
  console.log("BROWSER REHEARSAL PASSED: 6 original bills / 630 THB + 100 THB late receipt; cash close 500 THB; no duplicates or production access");
}catch(error){
  for(const [name,screen] of [["POS",pos],["Duplicate POS",duplicate],["Admin",page],["Second POS",second],["Late POS",late],["Late paid POS",latePaid]]){
    if(screen&&!screen.isClosed()) console.log(name+" DEMO SCREEN: "+(await screen.locator("body").innerText().catch(()=>"(unavailable)")).slice(0,4000));
  }
  const presence=await db.collection("barber_presence").doc("acceptance-barber").get();
  console.log("DEMO PRESENCE: "+JSON.stringify(presence.data()??null));
  throw error;
}finally{
  releaseLate?.();releaseLatePaid?.();await browser?.close();preview.kill();await db.terminate();await deleteApp(admin);
}
