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
let browser, pos, page;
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
  await pos.route("http://127.0.0.1:5001/**/recordPosSale",async route=>{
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
  });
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
  await pos.reload();await expect(pos.getByRole("heading",{name:"มีรายการรอตรวจสอบ"})).toBeVisible(wait);
  await expect(pos.getByText("เลขบิล "+lost.id,{exact:true})).toBeVisible(wait);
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

  await newCart(pos);await pos.getByRole("button",{name:/สแกนจ่าย/}).click();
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
  assert.equal((await sales()).length,3);assert.equal((await sales()).reduce((n,r)=>n+r.grandTotal,0),330);
  console.log("BROWSER REHEARSAL PASSED: 3 bills / 330 THB; no duplicate or production access");
}catch(error){
  for(const [name,screen] of [["POS",pos],["Admin",page]]){
    if(screen&&!screen.isClosed()) console.log(name+" DEMO SCREEN: "+(await screen.locator("body").innerText().catch(()=>"(unavailable)")).slice(0,4000));
  }
  const presence=await db.collection("barber_presence").doc("acceptance-barber").get();
  console.log("DEMO PRESENCE: "+JSON.stringify(presence.data()??null));
  throw error;
}finally{
  await browser?.close();preview.kill();await db.terminate();await deleteApp(admin);
}
