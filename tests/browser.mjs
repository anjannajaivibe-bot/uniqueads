import { chromium } from "playwright-core";
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import http from "node:http";
import assert from "node:assert/strict";
import { hashPassword } from "../src/lib/auth/password-hash.ts";

const db = new PGlite();
for (const file of fs.readdirSync("database").filter(f => f.endsWith(".sql")).sort()) {
  await db.exec(fs.readFileSync("database/" + file, "utf8"));
}
const one = async (query, params=[]) => (await db.query(query, params)).rows[0];
const worker = await one("insert into workers(name) values ('Test Crew') returning id");
const customer = await one("insert into customers(company_name) values ('Test Company') returning id");
const password = crypto.randomUUID();
const hash = hashPassword(password);
for (const role of ["super_admin","operations_manager","sales","accounts"]) {
  await db.query("insert into app_users(full_name,username,password_hash,role,worker_id) values ($1,$1,$2,$1,$3)",
    [role, hash, role === "supervisor" ? worker.id : null]);
}

// Intercept Neon HTTP requests in this test process. Never connect to a remote DB.
Object.assign(process.env, {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://test:local@ep-fixture.test.invalid/test",
  UNIQUEADS_APP_SESSION_SECRET: crypto.randomUUID(),
  UNIQUEADS_WORK_PHOTO_BUCKET: "fixture",
  AWS_ENDPOINT_URL_S3: "http://127.0.0.1:3198",
  AWS_REGION: "local", AWS_ACCESS_KEY_ID: "fixture", AWS_SECRET_ACCESS_KEY: "fixture"
});
const original = global.fetch;
let calls = 0;
global.fetch = async (url, init) => {
  const host = new URL(url.url || url).hostname;
  if (host === "127.0.0.1" || host === "localhost") return original(url, init);
  if (!host.endsWith(".invalid")) throw Error("External request blocked");
  calls++;
  const {query,params} = JSON.parse(init.body);
  try {
    const {fields,rows} = await db.query(query,params,{rowMode:"array"});
    const raw = v => v == null ? null : typeof v === "boolean" ? (v ? "t":"f") :
      v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
    return Response.json({fields,rows:rows.map(r=>r.map(raw)),rowCount:rows.length});
  } catch(e) {
    console.log("SQL",e.code,e.message);
    return Response.json({code:e.code,message:e.message,constraint:e.constraint},{status:400});
  }
};
const next = (await import("next")).default;
const app = next({dev:false,hostname:"localhost",port:3197});
await app.prepare();
const server = http.createServer(app.getRequestHandler());
const storage = http.createServer((req,res)=>{req.resume();res.end()});
await Promise.all([[server,3197],[storage,3198]].map(([s,p])=>new Promise(resolve=>s.listen(p,"127.0.0.1",resolve))));
const browser = await chromium.launch({channel:"msedge",headless:true});
const baseURL = "http://localhost:3197";
const page = await browser.newPage({baseURL,viewport:{width:360,height:800}});
page.setDefaultTimeout(6000);
const errors=[];
page.on("pageerror",e=>errors.push(e.name));
const field = name=>page.locator('form [name="'+name+'"]').first();
const timings=[];
const goto = async path=>{
  const started = performance.now();
  const r = await page.goto(path,{waitUntil:"domcontentloaded"});
  timings.push(Math.round(performance.now()-started));
  assert.ok(r.status()<400,path+" "+r.status());
  await page.waitForTimeout(180);
  const overflow = await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  assert.ok(overflow<=1,path+" overflow "+overflow);
  assert.ok(!(await page.content()).includes("pbkdf2_sha256"),"session data");
};
async function login(role){
  await page.context().clearCookies();
  await goto("/login");
  await field("username").fill(role);
  await field("password").fill(password);
  await page.locator('button[type=submit]').first().click();
  await page.waitForURL("**/admin");
  console.log("login",role);
}
try {
  await goto("/");
  assert.equal(new URL(await page.locator("link[rel=canonical]").first().getAttribute("href")).href,"https://uniqueads.jaivibe.com/");
  assert.ok(await page.locator('script[type="application/ld+json"]').count());
  assert.equal(await page.locator("img:not([alt])").count(),0);
  assert.equal((await page.request.post("/api/admin/users/manage")).status(),401);
  await goto("/admin");
  assert.match(page.url(),/\/login/);
  for(const path of ["/","/install","/robots.txt","/sitemap.xml","/manifest.webmanifest","/sw.js","/pwa-icon/192","/pwa-icon/512"]){
    assert.equal((await page.request.get(path)).status(),200,path);
  }
  await login("super_admin");
  for(const entity of ["unique_ads","unique_advertisers"]){
    await goto("/admin/orders/new");
    await field("customer_id").selectOption(customer.id);
    await field("entity_code").selectOption(entity);
    await field("campaign_name").fill(entity);
    await field("contract_area_sqft").fill("100.50");
    await field("client_rate_per_sqft").fill("2.01");
    const submit=page.locator("form.form-card button[type=submit]");
    await submit.click();
    await page.locator("form [role=alert]").waitFor();
    assert.equal(await field("campaign_name").inputValue(),entity);
    await field(entity==="unique_ads"?"client_work_order_no":"client_invoice_no").fill("REF");
    await submit.dblclick();
    await page.waitForURL(/orders\/[a-f0-9-]{36}$/);
    const row=await one("select count(*) as n,max(total_order_amount) as amount from orders where entity_code=$1",[entity]);
    assert.equal(Number(row.n),1);
    assert.equal(Number(row.amount),202.01);
    console.log(entity,"saved");
  }
  const order = await one("select id from orders where entity_code='unique_advertisers'");
  const submitFor = name => page.locator("form:has([name="+name+"]) button[type=submit]").first().click();
  const saved = () => page.getByText("Saved",{exact:true}).first().waitFor();
  await field("work_instructions").fill("Fixture plan");
  await submitFor("work_instructions");
  await saved();
  await page.reload();
  await field("status").selectOption("planning");
  await submitFor("status");
  await saved();
  await page.reload();
  await field("location_name").fill("Site A");
  await field("area_sqft").fill("101");
  await submitFor("location_name");
  await page.getByText(/exceed the remaining/).waitFor();
  await field("area_sqft").fill("50");
  await submitFor("location_name");
  await saved();
  const location = await one("select id from order_locations");
  await page.reload();
  await field("worker_id").selectOption(worker.id);
  await field("agreed_rate").fill("1.00");
  await submitFor("agreed_rate");
  await saved();
  assert.equal(Number((await one("select agreed_amount from order_worker_assignments")).agreed_amount),100.50);
  const createLogin=()=>page.request.post("/api/admin/users/manage",{form:{
    action:"create",full_name:"Test Crew",role:"supervisor",worker_id:worker.id,username:"supervisor",password
  }});
  assert.match((await createLogin()).url(),/success/);
  assert.match((await createLogin()).url(),/error/);
  await login("supervisor");
  await goto("/admin/finance");
  assert.match(page.url(),/unauthorized/);
  await goto("/admin/work-progress/"+location.id);
  await field("progress_percent").fill("20");
  await field("update_text").fill("Fixture progress");
  await submitFor("update_text");
  await saved();
  assert.equal((await one("select progress_percent from order_locations")).progress_percent,20);
  await goto("/admin/work-progress/live-capture");
  const photo = await page.screenshot({type:"jpeg",quality:50});
  const upload = (stage,area,latitude="17")=>page.request.post("/api/work-photos/live-upload",{multipart:{
    photo:{name:"fixture.jpg",mimeType:"image/jpeg",buffer:photo},order_id:order.id,
    order_location_id:location.id,photo_type:stage,progress_percent:"50",completed_area_sqft:String(area),
    latitude,longitude:"78",gps_accuracy_m:"5",device_captured_at:new Date().toISOString()
  }});
  assert.equal((await upload("during",25,"")).status(),400);
  assert.equal((await upload("during",25)).status(),200);
  assert.equal((await one("select progress_percent from order_locations")).progress_percent,50);
  assert.equal((await upload("during",20)).status(),400);
  assert.equal((await upload("completed",50)).status(),200);
  assert.equal((await one("select status from order_locations")).status,"quality_check");
  console.log("assignment, credentials, GPS and review queue passed");
  await login("operations_manager");
  await goto("/admin/work-progress/"+location.id);
  await page.getByText("Approve Verified Work").click();
  await page.waitForTimeout(700);
  assert.ok((await one("select verified_at from order_locations")).verified_at);
  await goto("/admin/quotations/new");
  await field("customer_id").selectOption(customer.id);
  await page.getByLabel("Item 1 description").fill("Test line");
  await page.getByLabel("Item 1 quantity").fill("0.5");
  await page.getByLabel("Item 1 rate").fill("2.01");
  await field("tax_mode").selectOption("intra_18");
  await submitFor("items_json");
  await page.waitForURL(/quotations\/[a-f0-9-]{36}$/);
  const quote = await one("select id,grand_total from quotations");
  assert.equal(Number(quote.grand_total),1.19);
  await field("status").selectOption("accepted");
  await submitFor("status");
  await field("campaign_name").fill("Conversion");
  await field("advance_received").fill("2");
  await submitFor("campaign_name");
  await page.getByText("Advance exceeds quotation total.").waitFor();
  await field("advance_received").fill("0");
  await submitFor("campaign_name");
  await page.waitForURL(/orders\/[a-f0-9-]{36}$/);
  assert.equal(Number((await one("select total_order_amount from orders where quotation_id=$1",[quote.id])).total_order_amount),1.19);
  await goto("/print/quotation/"+quote.id);
  await login("accounts");
  await goto("/admin/orders/new");
  assert.match(page.url(),/unauthorized/);
  await goto("/admin/finance");
  await field("description").fill("Fixture expense");
  await field("amount").fill("8.50");
  await submitFor("description");
  await saved();
  assert.equal(Number((await one("select amount from expenses")).amount),8.5);
  await goto("/admin/finance/worker-payments");
  await field("order_id").selectOption(order.id);
  await field("worker_id").selectOption(worker.id);
  await field("amount").fill("51");
  await submitFor("worker_id");
  await page.getByText(/exceeds the value/).waitFor();
  await field("amount").fill("50");
  await submitFor("worker_id");
  await saved();
  await goto("/admin/finance/collections?order="+order.id);
  await field("amount").fill("203");
  await submitFor("amount");
  await page.getByText(/exceeds outstanding/).waitFor();
  await field("amount").fill("100");
  await submitFor("amount");
  await page.waitForURL(/saved=1/);
  await goto("/admin/finance/invoices/new?order="+order.id);
  await submitFor("items_json");
  await page.waitForURL(/invoices\/[a-f0-9-]{36}$/);
  const invoice = await one("select id,total_amount,amount_paid from invoices");
  assert.equal(Number(invoice.total_amount),202.01);
  assert.equal(Number(invoice.amount_paid),100);
  await field("amount").fill("102.01");
  assert.ok(await field("amount").evaluate(el=>el.checkValidity()),"exact remaining balance");
  await submitFor("amount");
  await page.waitForTimeout(800);
  assert.equal((await one("select status from invoices")).status,"paid");
  await goto("/print/invoice/"+invoice.id);
  assert.ok((await page.locator("body").innerText()).includes("Unique Advertisers"));
  await goto("/admin/reports/work-photos?order="+order.id);
  await goto("/admin/reports?from=2026-02-31&to=2026-12-01");
  const other = await one("select id from orders where entity_code=\'unique_ads\' and quotation_id is null");
  await goto("/admin/finance/invoices/new?order="+other.id);
  await submitFor("items_json");
  await page.waitForURL(/invoices\/[a-f0-9-]{36}$/);
  await field("status").selectOption("issued");
  await submitFor("status");
  await saved();
  assert.equal((await one("select status from invoices where order_id=$1",[other.id])).status,"issued");
  assert.equal((await one("select status from orders where id=$1",[other.id])).status,"order_received");
  console.log("approval, quotation, payout, collections, invoice passed");
  await login("sales");
  assert.equal((await page.request.post("/api/admin/users/manage")).status(),403);
  assert.equal((await page.request.post("/api/work-photos/live-upload")).status(),403);
  for(const path of ["/admin/finance","/admin/settings","/admin/reports","/admin/orders","/print/quotation/"+quote.id]){
    await goto(path);
    assert.match(page.url(),/unauthorized/);
  }
  await login("super_admin");
  for(const path of ["/","/install","/unauthorized","/admin","/admin/customers","/admin/customers/new","/admin/customers/"+customer.id,
    "/admin/orders","/admin/orders/"+order.id,"/admin/quotations","/admin/finance","/admin/work-progress",
    "/admin/workers","/admin/workers/new","/admin/workers/"+worker.id,"/admin/settings","/admin/settings/entities",
    "/admin/settings/users","/admin/reports","/admin/reports/work-photos","/admin/leads","/admin/leads/new","/admin/leads/"+customer.id]){
    await goto(path);
    if(path.startsWith("/admin/leads")) assert.match(page.url(),/admin\/orders/);
    else assert.equal(new URL(page.url()).pathname,path);
  }
  for(const path of ["complete","presign"]) assert.equal((await page.request.post("/api/work-photos/"+path)).status(),410);
  await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration("/"))?.active);
  await goto("/admin/customers/new");
  await field("company_name").fill("Fixture customer");
  await submitFor("company_name");
  await page.waitForURL(/customers\/[a-f0-9-]{36}$/);
  await field("city").fill("Fixture city");
  await submitFor("city");
  await saved();
  await submitFor("next_active");
  await page.waitForTimeout(500);
  assert.equal((await one("select is_active from customers where city is not null")).is_active,false);
  await goto("/admin/workers/new");
  await field("name").fill("Fixture worker");
  await submitFor("name");
  await page.waitForURL(/workers\/[a-f0-9-]{36}$/);
  await field("name").fill("Fixture worker updated");
  await submitFor("name");
  await saved();
  await submitFor("next_active");
  await page.waitForTimeout(500);
  assert.equal((await one("select is_active from workers where name like 'Fixture%'")).is_active,false);
  await goto("/admin/settings/users");
  await field("full_name").fill("Test Staff");
  await field("username").fill("supervisor");
  await field("password").fill(password);
  await submitFor("full_name");
  await page.locator("form [role=alert]").waitFor();
  assert.equal(await field("full_name").inputValue(),"Test Staff");
  await field("username").fill("fixturestaff");
  await submitFor("full_name");
  await page.waitForURL(/success=/);
  const staff = await one("select id from app_users where username=$1",["fixturestaff"]);
  for (const operation of [{action:"reset_password",password:crypto.randomUUID()}, {action:"toggle_active",next_active:"false"}, {action:"toggle_active",next_active:"true"}]) {
    const response = await page.request.post("/api/admin/users/manage",{form:{user_id:staff.id,...operation}});
    assert.match(response.url(),/success=/);
    const row=await one("select is_active,password_changed_at from app_users where id=$1",[staff.id]);
    assert.ok(row.password_changed_at);
    assert.equal(row.is_active,operation.next_active!=="false");
  }
  await goto("/admin/settings/entities");
  await field("gstin").fill("bad");
  await submitFor("gstin");
  await page.getByText("GSTIN format is invalid.").waitFor();
  await field("gstin").fill("");
  await submitFor("gstin");
  await saved();
  await goto("/admin/settings");
  await field("company_name").fill("Fixture");
  await submitFor("company_name");
  await saved();
  const account = page.locator("tr").filter({hasText:"fixturestaff"}).first();
  await account.locator("select[name=is_active]").selectOption("false");
  await account.locator("button[type=submit]").click();
  await account.getByText("Saved",{exact:true}).waitFor();
  assert.equal((await one("select is_active from app_users where username=\'fixturestaff\'")).is_active,false);
  await page.setViewportSize({width:1280,height:800});
  await goto("/admin/orders");
  await goto("/admin/reports");
  await page.request.post("/api/app-auth/logout");
  await goto("/admin");
  assert.match(page.url(),/login/);
  await login("supervisor");
  await db.query("update app_users set password_changed_at=now() where username=$1",["supervisor"]);
  await goto("/admin");
  assert.match(page.url(),/login/);
  assert.deepEqual(errors,[]);
  timings.sort((a,b)=>a-b);
  console.log("queries",calls,"navigations",timings.length,"DOMContentLoaded local median ms",timings[Math.floor(timings.length/2)]);
} catch(error) { console.error(new URL(page.url()).pathname,error.message); process.exitCode=1; } finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  storage.close();
  await app.close();
  await db.close();
}
