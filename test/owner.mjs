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

// --- no public default login: owner key sets first credentials ---
{
 const envD={...env}; delete envD.OWNER_USER; delete envD.OWNER_PASS_HASH;
 const postD=(path,body,headers={})=>worker.fetch(new Request(base+path,{method:"POST",
  headers:Object.assign({"Content-Type":"application/json",Origin:base,"CF-Connecting-IP":"5.6.7.8"},headers),
  body:JSON.stringify(body)}),envD);
 let r=await postD("/api/owner/login",{username:"admin",password:"wrong"});
 check("default wrong password 403",r.status===403&&!r.headers.get("set-cookie"));
 r=await postD("/api/owner/login",{username:"root",password:"khras"});
 check("default wrong user 403",r.status===403);
 r=await postD("/api/owner/login",{username:"admin",password:"khras"});
 check("public default login rejected, no cookie",r.status===403&&!r.headers.get("set-cookie"));
 r=await postD("/api/owner/login",{ownerKey});
 const d0=await r.clone().json(); const ck=(r.headers.get("set-cookie")||"").split(";")[0];
 check("owner-key first login mustChange",r.status===200&&d0.mustChange===true&&!!ck);
 const st=await worker.fetch(new Request(base+"/api/owner/status?room=ABCDEFGHIJ",{headers:{Cookie:ck}}),envD);
 const sd=await st.json();
 check("first-login status minimal only",sd.ok&&sd.mustChange===true&&!("usage" in sd)&&!("storedToken" in sd)&&!("room" in sd));
 const delBefore=deleted.length;
 r=await postD("/api/owner/delete-room",{room:"ABCDEFGHIJ"},{Cookie:ck});
 check("change-only session cannot delete room",r.status===401);
 r=await postD("/api/owner/update",{},{Cookie:ck});
 check("change-only session cannot update",r.status===401);
 r=await postD("/api/owner/revoke-token",{},{Cookie:ck});
 check("change-only session cannot revoke token",r.status===401);
 check("no room deleted by change-only session",deleted.length===delBefore);
 // weak / default-as-new rejected
 r=await postD("/api/owner/password",{username:"admin",password:"khras"},{Cookie:ck});
 check("cannot set public old password",r.status===400);
 // proper change clears flag
 const realFetch=globalThis.fetch;let calls=[];
 globalThis.fetch=async(url,o={})=>{calls.push({url:String(url),body:o.body});return Response.json({success:true,result:{}});};
 r=await postD("/api/owner/password",{username:"morteza",password:"brand-new-pass"},{Cookie:ck});
 const names=calls.map(c=>JSON.parse(c.body).name);
 const flag=calls.map(c=>JSON.parse(c.body)).find(x=>x.name==="OWNER_MUST_CHANGE");
 check("forced change stores creds + clears flag",r.status===200&&names.includes("OWNER_USER")&&names.includes("OWNER_PASS_HASH")&&flag&&flag.text==="0");
 globalThis.fetch=realFetch;
}
// public old password does NOT work once real creds exist
{const r=await post("/api/owner/login",{username:"admin",password:"khras"});
 check("public old password rejected when creds set",r.status===403);}
// legacy stored public password + MUST_CHANGE=1 is dead after update
{
 const salt2="22".repeat(16);
 const h2=crypto.pbkdf2Sync("khras",Buffer.from(salt2,"hex"),100000,32,"sha256").toString("hex");
 const envM={...env,OWNER_USER:"admin",OWNER_PASS_HASH:salt2+":"+h2,OWNER_MUST_CHANGE:"1"};
 const r=await worker.fetch(new Request(base+"/api/owner/login",{method:"POST",
  headers:{"Content-Type":"application/json",Origin:base,"CF-Connecting-IP":"9.9.9.9"},
  body:JSON.stringify({username:"admin",password:"khras"})}),envM);
 check("legacy stored public password rejected",r.status===403&&!r.headers.get("set-cookie"));
 const r2=await worker.fetch(new Request(base+"/api/owner/login",{method:"POST",
  headers:{"Content-Type":"application/json",Origin:base,"CF-Connecting-IP":"9.9.9.10"},
  body:JSON.stringify({ownerKey})}),envM);
 const d=await r2.clone().json(); const ck=(r2.headers.get("set-cookie")||"").split(";")[0];
 check("legacy owner-key recovery mustChange",r2.status===200&&d.mustChange===true&&!!ck);
 const st=await worker.fetch(new Request(base+"/api/owner/status",{headers:{Cookie:ck}}),envM);
 const sd=await st.json();
 check("legacy recovery status minimal",sd.mustChange===true&&!("usage" in sd));
}
check("setup page explains random initial password fa/en, no public default",src.includes("initialPassword")&&src.includes("random initial password")&&!src.includes("admin / khras"));

// forced change works with NO stored token (creds persist in owner DO)
{
 let stored=null;
 const envN={SFU_APP_ID:"x",SFU_APP_SECRET:"y",OWNER_KEY_HASH:ownerHash,
  ROOMS:{idFromName:n=>n,get:name=>({fetch:async(url,o={})=>{
   const u=new URL(url);
   if(u.pathname==="/rate")return Response.json({ok:true});
   if(u.pathname==="/owner-creds"&&o.method==="POST"){stored=JSON.parse(o.body);return Response.json({ok:true});}
   if(u.pathname==="/owner-creds")return Response.json({ok:true,creds:stored});
   return Response.json({ok:true});}})}};
 const postN=(path,body,headers={})=>worker.fetch(new Request(base+path,{method:"POST",
  headers:Object.assign({"Content-Type":"application/json",Origin:base,"CF-Connecting-IP":"3.3.3.3"},headers),
  body:JSON.stringify(body)}),envN);
 let r=await postN("/api/owner/login",{username:"admin",password:"khras"});
 check("no-token public default rejected",r.status===403);
 r=await postN("/api/owner/login",{ownerKey});
 const ck=(r.headers.get("set-cookie")||"").split(";")[0];
 check("no-token owner-key first login",r.status===200);
 r=await postN("/api/owner/password",{username:"newowner",password:"fresh-pass-123"},{Cookie:ck});
 check("no-token forced change succeeds via DO",r.status===200&&stored&&stored.user==="newowner"&&!stored.passHash.includes("fresh"));
 r=await postN("/api/owner/login",{username:"admin",password:"khras"});
 check("public old password dead after DO change",r.status===403);
 r=await postN("/api/owner/login",{username:"newowner",password:"fresh-pass-123"});
 const d=await r.clone().json();
 check("new creds login full",r.status===200&&d.mustChange===false);
}
console.log(`owner: ${passed}/${passed+failed}`); if(failed)process.exit(1);
