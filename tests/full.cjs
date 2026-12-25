exports.schema=async({run,dir,db,fs})=>{
await run(`create schema extensions;create schema vault;create schema net;create schema cron;create schema storage;
create table cron.job(jobid int,jobname text);create function cron.schedule(text,text,text) returns int language sql as $$select 1$$;
create function cron.unschedule(int) returns boolean language sql as $$select true$$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid,bucket_id text,name text);
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
create table vault.secrets(name text);insert into vault.secrets values('web_push_dispatch');create table vault.decrypted_secrets(name text,decrypted_secret text);
alter table auth.users add column email text,add column raw_user_meta_data jsonb;
create function auth.role() returns text language sql as $$select current_user::text$$;`);
for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()){
 if(/seed_|correct_|202612160002/.test(f))continue;
 let sql=fs.readFileSync(dir+f,'utf8');
 if(f.startsWith('202612130009'))sql=sql.split('\n').filter((_,i)=>i<24||i>=70).join('\n');
 if(f.startsWith('202612250001'))console.log((await db.query("select proname,md5(replace(prosrc,chr(13),'')) as fingerprint from pg_proc where pronamespace='public'::regnamespace and proname in ('admin_assign_collaborator_order','admin_get_session_profit','admin_get_net_profit','admin_get_date_profit')")).rows);
 try{await run(sql.replace(/^create extension .*;/gmi,''))}catch(e){console.error(f);throw e}
}
console.log('Schema OK');
};
exports.reports=async({a,b,k,p,db,val,login,step,run,assert,setJob})=>{
await login(a);
const day=await val("select admin_get_date_profit((now() at time zone 'Europe/Paris')::date,1)");
console.log('report',day.collaborator_cents,day.cost_cents,day.net_cents);
assert.equal(day.collaborator_cents,800);assert.equal(day.cost_cents,200);assert.equal(day.net_cents,600);
for(const fn of ['admin_get_net_profit(1)','admin_get_session_profit(false)']){
 const report=await val('select '+fn);console.log(fn,report.net_cents);
 assert.equal(report.net_cents,600);
}
await run(`reset role;insert into cali29_product_mappings(source_name_key,source_unit_key,source_name,source_unit,product_id) values('bouteille','*','Bouteille','u','${p}');
insert into cali29_confirmed_orders(id,external_reference,delivery,items,total,original_payload,workflow_status) values('${k}','TEST-123','{"adresse":"Test"}','[{"name":"Bouteille","unit":"u","unit_price":4,"quantity":1}]',4,'{}','validated')`);
await login(a);
const viaShop=()=>val(`select partner_assign('${b}',null,'own',null,'${k}')`);
setJob(await viaShop());await step('remove');await run('reset role');
assert.equal(await val("select workflow_status from cali29_confirmed_orders where external_reference='TEST-123'"),'validated');
await login(a);setJob(await viaShop());await login(b);await step('accept');await step('report');await login(a);await step('sell');
await run('reset role');assert.equal(await val("select workflow_status from cali29_confirmed_orders where external_reference='TEST-123'"),'delivered');
assert.equal(Number(await val("select count(*) from cali29_status_sync_outbox where external_reference='TEST-123' and status='completed'")),1);console.log('Sync OK');
};

