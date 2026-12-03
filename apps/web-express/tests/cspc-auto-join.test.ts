import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTenantDb,SCHOOL_A,STUDENT,ADMIN_A} from './support/tenant-db';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

test('CSPC callback joins once and falls back on every join failure', async()=>{
 const source=readFileSync(path.join(__dirname,'../public/js/auth-callback.js'),'utf8');
 for(const mode of ['success','non-ok','json','redirect','reject','timeout','no-intent']){
  let ready:any, timer:any, requests=0; const navigation:string[]=[];
  const nodes:any={}; const node=(id:string)=>nodes[id] ||= {dataset:{},addEventListener(){},focus(){}};
  const storage=new Map(mode==='no-intent'?[]:[['sf-cspc-auth','1']]);
  const window:any={location:{pathname:'/auth/callback',search:'?code=synthetic',hash:''},_sb:{auth:{exchangeCodeForSession:async()=>({data:{session:{user:{id:'synthetic'}}}})}},sfSyncSession:async()=>{},sfAuthNavigate:(p:string)=>navigation.push(p)};
  runInNewContext(source,{window,URLSearchParams,AbortController,history:{replaceState(){}},
   document:{addEventListener:(_e:string,fn:any)=>ready=fn,getElementById:node,querySelector:node},
   sessionStorage:{getItem:(k:string)=>storage.get(k),removeItem:(k:string)=>storage.delete(k)},
   setTimeout:(fn:any,ms:number)=>{if(ms===15000)timer=fn;return ms;},clearTimeout(){},
   fetch:async(url:string,options:any)=>{
    requests++; assert.equal(url,'/schools/join/cspc');assert.equal(options.method,'POST');assert.equal(options.credentials,'same-origin');
    assert.equal(storage.has('sf-cspc-auth'),false);
    if(mode==='reject')throw Error('offline');
    if(mode==='timeout')return new Promise((_resolve,reject)=>{options.signal.addEventListener('abort',()=>reject(Error('aborted')));queueMicrotask(()=>timer());});
    return {ok:mode!=='non-ok',json:async()=>{if(mode==='json')throw Error('invalid JSON');return {redirect:mode==='redirect'?'/account/home':'/s/cspc/'};}};
   }});
  await ready();
  assert.equal(requests,mode==='no-intent'?0:1);
  assert.equal(navigation.length,1);
  assert.ok(mode==='success'?navigation[0]==='/s/cspc/':navigation[0].startsWith('/account/home?'));
  assert.notEqual(node('auth-callback-title').textContent,'Sign-in could not be completed');
 }
});


test('CSPC route guards and student redirect',async()=>{
 const source=readFileSync(path.join(__dirname,'../src/routes/schools.ts'),'utf8');
 const authorization=readFileSync(path.join(__dirname,'../src/lib/school-authorization.ts'),'utf8');
 const load=(source:string,require:any)=>{const exports:any={};runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports,require});return exports;};
 async function request(o:any={}){
  const calls:any[]=[];let handler:any;let budgetRan=false;
  const sharedJoinBudget=(_req:any,_res:any,next:any)=>{budgetRan=true;next();};
  const router={use(){},get(){},post(url:string,...fns:any[]){if(url==='/schools/join/cspc'){assert.equal(fns.length,2);assert.equal(fns[0],sharedJoinBudget);handler=(req:any,res:any,next:any)=>fns[0](req,res,()=>fns[1](req,res,next));}}};
  const query:any={select(){return this;},eq(...args:any[]){calls.push(args);return this;},not(...args:any[]){calls.push(args);return this;},async maybeSingle(){return {data:o.missing?null:{id:'domain',domain:'my.cspc.edu.ph',verification_token:'a'.repeat(64)},error:o.lookup};}};
  const database={auth:{async getUser(){return {data:{user:{id:'student',email:o.email||'synthetic@my.cspc.edu.ph',email_confirmed_at:o.unconfirmed?null:'confirmed'}}};}},from(table:string){assert.equal(table,'school_email_domains');return query;},async rpc(name:string){calls.push(['rpc',name]);return {data:{role:o.role||'student'},error:o.join};}};
  const nav={platformAuthority:async()=>!!o.operator,schoolLanding:()=>o.landing||'/s/cspc/'};
  const auth=load(authorization,(name:string)=>name==='./supabase'?{supabasePlatform:database}:name==='./navigation-context'?nav:{});
  load(source,(name:string)=>name==='../lib/shared-rate-limit'?{sharedJoinBudget}:name==='express'?{Router:()=>router}:name==='../lib/school-authorization'?auth:name==='../lib/supabase'?{supabasePlatform:database}:name==='../lib/navigation-context'?nav:name==='../lib/school-domains'?{schoolDomainProofPresent:async()=>!o.proof}:{});
  const res:any={code:200,locals:{},status(code:number){this.code=code;return this;}};
  await new Promise<void>((resolve,reject)=>{
   res.json=(body:any)=>{res.body=body;res.format='json';resolve();};
   res.render=()=>{res.format='html';resolve();};
   handler({session:o.anonymous?{}:{user:{id:'student'}}},res,reject);
  });
  assert.equal(budgetRan,true);
  return {res,calls};
 }
 for(const o of [{anonymous:true},{unconfirmed:true},{operator:true},...['x@evilmy.cspc.edu.ph','x@my.cspc.edu.ph.evil.test','x@sub.my.cspc.edu.ph','a@my.cspc.edu.ph@evil.test'].map(email=>({email}))]){
  const {res,calls}=await request(o);assert.equal(res.code,'anonymous' in o?401:403);assert.equal(calls.length,0);
 }
 for(const [o,status] of [[{lookup:true},503],[{missing:true},409],[{proof:true},409],[{join:true},409]] as const){
  const {res,calls}=await request(o);assert.equal(res.code,status);assert.equal(res.format,'json');
  if(!('join' in o))assert.equal(calls.some(c=>c[0]==='rpc'),false);
 }
 const {res,calls}=await request({email:'synthetic@MY.CSPC.EDU.PH'});
 assert.equal(res.code,200);assert.equal(res.body.redirect,'/s/cspc/');
 for(const filter of [['domain','my.cspc.edu.ph'],['join_enabled',true],['verified_at','is',null]])assert.ok(calls.some(c=>JSON.stringify(c)===JSON.stringify(filter)));
 for(const o of [{role:'admin'},{role:'moderator'},{landing:'/account/home'}]){
  const {res}=await request(o);assert.equal(res.code,200);assert.equal(res.body.redirect,undefined);
 }
 assert.ok(!source.includes("'/schools/join/:"));
});


