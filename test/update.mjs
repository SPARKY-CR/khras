// تست آپدیت داخل ورکر: صفحه، بررسی نسخه، دیپلوی با حفظ secretها.
import fs from "node:fs";
import worker from "../src/worker.js";
let passed=0,failed=0;
const check=(n,ok)=>{console.log((ok?"PASS ":"FAIL ")+n);ok?passed++:failed++;};
const src=fs.readFileSync(new URL("../src/worker.js",import.meta.url),"utf8");
check("update code never logs",!/handleUpdate[\s\S]*?console\./.test(src.slice(src.indexOf("async function handleUpdate"),src.indexOf("const SETUP_HEADERS"))));
check("visible update entry in settings + host More fa/en",src.includes('id="settingsUpdateBtn"')&&src.includes('id="moreUpdateBtn"')&&src.includes('href="/update"')&&src.includes('updateKhras: "آپدیت خراس"')&&src.includes('updateKhras: "Update Khras"')&&src.includes('$("moreUpdateBtn").hidden = !isHost'));
check("fixed source url",src.includes("https://raw.githubusercontent.com/SPARKY-CR/khras/main/src/worker.js"));
const ACC="a".repeat(32);
const env={SFU_APP_ID:"x",SFU_APP_SECRET:"y",ROOMS:{idFromName:n=>n,get:()=>({fetch:async()=>Response.json({ok:true})})}};
const realFetch=globalThis.fetch;let calls=[];
function mock(latestVersion,opts={}){calls=[];globalThis.fetch=async(url,o={})=>{
 const u=new URL(url);calls.push({method:o.method||"GET",host:u.host,path:u.pathname,body:o.body,auth:(o.headers||{}).Authorization||""});
 if(u.host==="raw.githubusercontent.com"){
   if(opts.sourceFail)return new Response("no",{status:404});
   const newer=src.replace(/const KHRAS_VERSION = \d+;/,"const KHRAS_VERSION = "+latestVersion+";");
   return new Response(newer,{status:200});
 }
 const ok=r=>Response.json({success:true,result:r});
 if(u.pathname.endsWith("/accounts"))return ok([{id:ACC}]);
 if(u.pathname.endsWith("/secrets")&&o.method==="PUT")return ok({name:"x"});
 if(/\/secrets\/[A-Z_]+$/.test(u.pathname)&&o.method==="DELETE")return ok({});
 if(/\/workers\/scripts\/[^/]+$/.test(u.pathname)&&(o.method||"GET")==="GET")return ok({id:"khras-test"});
 if(/\/workers\/scripts\/[^/]+$/.test(u.pathname)&&o.method==="PUT")
   return opts.putFail?Response.json({success:false},{status:403}):ok({id:"khras-test"});
 return Response.json({success:false},{status:404});};}
const TOKEN="tok_"+"x".repeat(36);
const req=(body,headers={})=>new Request("https://khras-test.sub.workers.dev/api/update",{method:"POST",
 headers:Object.assign({"Content-Type":"application/json",Origin:"https://khras-test.sub.workers.dev","CF-Connecting-IP":"1.2.3.4"},headers),
 body:JSON.stringify(body)});
// صفحه آپدیت
{const r=await worker.fetch(new Request("https://khras-test.sub.workers.dev/update"),env);
 const h=await r.text();
 check("update page fa/en + version + token link",r.status===200&&h.includes("آپدیت")&&h.includes("Update")&&h.includes("permissionGroupKeys")&&h.includes('value="khras-test"'));}
// بررسی نسخه
{mock(9999999999);const r=await worker.fetch(new Request("https://khras-test.sub.workers.dev/api/update/check",{headers:{"CF-Connecting-IP":"1.2.3.4"}}),env);
 const d=await r.json();check("check sees newer",d.ok&&d.updateAvailable&&d.latest===9999999999);}
// آپدیت موفق + حفظ secret
{mock(9999999999);const r=await worker.fetch(req({token:TOKEN,name:"khras-test"}),env);
 const d=await r.json();const put=calls.find(c=>c.method==="PUT");
 let meta=null,code="";
 if(put&&put.body instanceof FormData){meta=JSON.parse(await put.body.get("metadata").text());code=await put.body.get("worker.js").text();}
 check("update deploys newer",r.status===200&&d.ok&&d.latest===9999999999);
 check("keep_bindings secret_text + DO binding",!!meta&&meta.keep_bindings.includes("secret_text")&&meta.bindings[0].class_name==="CallRoom"&&meta.compatibility_date==="2026-12-01");
 check("uploaded code is fetched source",code.includes("KHRAS_VERSION = 9999999999"));
 check("token only to cloudflare api",calls.filter(c=>c.auth.includes(TOKEN)).every(c=>c.host==="api.cloudflare.com"));}
