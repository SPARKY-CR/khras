import fs from "node:fs"; import crypto from "node:crypto";
import worker from "../src/worker.js";
let passed=0,failed=0; const check=(n,ok)=>{console.log((ok?"PASS ":"FAIL ")+n);ok?passed++:failed++;};
const src=fs.readFileSync(new URL("../src/worker.js",import.meta.url),"utf8");
check("owner page fa/en + entry links",src.includes("پنل <span")&&src.includes("Owner</span> panel")&&src.includes('href="/owner"'));
check("setup asks username/password fa/en",src.includes('id="ownerUser"')&&src.includes("Owner panel username"));
const ACC="a".repeat(32), TOKEN="t".repeat(40);
const ownerKey="khras-owner-"+"A".repeat(32);
const ownerHash=crypto.createHash("sha256").update("khras-owner-key:"+ownerKey).digest("hex");
const salt="11".repeat(16);
const passHash=crypto.pbkdf2Sync("correct-horse",Buffer.from(salt,"hex"),100000,32,"sha256").toString("hex");
let usageMinutes=1700, deleted=[];
const env={SFU_APP_ID:"x",SFU_APP_SECRET:"y",OWNER_KEY_HASH:ownerHash,OWNER_USER:"owner1",
 OWNER_PASS_HASH:salt+":"+passHash,CF_API_TOKEN:TOKEN,CF_ACCOUNT_ID:ACC,
 ROOMS:{idFromName:n=>n,get:name=>({fetch:async(url)=>{
   const u=new URL(url);
   if(u.pathname==="/rate")return Response.json({ok:true});
   if(u.pathname==="/usage-get")return Response.json({minutes:usageMinutes});
   if(u.pathname==="/owner-room-info")return Response.json({ok:true,peers:2,pending:1,settings:{locked:true}});
   if(u.pathname==="/owner-delete-room"){deleted.push(name);return Response.json({ok:true});}
   return Response.json({ok:true});}})}};
const base="https://khras-test.sub.workers.dev";
const post=(path,body,headers={})=>worker.fetch(new Request(base+path,{method:"POST",
 headers:Object.assign({"Content-Type":"application/json",Origin:base,"CF-Connecting-IP":"1.2.3.4"},headers),
 body:JSON.stringify(body)}),env);
// page
{const r=await worker.fetch(new Request(base+"/owner"),env);const h=await r.text();
 check("owner page 200 login+recovery",r.status===200&&h.includes("نام کاربری")&&h.includes("ownerKey"));}
// unauthorized status
{const r=await worker.fetch(new Request(base+"/api/owner/status"),env);
 check("status unauthorized 401",r.status===401);}
// wrong password / wrong user
{let r=await post("/api/owner/login",{username:"owner1",password:"wrong-password"});
 check("wrong password 403 no cookie",r.status===403&&!r.headers.get("set-cookie"));
 r=await post("/api/owner/login",{username:"nobody",password:"correct-horse"});
 check("wrong username 403",r.status===403);}
// bad origin
{const r=await post("/api/owner/login",{username:"owner1",password:"correct-horse"},{Origin:"https://evil.example"});
 check("bad origin login 403",r.status===403);}
// good login cookie attrs
let cookie="";
{const r=await post("/api/owner/login",{username:"owner1",password:"correct-horse"});
 cookie=(r.headers.get("set-cookie")||"").split(";")[0];
 check("login ok httpOnly secure strict cookie",r.status===200&&/HttpOnly/.test(r.headers.get("set-cookie"))&&/Secure/.test(r.headers.get("set-cookie"))&&/SameSite=Strict/.test(r.headers.get("set-cookie")));}
// status with cookie, no secrets leaked
{const r=await worker.fetch(new Request(base+"/api/owner/status?room=ABCDEFGHIJ",{headers:{Cookie:cookie}}),env);
 const d=await r.json();const txt=JSON.stringify(d);
 check("status version/usage/token/room",d.ok&&d.version&&d.usage.percent===10&&d.storedToken&&d.room.peers===2);
 check("status leaks no secrets",!txt.includes(TOKEN)&&!txt.includes(passHash)&&!txt.includes(ownerHash));}
// forged cookie
{const bad=cookie.slice(0,-1)+(cookie.endsWith("0")?"1":"0");
 const r=await worker.fetch(new Request(base+"/api/owner/status",{headers:{Cookie:bad}}),env);
 check("forged session 401",r.status===401);}
// recovery login
{const r=await post("/api/owner/login",{ownerKey});
 check("owner key recovery login",r.status===200&&!!r.headers.get("set-cookie"));
 const r2=await post("/api/owner/login",{ownerKey:"khras-owner-wrongwrongwrong"});
 check("wrong owner key 403",r2.status===403);}
// delete room auth
{let r=await post("/api/owner/delete-room",{room:"ABCDEFGHIJ"});
 check("delete room unauthorized",r.status===401&&!deleted.length);
 r=await post("/api/owner/delete-room",{room:"ABCDEFGHIJ"},{Cookie:cookie});
 check("delete room with session",r.status===200&&deleted.includes("ABCDEFGHIJ"));
 r=await post("/api/owner/delete-room",{room:"bad"},{Cookie:cookie});
 check("delete bad room 400",r.status===400);}
// change password uses stored token, clears cookie
{const realFetch=globalThis.fetch;let calls=[];
 globalThis.fetch=async(url,o={})=>{calls.push({url:String(url),method:o.method,body:o.body,auth:(o.headers||{}).Authorization});
  return Response.json({success:true,result:{}});};
 const r=await post("/api/owner/password",{username:"newuser",password:"new-password-1"},{Cookie:cookie});
 const d=await r.json();
 const names=calls.map(c=>JSON.parse(c.body).name);
 check("change password stores user+hash secrets",d.ok&&names.includes("OWNER_USER")&&names.includes("OWNER_PASS_HASH"));
 check("password secret is pbkdf2 record not plaintext",calls.every(c=>!String(c.body).includes("new-password-1")));
 check("token only to cloudflare",calls.every(c=>c.url.startsWith("https://api.cloudflare.com/")));
 globalThis.fetch=realFetch;
 const r2=await post("/api/owner/password",{username:"x",password:"short"},{Cookie:cookie});
 check("weak password rejected",r2.status===400);}
// logout clears
{const r=await post("/api/owner/logout",{},{Cookie:cookie});
 check("logout clears cookie",/Max-Age=0/.test(r.headers.get("set-cookie")||""));}
console.log(`owner: ${passed}/${passed+failed}`); if(failed)process.exit(1);
