import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'../../..');
const bin='D:/AI-Workspace/tools/pg17/pgsql/bin';
const port='54339';
const dir=await mkdtemp(path.join(os.tmpdir(),'kmo-queue-wrappers-'));
const psql=path.join(bin,'psql.exe'), initdb=path.join(bin,'initdb.exe'), pgctl=path.join(bin,'pg_ctl.exe');
const passed=[],failed=[],mutations=[]; let started=false;
function run(file,args,{input,ok=true,stdio,timeout=30000}={}) { const r=spawnSync(file,args,{input,encoding:'utf8',windowsHide:true,stdio,timeout,maxBuffer:4e6}); const out=(r.stdout||'')+(r.stderr||''); if(r.error|| (ok&&r.status!==0)) throw new Error(`${path.basename(file)} failed: ${out}`); return {status:r.status,out}; }
const args=(user='cluster_admin',extra=[])=>['-X','-h','127.0.0.1','-p',port,'-U',user,'-d','postgres','-v','ON_ERROR_STOP=1',...extra];
function sql(q){return run(psql,args('cluster_admin',['-At','-c',q])).out.trim();}
function fileSql(file,user='migrator'){return run(psql,args(user,['--single-transaction','-f',file])).out;}
function role(role,q){return run(psql,args(role,['-At','-v','VERBOSITY=verbose','-c',q]),{ok:false});}
function shapeCall(roleName,q){return role(roleName,`WITH result AS (${q} AS j) SELECT ((SELECT count(*) FROM jsonb_object_keys(j))=4 AND j ?& ARRAY['ok','code','message','data'] AND jsonb_typeof(j->'ok')='boolean' AND jsonb_typeof(j->'code')='string' AND jsonb_typeof(j->'message')='string' AND jsonb_typeof(j->'data') IN ('null','object','array'))::text FROM result;`);}
function record(name,ok,detail=''){(ok?passed:failed).push(name);console.log(`${ok?'PASS':'FAIL'} ${name}${detail?` — ${detail}`:''}`);}
function quote(s){return `'${s.replaceAll("'","''")}'`;}
function mutate(label,mutant,probe){
  return async()=>{
    const f=path.join(dir,`mutation-${mutations.length}.sql`); await writeFile(f,mutant,'utf8'); fileSql(path.join(repo,'supabase/rollback/20261201140000_kmo_ai_queue_wrappers.down.sql')); fileSql(f);
    const caught=probe(); mutations.push({label,caught}); record(`mutation detected: ${label}`,caught);
  };
}
try {
  run(initdb,['-D',dir,'-U','cluster_admin','--auth-local=trust','--auth-host=trust','--encoding=UTF8','--no-instructions'],{timeout:120000});
  const start=run(pgctl,['-D',dir,'-l',path.join(dir,'pg.log'),'-o',`-h 127.0.0.1 -p ${port} -c listen_addresses=127.0.0.1`,'-w','start'],{ok:false,stdio:'ignore'});
  if(start.status!==0) throw new Error(`PostgreSQL startup failed: ${start.out}\n${await readFile(path.join(dir,'pg.log'),'utf8').catch(()=>'(no postgres log)')}`); started=true;
  const version=sql('SHOW server_version'); if(!version.startsWith('17.')) throw new Error(`PostgreSQL 17 required, got ${version}`);
  console.log(`PostgreSQL ${version}; KMO_ROLE_LAYOUT=${process.env.KMO_ROLE_LAYOUT||'A'}; loopback only`);
  sql("CREATE ROLE postgres LOGIN NOSUPERUSER CREATEDB CREATEROLE NOREPLICATION BYPASSRLS; CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS; CREATE ROLE service_role LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS; CREATE ROLE public_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE; GRANT postgres TO migrator; GRANT CREATE ON DATABASE postgres TO postgres; GRANT USAGE,CREATE ON SCHEMA public TO postgres;");
  const layout=process.env.KMO_ROLE_LAYOUT||'A'; if(layout==='A') sql('ALTER DATABASE postgres OWNER TO migrator'); else if(layout==='B') sql('ALTER SCHEMA public OWNER TO migrator'); else throw new Error('This focused runner supports layout A or B');
  fileSql(path.join(here,'setup.sql'));
  if(layout==='A') sql('ALTER TABLE public.audit_logs OWNER TO supabase_admin');
  sql('ALTER TABLE public.orders ADD COLUMN production_days integer; ALTER TABLE public.production_allocations ADD COLUMN order_id uuid REFERENCES public.orders(id) ON DELETE RESTRICT');
  const schedule=await readFile(path.join(repo,'supabase/schedule_rpc.sql'),'utf8');
  const today=schedule.match(/create or replace function public\.kmo_today\(\)[\s\S]*?\$\$;/i)?.[0]; if(!today) throw new Error('Could not extract public.kmo_today from source');
  const todayFile=path.join(dir,'kmo_today.sql'); await writeFile(todayFile,today,'utf8'); fileSql(todayFile);
  fileSql(path.join(repo,'supabase/migrations/20260815170000_queue_density_rpc.sql'));
  fileSql(path.join(repo,'supabase/migrations/20261201130000_kmo_ai_roles.sql'));
  const t3=run('git',['-C',repo,'show','f428ca88:supabase/migrations/20261201120000_kmo_queue_propose_place.sql']).out;
  const t3File=path.join(dir,'t3-queue-source.sql'); await writeFile(t3File,t3,'utf8'); fileSql(t3File);
  // Supabase applies this source as postgres; align fixture ownership so its SECURITY DEFINER calls retain the source migration's owner ACL.
  sql('ALTER TABLE public.kmo_queue_unit_table OWNER TO postgres; ALTER TABLE public.kmo_queue_config OWNER TO postgres; ALTER TABLE public.kmo_queue_placements OWNER TO postgres');
  sql('ALTER FUNCTION public.kmo_queue_units(jsonb) OWNER TO postgres; ALTER FUNCTION public.kmo_queue_check_day(date,numeric,text,date,uuid) OWNER TO postgres; ALTER FUNCTION public.kmo_queue_propose(jsonb,text,date,date,uuid) OWNER TO postgres; ALTER FUNCTION public.kmo_queue_place(uuid,jsonb,date,text,text,jsonb) OWNER TO postgres');
  const wrappers=await readFile(path.join(repo,'supabase/migrations/20261201140000_kmo_ai_queue_wrappers.sql'),'utf8');
  fileSql(path.join(repo,'supabase/migrations/20261201140000_kmo_ai_queue_wrappers.sql'));
  record('both wrappers pin search_path to pg_catalog,public,pg_temp',sql("SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='kmo_ai' AND p.proname IN ('kmo_queue_propose','kmo_queue_place') AND p.proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp']")==='2');
  const items="'[ {\"type\":\"cashbar\",\"qty\":1} ]'::jsonb";
  const proposal=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'queue-test');`);
  const proposalShape=shapeCall('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'queue-shape-test')`);
  const proposalOk=proposal.status===0&&proposal.out.includes('"code": "OK"')&&proposal.out.includes('"data": {')&&proposal.out.includes('"suggestions"')&&proposalShape.status===0&&proposalShape.out.trim()==='true';
  const proposalAudit=sql("SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_propose' AND actor_id='kmo_assistant' AND metadata->>'actor_claimed'='queue-test' AND metadata->>'outcome'='ok' AND metadata->>'code'='OK'");
  record('kmo_assistant proposes through wrapper with audit',proposalOk&&proposalAudit==='1',`call=${proposal.status}, audit=${proposalAudit}, ${proposal.out.trim()}`);
  const orderId=sql("SELECT gen_random_uuid()::text");
  sql(`INSERT INTO public.orders(id,customer_name,items,due_date,status,priority,channel,order_id) VALUES('${orderId}','queue wrapper test','[]',current_date+20,'pending','normal','customer','QUEUE-WRAPPER')`);
  const placed=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${orderId}'::uuid,${items},current_date+1,'Owner','confirmed via test','[]'::jsonb,'queue-test');`);
  const shapeOrderId=sql("SELECT gen_random_uuid()::text");
  sql(`INSERT INTO public.orders(id,customer_name,items,due_date,status,priority,channel,order_id) VALUES('${shapeOrderId}','queue shape test','[]',current_date+20,'pending','normal','customer','QUEUE-SHAPE')`);
  const placedShape=shapeCall('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${shapeOrderId}'::uuid,${items},current_date+1,'Owner','confirmed via shape test','[]'::jsonb,'place-shape-test')`);
  const placeAudit=sql(`SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_place' AND entity_id=${quote(orderId)} AND actor_id='kmo_assistant' AND metadata->>'actor_claimed'='queue-test' AND metadata->>'outcome'='ok' AND metadata->>'code'='OK'`);
  const placeBefore=sql(`SELECT (before->>'id'=${quote(orderId)})::text FROM public.audit_logs WHERE action='kmo_queue_place' AND entity_id=${quote(orderId)} AND metadata->>'actor_claimed'='queue-test'`);
  record('kmo_assistant places through wrapper with before snapshot and audit',placed.status===0&&placed.out.includes('"code": "OK"')&&placed.out.includes('"data": {')&&placed.out.includes(orderId)&&placedShape.status===0&&placedShape.out.trim()==='true'&&placeAudit==='1'&&placeBefore==='true',`call=${placed.status}, shape=${placedShape.out.trim()}, audit=${placeAudit}, before=${placeBefore}, ${placed.out.trim()}`);
  const missingActor=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,NULL);`);
  const missingShape=shapeCall('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,NULL)`);
  const missingActorAudit=sql("SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_propose' AND metadata->>'actor_claimed'='kmo_assistant:actor_missing' AND metadata->>'outcome'='rejected' AND metadata->>'code'='KMO_AI_ACTOR_REQUIRED'");
  record('missing actor returns four-key denial and persists rejected audit',missingActor.status===0&&missingActor.out.includes('KMO_AI_ACTOR_REQUIRED')&&missingShape.status===0&&missingShape.out.trim()==='true'&&missingActorAudit==='2',`shape=${missingShape.out.trim()}, audit=${missingActorAudit}, ${missingActor.out.trim()}`);
  const longActor='x'.repeat(201);
  const invalidActor=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${orderId}'::uuid,${items},current_date+2,'Owner','invalid actor test','[]'::jsonb,${quote(longActor)});`);
  const invalidShape=shapeCall('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${orderId}'::uuid,${items},current_date+2,'Owner','invalid actor test','[]'::jsonb,${quote(longActor)})`);
  const invalidActorAudit=sql(`SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_place' AND entity_id=${quote(orderId)} AND metadata->>'actor_claimed'='kmo_assistant:actor_invalid' AND metadata->>'outcome'='rejected' AND metadata->>'code'='KMO_AI_ACTOR_INVALID'`);
  record('invalid actor returns four-key denial and persists rejected audit',invalidActor.status===0&&invalidActor.out.includes('KMO_AI_ACTOR_INVALID')&&invalidShape.status===0&&invalidShape.out.trim()==='true'&&invalidActorAudit==='2',`shape=${invalidShape.out.trim()}, audit=${invalidActorAudit}, ${invalidActor.out.trim()}`);
  const errorOrderId=sql("SELECT gen_random_uuid()::text");
  sql(`INSERT INTO public.orders(id,customer_name,items,due_date,status,priority,channel,order_id) VALUES('${errorOrderId}','queue error test','[]',current_date+20,'pending','normal','customer','QUEUE-ERROR')`);
  const t3Error=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${errorOrderId}'::uuid,${items},current_date+1,'Owner','','[]'::jsonb,'queue-error-test');`);
  const errorShape=shapeCall('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${errorOrderId}'::uuid,${items},current_date+1,'Owner','','[]'::jsonb,'queue-error-shape-test')`);
  const t3ErrorAudit=sql(`SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_place' AND entity_id=${quote(errorOrderId)} AND metadata->>'actor_claimed'='queue-error-test' AND metadata->>'outcome'='error' AND metadata->>'code'='P0001' AND after->>'code'='P0001'`);
  const noPlacement=sql(`SELECT count(*) FROM public.kmo_queue_placements WHERE order_id=${quote(errorOrderId)}::uuid`);
  record('T3 exception returns four-key safe error and persists error audit',t3Error.status===0&&t3Error.out.includes('"code": "P0001"')&&!t3Error.out.includes('ต้องมีการยืนยันจาก Owner ก่อนลงคิว')&&errorShape.status===0&&errorShape.out.trim()==='true'&&t3ErrorAudit==='1'&&noPlacement==='0',`shape=${errorShape.out.trim()}, audit=${t3ErrorAudit}, placements=${noPlacement}, ${t3Error.out.trim()}`);
  const protectedSqlstates=['40001','40P01','57014','53200','57P01','58000'];
  for(const [index,state] of protectedSqlstates.entries()) {
    const actor=`protected-state-${state}`;
    sql(`CREATE OR REPLACE FUNCTION public.kmo_queue_propose(p_items jsonb,p_channel text,p_due date,p_from date DEFAULT NULL,p_exclude_order uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE=${quote(state)}, MESSAGE='synthetic protected error'; END $$`);
    const before=sql(`SELECT count(*) FROM public.audit_logs WHERE metadata->>'actor_claimed'=${quote(actor)}`);
    const propagated=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,${quote(actor)});`);
    const after=sql(`SELECT count(*) FROM public.audit_logs WHERE metadata->>'actor_claimed'=${quote(actor)}`);
    record(`protected SQLSTATE ${state} is re-raised without audit`,propagated.status!==0&&propagated.out.includes(state)&&before==='0'&&after==='0',propagated.out.trim());
  }
  fileSql(t3File);
  const directPropose=role('kmo_assistant',`SELECT public.kmo_queue_propose(${items},'Customer',current_date+10);`);
  const directPlace=role('kmo_assistant',`SELECT public.kmo_queue_place('${orderId}'::uuid,${items},current_date+2,'Owner','direct attempt');`);
  record('assistant cannot call public queue functions directly',directPropose.status!==0&&directPropose.out.includes('permission denied for schema public')&&directPlace.status!==0&&directPlace.out.includes('permission denied for schema public'),`propose=${directPropose.out.trim()}; place=${directPlace.out.trim()}`);
  const del=role('kmo_assistant','DELETE FROM public.kmo_queue_placements'); record('assistant cannot DELETE queue rows',del.status!==0&&del.out.includes('permission denied'));
  for(const who of ['anon','authenticated','service_role','kmo_summary_ro']) {
    const r=role(who,`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'blocked');`);
    record(`${who} cannot execute queue wrapper`,r.status!==0&&r.out.includes('permission denied'));
  }
  const auditExec=run(psql,args('cluster_admin',['-At','-f',path.join(here,'audit_exec.sql')])).out;
  record('audit_exec allowlist is green after T2/T3/wrapper apply',auditExec.includes('GREEN: NO EXTRA EXECUTE PRIVILEGE')&&!auditExec.includes('RED:'),auditExec.trim());
  const auditExecSource=await readFile(path.join(here,'audit_exec.sql'),'utf8');
  const auditExecMutant=auditExecSource.replace(/,\s*\('kmo_queue_propose\(jsonb,text,date,date,uuid,text\)'\),\s*\('kmo_queue_place\(uuid,jsonb,date,text,text,jsonb,text\)'\)/,'').replace("    ('get_upcoming_queue_density(date,integer)'),", "    ('get_upcoming_queue_density(date,integer)')");
  const auditExecMutantFile=path.join(dir,'audit-exec-mutant.sql'); await writeFile(auditExecMutantFile,auditExecMutant,'utf8');
  const mutantAuditExec=run(psql,args('cluster_admin',['-At','-f',auditExecMutantFile])).out;
  const auditAllowlistCaught=mutantAuditExec.includes('RED: EXTRA EXECUTE PRIVILEGE'); mutations.push({label:'queue wrapper signatures omitted from audit_exec allowlist',caught:auditAllowlistCaught}); record('mutation detected: queue wrapper signatures omitted from audit_exec allowlist',auditAllowlistCaught,mutantAuditExec.trim());
  fileSql(path.join(repo,'supabase/rollback/20261201140000_kmo_ai_queue_wrappers.down.sql'));
  record('rollback removes both wrapper signatures',sql("SELECT to_regprocedure('kmo_ai.kmo_queue_propose(jsonb,text,date,date,uuid,text)') IS NULL AND to_regprocedure('kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text)') IS NULL")==='t');
  // Mutation tests each rebuild T2 then execute a modified copy of the exact T3 wrapper migration.
  const cases=[
    ['REVOKE omitted',wrappers.replaceAll('REVOKE ALL ON FUNCTION kmo_ai.','-- mutation: REVOKE omitted for kmo_ai.'),()=>sql("SELECT has_function_privilege('anon','kmo_ai.kmo_queue_propose(jsonb,text,date,date,uuid,text)','EXECUTE') OR has_function_privilege('anon','kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text)','EXECUTE')")==='t'],
    ['GRANT omitted',wrappers.replaceAll('GRANT EXECUTE ON FUNCTION kmo_ai.','-- mutation: GRANT omitted for kmo_ai.'),()=>role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'mutant');`).status!==0],
    ['propose audit omitted',wrappers.replace(/  PERFORM kmo_ai\.write_audit\('kmo_queue_propose'[\s\S]*?\);/,'  NULL;'),()=>{const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'mutant');`); return call.status===0&&sql("SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_propose' AND metadata->>'actor_claimed'='mutant'")==='0';}],
    ['place audit omitted',wrappers.replace(/  PERFORM kmo_ai\.write_audit\('kmo_queue_place'[\s\S]*?\);/,'  NULL;'),()=>{const id=sql("SELECT gen_random_uuid()::text"); sql(`INSERT INTO public.orders(id,status,due_date,channel,priority,order_id) VALUES('${id}','pending',current_date+20,'customer','normal','QUEUE-MUTANT')`); const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${id}'::uuid,${items},current_date+2,'Owner','','[]'::jsonb,'mutant');`); return call.status===0&&sql("SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_place' AND metadata->>'actor_claimed'='mutant'")==='0';}],
    ['denied actor audit omitted',wrappers.replace(/  PERFORM kmo_ai\.write_audit\('kmo_queue_propose'[\s\S]*?\);/,'  NULL;'),()=>{const before=sql("SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_propose' AND metadata->>'actor_claimed'='kmo_assistant:actor_missing'"); const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,NULL);`); const after=sql("SELECT count(*) FROM public.audit_logs WHERE action='kmo_queue_propose' AND metadata->>'actor_claimed'='kmo_assistant:actor_missing'"); return call.status===0&&after===before;}],
    ['place before snapshot omitted',wrappers.replace('  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id;','  NULL;'),()=>{const id=sql("SELECT gen_random_uuid()::text"); sql(`INSERT INTO public.orders(id,status,due_date,channel,priority,order_id) VALUES('${id}','pending',current_date+20,'customer','normal','QUEUE-MUTANT')`); const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${id}'::uuid,${items},current_date+2,'Owner','mutant','[]'::jsonb,'mutant');`); return call.status===0&&sql(`SELECT (before IS NULL)::text FROM public.audit_logs WHERE action='kmo_queue_place' AND entity_id='${id}'`)==='true';}],
    ['40001 re-raise omitted',wrappers.replaceAll("IF v_sqlstate IN ('40001','40P01','57014') OR left(v_sqlstate,2) IN ('53','57','58') THEN\n        RAISE;\n      END IF;",'-- mutation: protected errors swallowed'),()=>{sql(`CREATE OR REPLACE FUNCTION public.kmo_queue_propose(p_items jsonb,p_channel text,p_due date,p_from date DEFAULT NULL,p_exclude_order uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='synthetic protected error'; END $$`); const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'mutant-40001');`); const caught=call.status===0&&call.out.includes('"code": "40001"')&&sql("SELECT count(*) FROM public.audit_logs WHERE metadata->>'actor_claimed'='mutant-40001' AND metadata->>'outcome'='error'")==='1'; fileSql(t3File); return caught;}],
    ['result contract keys omitted',wrappers.replaceAll("'code','OK','message','ดำเนินการสำเร็จ','data',v_result", "'message','ดำเนินการสำเร็จ','data',v_result"),()=>{const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'mutant-shape');`); return call.status===0&&call.out.includes('"code": "OK"')===false;}],
    ['audit outcome and code omitted',wrappers.replaceAll("jsonb_build_object('outcome',v_outcome,'code',v_code,", "jsonb_build_object("),()=>{const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose(${items},'Customer',current_date+10,NULL,NULL,'mutant-audit-contract');`); return call.status===0&&sql("SELECT count(*) FROM public.audit_logs WHERE metadata->>'actor_claimed'='mutant-audit-contract' AND metadata ? 'outcome' AND metadata ? 'code'")!=='1';}],
    ['T3 SQLSTATE omitted from result code',wrappers.replaceAll('v_code := v_sqlstate;', "v_code := 'KMO_QUEUE_OPERATION_FAILED';"),()=>{const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_propose('[]'::jsonb,'Customer',current_date+10,NULL,NULL,'mutant-sqlstate-code');`); return call.status===0&&!call.out.includes('"code": "P0001"');}],
    ['raw T3 exception message exposed',wrappers.replaceAll("'message','ไม่สามารถดำเนินการคิวได้'", "'message',SQLERRM"),()=>{const id=sql("SELECT gen_random_uuid()::text"); sql(`INSERT INTO public.orders(id,status,due_date,channel,priority,order_id) VALUES('${id}','pending',current_date+20,'customer','normal','QUEUE-MUTANT-RAW')`); const call=role('kmo_assistant',`SELECT kmo_ai.kmo_queue_place('${id}'::uuid,${items},current_date+2,'Owner','','[]'::jsonb,'mutant-raw-message');`); return call.status===0&&call.out.includes('ต้องมีการยืนยันจาก Owner ก่อนลงคิว');}]
  ];
  for(const [label,mutant,probe] of cases) {
    fileSql(path.join(repo,'supabase/migrations/20261201130000_kmo_ai_roles.sql'));
    const f=path.join(dir,`mutant-${mutations.length}.sql`); await writeFile(f,mutant,'utf8'); fileSql(f);
    const caught=probe(); mutations.push({label,caught}); record(`mutation detected: ${label}`,caught);
    fileSql(path.join(repo,'supabase/rollback/20261201140000_kmo_ai_queue_wrappers.down.sql'));
    // Keep each mutation independent; drop/recreate the T2 schema via its rollback.
    fileSql(path.join(repo,'supabase/rollback/20261201130000_kmo_ai_roles.down.sql'));
    fileSql(path.join(repo,'supabase/migrations/20261201130000_kmo_ai_roles.sql'));
  }
} catch(e) { console.error(e.stack||e); failed.push('runner exception'); }
finally { if(started) run(pgctl,['-D',dir,'-m','immediate','-w','stop'],{ok:false,stdio:'ignore'}); await rm(dir,{recursive:true,force:true}); }
const summary=`passed=${passed.length} failed=${failed.length} mutation_red=${mutations.filter(x=>x.caught).length}/${mutations.length}`;
console.log(`SUMMARY ${summary}`);
if(process.env.KMO_QUEUE_REPORT_PATH) await writeFile(process.env.KMO_QUEUE_REPORT_PATH,`# KMO queue wrapper tests\n\n- ${summary}\n- PostgreSQL 17, loopback disposable cluster\n- Source fixture: actual T3 migration at f428ca88 and T2 roles migration\n\n## Cases\n\n${[...passed.map(x=>`- PASS ${x}`),...failed.map(x=>`- FAIL ${x}`),...mutations.map(x=>`- MUTATION ${x.caught?'RED':'MISSED'} ${x.label}`)].join('\n')}\n`,'utf8');
if(failed.length||mutations.length!==12||mutations.some(m=>!m.caught)) process.exitCode=1;