test('CSPC real migrations reuse students, preserve staff and reject revoked or unverified access',async()=>{
 const db=await createTenantDb({through:'202610180003_school_enrollment_rosters.sql',seed:false});
 try{
  await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'synthetic-admin@my.cspc.edu.ph',now())",[ADMIN_A]);
  await db.query("UPDATE school_release_gate SET isolation_verified=true,verified_at=now(),verified_by=$1,verification_reference='Synthetic local CSPC join test evidence'",[ADMIN_A]);
  await db.query("INSERT INTO schools(id,slug,name,status) VALUES($1,'cspc','Synthetic CSPC','pending')",[SCHOOL_A]);
  await db.query("INSERT INTO school_memberships(school_id,user_id,role) VALUES($1,$2,'admin')",[SCHOOL_A,ADMIN_A]);
  await db.query("INSERT INTO school_settings(school_id,updated_by,approved_at) VALUES($1,$2,now()) ON CONFLICT(school_id) DO UPDATE SET approved_at=now()",[SCHOOL_A,ADMIN_A]);
  await db.query("UPDATE schools SET status='active' WHERE id=$1",[SCHOOL_A]);
  const domain=(await db.query<{id:string}>("INSERT INTO school_email_domains(school_id,domain,verification_token,verified_at,join_enabled) VALUES($1,'my.cspc.edu.ph',repeat('a',64),now(),true) RETURNING id",[SCHOOL_A])).rows[0].id;
  const STUDENT='10000000-0000-4000-8000-00000000c001';
  const unconfirmed='10000000-0000-4000-8000-00000000c002';
  const lookalike='10000000-0000-4000-8000-00000000c003';
  await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'synthetic-student@my.cspc.edu.ph',now()),($2,'synthetic-unconfirmed@my.cspc.edu.ph',NULL),($3,'synthetic@my.cspc.edu.ph.evil.test',now())",[STUDENT,unconfirmed,lookalike]);
  const join=async(actor=STUDENT)=>(await db.query<{result:any}>("SELECT join_school_by_email_domain($1,$2) result",[actor,domain])).rows[0].result;
  assert.equal((await join()).role,'student');
  assert.equal((await join()).role,'student');
  assert.deepEqual((await db.query("SELECT role,status FROM school_memberships WHERE school_id=$1 AND user_id=$2",[SCHOOL_A,STUDENT])).rows,[{role:'student',status:'active'}]);
  await db.query("UPDATE school_memberships SET status='revoked' WHERE school_id=$1 AND user_id=$2",[SCHOOL_A,STUDENT]);
  await assert.rejects(join());
  assert.equal((await db.query<{status:string}>("SELECT status FROM school_memberships WHERE school_id=$1 AND user_id=$2",[SCHOOL_A,STUDENT])).rows[0].status,'revoked');
  await assert.rejects(join(unconfirmed));
  await assert.rejects(join(lookalike));
  assert.equal((await db.query("SELECT user_id FROM school_memberships WHERE school_id=$1 AND user_id IN ($2,$3)",[SCHOOL_A,unconfirmed,lookalike])).rows.length,0);
  await db.query("UPDATE auth.users SET email='synthetic-admin@my.cspc.edu.ph',email_confirmed_at=now() WHERE id=$1",[ADMIN_A]);
  const before=(await db.query("SELECT * FROM school_memberships WHERE school_id=$1 AND user_id=$2",[SCHOOL_A,ADMIN_A])).rows;
  assert.equal((await join(ADMIN_A)).role,'admin');
  assert.deepEqual((await db.query("SELECT * FROM school_memberships WHERE school_id=$1 AND user_id=$2",[SCHOOL_A,ADMIN_A])).rows,before);
 }finally{await db.close();}
});
