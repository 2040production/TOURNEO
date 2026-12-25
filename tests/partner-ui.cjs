const {chromium,webkit}=require(process.env.CORE_BROWSER),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
for(const engine of [chromium,webkit]){
 const browser=await engine.launch(engine===chromium?{channel:'msedge'}:{});
 try{
 for(const width of [320,390,1280])for(const role of ['admin','collaborator','driver']){
 const p=await browser.newPage({viewport:{width,height:820},isMobile:width<600,hasTouch:width<600});
 p.setDefaultTimeout(4000);
 const errors=[];p.on('pageerror',err=>errors.push(err.message));p.on('dialog',d=>d.accept());
 const html=fs.readFileSync(role+'.html','utf8');
 assert.ok(html.includes('js/partner-jobs.js'));
 const body=role==='admin'?html.match(/<form [^>]*id="assignForm"[\s\S]*?<\/form>/)[0]:role==='driver'?'<section><table><tbody id="driverOrders"></tbody></table></section>':'<section data-collab-view="orders"></section><section data-collab-view="stock"></section>';
 await p.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><style>select{max-width:100%}'+fs.readFileSync('css/partner-jobs.css','utf8')+'</style>'+body);
 await p.evaluate(()=>{
  window.calls=[];
  window.tourneoSupabase={from(){return {select(){return this},eq(){return this},in(){return this},order(){return {data:[{id:'p',role:'collaborator',full_name:'Test'},{id:'d',role:'driver',full_name:'D'}]}}}},
  rpc(name,args){calls.push([name,args]);return {data:{stock:[],jobs:[{id:'j',number:77,state:'assigned',mode:'own',partner:'Test',courier:'D',mine:true,amount:900,items:[],address:'Test'}]}}}};
 });
 await p.addScriptTag({path:'js/partner-jobs.js'});await p.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));
 if(role==='admin'){
 await p.selectOption('#partner-target','partner');await p.selectOption('#partner-person','p');await p.selectOption('#partner-mode','trusted');await p.selectOption('#partner-driver','d');
 await p.evaluate(()=>document.querySelector('#assignOrder').add(new Option('Test','cali29:test',true,true)));
 await p.click('[data-do=assign]');
 assert.deepEqual(await p.evaluate(()=>calls.find(x=>x[0]==='partner_assign')[1]),{p_partner:'p',p_driver:'d',p_order:null,p_cali:'test',p_mode:'trusted'});
 }else{await p.click('[data-do=accept]');assert.ok(await p.evaluate(()=>calls.some(x=>x[0]==='partner_step'&&x[1].p_step==='accept')))}
 assert.deepEqual(errors,[]);assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 console.log(engine.name(),width,role);await p.close();
 }
 }finally{await browser.close()}
}
})().catch(err=>{console.error(err);process.exit(1)});