// هم‌نسخه: دیپلوی نمی‌شود
{const cur=Number(/const KHRAS_VERSION = (\d+);/.exec(src)[1]);mock(cur);
 const r=await worker.fetch(req({token:TOKEN,name:"khras-test"}),env);const d=await r.json();
 check("up-to-date first time sets owner key, no script deploy",d.ok&&d.upToDate&&d.ownerKey&&d.ownerKey.startsWith("khras-owner-")&&!calls.some(c=>c.method==="PUT"&&c.path.endsWith("/khras-test")));
 const stored=calls.filter(c=>c.path.endsWith("/secrets")).map(c=>JSON.parse(c.body).name);
 check("existing install first update stores token+account",stored.includes("CF_API_TOKEN")&&stored.includes("CF_ACCOUNT_ID")&&d.storedToken);}
// مبدأ غلط و نام ناهماهنگ
{mock(9999999999);const r=await worker.fetch(req({token:TOKEN,name:"khras-test"},{Origin:"https://evil.example"}),env);
 check("bad origin rejected",r.status===403);}
{mock(9999999999);const r=await worker.fetch(req({token:TOKEN,name:"other"}),env);
 check("name mismatch rejected",r.status===400&&!calls.some(c=>c.method==="PUT"));}
// منبع خراب
{mock(9999999999,{sourceFail:true});const r=await worker.fetch(req({token:TOKEN,name:"khras-test"}),env);
 check("source fail 502 no deploy",r.status===502&&!calls.some(c=>c.method==="PUT"));}
// کلید مالک غلط رد، درست قبول
{const crypto2=await import("node:crypto");
 const key="khras-owner-"+"A".repeat(32);
 const hash=crypto2.createHash("sha256").update("khras-owner-key:"+key).digest("hex");
 const env2=Object.assign({},env,{OWNER_KEY_HASH:hash});
 mock(9999999999);let r=await worker.fetch(req({token:TOKEN,name:"khras-test",ownerKey:"khras-owner-wrongwrongwrong"}),env2);
 check("wrong owner key rejected",r.status===403&&!calls.some(c=>c.method==="PUT"));
 mock(9999999999);r=await worker.fetch(req({token:TOKEN,name:"khras-test",ownerKey:key}),env2);
 const d=await r.json();check("right owner key updates",d.ok&&!d.ownerKey);}
// توکن ذخیره‌شده: فقط کلید مالک
{const crypto2=await import("node:crypto");
 const key="khras-owner-"+"B".repeat(32);
 const hash=crypto2.createHash("sha256").update("khras-owner-key:"+key).digest("hex");
 const env3=Object.assign({},env,{OWNER_KEY_HASH:hash,CF_API_TOKEN:TOKEN,CF_ACCOUNT_ID:ACC});
 mock(9999999999);let r=await worker.fetch(req({name:"khras-test",ownerKey:key}),env3);
 let d=await r.json();check("stored token updates with owner key only",d.ok&&calls.some(c=>c.method==="PUT"&&c.path.endsWith("/khras-test"))&&calls.filter(c=>c.auth.includes(TOKEN)).every(c=>c.host==="api.cloudflare.com"));
 mock(9999999999);r=await worker.fetch(req({name:"khras-test",ownerKey:"khras-owner-wrongwrongwrong"}),env3);
 check("stored token + wrong owner key rejected, no deploy",r.status===403&&!calls.some(c=>c.method==="PUT"));
 mock(9999999999);r=await worker.fetch(req({name:"khras-test"}),env3);
 check("stored token + no owner key rejected",r.status===403&&!calls.some(c=>c.method==="PUT"));
 // حذف توکن ذخیره‌شده
 const revoke=(body)=>new Request("https://khras-test.sub.workers.dev/api/update/revoke",{method:"POST",
  headers:{"Content-Type":"application/json",Origin:"https://khras-test.sub.workers.dev","CF-Connecting-IP":"1.2.3.4"},
  body:JSON.stringify(body)});
 mock(9999999999);r=await worker.fetch(revoke({name:"khras-test",ownerKey:"khras-owner-wrongwrongwrong"}),env3);
 check("revoke wrong owner key rejected",r.status===403&&!calls.some(c=>c.method==="DELETE"));
 mock(9999999999);r=await worker.fetch(revoke({name:"khras-test",ownerKey:key}),env3);
 d=await r.json();const dels=calls.filter(c=>c.method==="DELETE").map(c=>c.path);
 check("revoke deletes stored token+account secrets",d.ok&&dels.some(x=>x.endsWith("/secrets/CF_API_TOKEN"))&&dels.some(x=>x.endsWith("/secrets/CF_ACCOUNT_ID")));
 check("update page has revoke button fa/en",src.includes('id="revoke"')&&src.includes("حذف توکن ذخیره‌شده")&&src.includes("Delete stored token"));}
globalThis.fetch=realFetch;
console.log(`update: ${passed}/${passed+failed}`);
if(failed)process.exit(1);
