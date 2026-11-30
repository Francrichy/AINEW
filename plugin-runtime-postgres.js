import { registerPostgresConnectionRoutes } from './connections-postgres.js';
import { registerPostgresPluginPreferenceRoutes } from './plugin-preferences-postgres.js';
import { registerPostgresFleetConnectorRoutes, createPostgresFleetAgentAdapter } from './fleet-connector-postgres.js';
import { createPostgresComposio, createPostgresComposioAgentAdapter } from './composio-postgres.js';
import { createPostgresBuiltinPluginAdapter } from './builtin-plugins-postgres.js';
import { createPostgresPluginAgentAdapter } from './plugin-agent-postgres.js';

const BUILTIN_CATALOG = ['hali_ya_hewa','kiwango_fedha','habari','wikipedia','hesabu','saa_tarehe','biashara_zana','mkopo_nyumba'].map(id=>({id,kind:'builtin'}));

const CATEGORIES = [['maarufu','Maarufu'],['sme','SME'],['habari','Habari'],['biashara','Biashara ndogo'],['mali','Mali isiyohamishika'],['uzalishaji','Uzalishaji'],['watengenezaji','Watengenezaji'],['usafirishaji','Usafirishaji na Fleet'],['kilimo','Kilimo']];
const DEFAULT_CATALOG = [
 {id:'hali_ya_hewa',icon:'🌦️',name:'Hali ya hewa',desc:'Joto, mvua na utabiri wa siku 3 kwa mji wowote.',cats:['maarufu','kilimo'],kind:'builtin'},
 {id:'kiwango_fedha',icon:'💱',name:'Kiwango cha fedha',desc:'Dola, euro na TZS: badilisha fedha kwa kiwango cha sasa.',cats:['maarufu','biashara'],kind:'builtin'},
 {id:'habari',icon:'📰',name:'Habari za Kiswahili',desc:'Vichwa vya habari kutoka BBC Swahili na DW.',cats:['habari','maarufu'],kind:'builtin'},
 {id:'wikipedia',icon:'📖',name:'Wikipedia',desc:'Tafuta na fupisha makala (Kiswahili na Kiingereza).',cats:['maarufu','uzalishaji'],kind:'builtin'},
 {id:'hesabu',icon:'🧮',name:'Kikokotoo',desc:'Hesabu sahihi bila makosa ya AI.',cats:['uzalishaji','maarufu'],kind:'builtin'},
 {id:'saa_tarehe',icon:'🕒',name:'Saa na tarehe',desc:'Saa na tarehe ya sasa Tanzania.',cats:['uzalishaji'],kind:'builtin'},
 {id:'biashara_zana',icon:'🧾',name:'Zana za biashara',desc:'VAT na malipo ya mkopo kwa wafanyabiashara.',cats:['biashara'],kind:'builtin'},
 {id:'mkopo_nyumba',icon:'🏠',name:'Mkopo wa nyumba',desc:'Kokotoa malipo ya kila mwezi ya mkopo wa nyumba au kiwanja.',cats:['mali'],kind:'builtin'},
 {id:'github',icon:'🐙',name:'GitHub',desc:'Soma repo, commits, issues na tengeneza issue (kwa ruhusa yako).',cats:['watengenezaji'],kind:'connector'},
 {id:'render',icon:'🚀',name:'Render',desc:'Hali ya huduma na deploys; anzisha deploy kwa ruhusa yako.',cats:['watengenezaji'],kind:'connector'},
 {id:'mlimanifleet',icon:'🚛',name:'Mlimani Fleet Management',desc:'Unganisha akaunti ya kampuni kusoma magari, madereva, safari, mafuta, matengenezo, hesabu na ripoti.',cats:['usafirishaji','maarufu','biashara','sme'],kind:'fleet'},
 {id:'mlimani',icon:'⛰️',name:'Mlimani Business Platform',desc:'Unganisha mfumo mkuu wa Mlimani kwa taarifa za biashara na ripoti.',cats:['maarufu','biashara','uzalishaji'],kind:'platform',soon:true},
 {id:'whatsapp_biz',icon:'💬',name:'WhatsApp Business',desc:'AI inajibu wateja wako kwa Kiswahili.',cats:['biashara'],kind:'soon',soon:true},
 {id:'malipo_simu',icon:'📲',name:'Malipo ya simu',desc:'M-Pesa, Tigo Pesa, Airtel Money (Selcom/ClickPesa).',cats:['biashara'],kind:'soon',soon:true},
 {id:'mali_tz',icon:'🏡',name:'Mali Tanzania',desc:'Nyumba na viwanja vinavyouzwa au kupangishwa.',cats:['mali'],kind:'soon',soon:true},
];
const COMPOSIO_SUGGESTIONS = [
 {id:'google_drive',icon:'📁',name:'Google Drive',desc:'Tafuta na soma faili zako.',cats:['uzalishaji','maarufu']},
 {id:'google_calendar',icon:'📅',name:'Google Calendar',desc:'Angalia na panga ratiba.',cats:['uzalishaji','maarufu']},
 {id:'google_sheets',icon:'📊',name:'Google Sheets',desc:'Soma na andika kwenye shiti.',cats:['uzalishaji','biashara']},
 {id:'slack',icon:'💼',name:'Slack',desc:'Soma na tuma ujumbe wa timu.',cats:['uzalishaji']},
 {id:'canva',icon:'🎨',name:'Canva',desc:'Tengeneza na pata miundo.',cats:['biashara','uzalishaji']},
 {id:'salesforce',icon:'☁️',name:'Salesforce',desc:'Wateja na mauzo.',cats:['biashara']},
 {id:'notion',icon:'📝',name:'Notion',desc:'Kurasa na maelezo yako.',cats:['uzalishaji']},
];
const parseMeta = value => { try { return typeof value === 'string' ? JSON.parse(value || '{}') : (value || {}); } catch { return {}; } };

export function registerPostgresPluginRuntime(app, {
 db, need, requirePluginTest, wallet, enc, dec, env=process.env,
 composioConfigs=[], catalog=[], plans=['free','kawaida','biashara','kampuni'],
 builtinPlans=['free','kawaida','biashara','kampuni'],
 composioPlans=['free','kawaida','biashara','kampuni'], pluginTestAllowed=()=>false,
 freePluginIds=['google_drive','google_calendar','google_sheets','slack','notion','canva','salesforce'],
 fetchImpl=globalThis.fetch, now=()=>Date.now(), logger=console,
}={}){
 if(!db?.query||typeof need!=='function'||typeof requirePluginTest!=='function'||typeof enc!=='function'||typeof dec!=='function'||typeof pluginTestAllowed!=='function')throw new TypeError('PostgreSQL, authentication and plugin-test middleware are required.');
 const builtins=createPostgresBuiltinPluginAdapter({db,plans:builtinPlans,env,fetchImpl,now:()=>new Date(now()),logger});
 const fleet=createPostgresFleetAgentAdapter({db,decrypt:dec,fetchImpl,now});
 const adapters=[builtins,fleet];
 let composio=null;
 if(env.COMPOSIO_API_KEY&&composioConfigs.length){
  composio=createPostgresComposio({db,configs:composioConfigs,plans:composioPlans,freePluginIds,apiKey:env.COMPOSIO_API_KEY,apiUrl:env.COMPOSIO_URL,siteUrl:env.SITE_URL,encrypt:enc,decrypt:dec,pluginTestAllowed,freeUserMonthly:Number(env.COMPOSIO_FREE_USER_MONTHLY||100),freeGlobalMonthly:Number(env.COMPOSIO_FREE_GLOBAL_MONTHLY||8000),fetchImpl,now,logger});
  adapters.push(createPostgresComposioAgentAdapter(composio));
  composio.registerRoutes(app,{need,requirePluginTest});
 }
 registerPostgresConnectionRoutes(app,{db,need,wallet,enc,env,fetchImpl,pluginPlans:plans});

 const completeCatalog = catalog.length ? catalog : [
  ...DEFAULT_CATALOG,
  ...COMPOSIO_SUGGESTIONS.map(item=>({...item,kind:'composio'})),
  ...composioConfigs.filter(item=>item.name&&!COMPOSIO_SUGGESTIONS.some(s=>s.id===item.id)).map(item=>({id:item.id,icon:item.icon||'🔌',name:item.name,desc:item.desc||'',cats:item.cats||['uzalishaji'],kind:'composio'})),
 ];
 app.get('/api/plugins',need,requirePluginTest,async(req,res,next)=>{
  try {
   const [connections,prefs]=await Promise.all([
    db.query('SELECT provider,meta FROM connections WHERE user_id=$1',[req.user.id]),
    db.query('SELECT plugin_id FROM plugin_prefs WHERE user_id=$1 AND enabled=1',[req.user.id]),
   ]);
   const linked=new Map(connections.rows.map(row=>[row.provider,parseMeta(row.meta)]));
   const enabledBuiltins=new Set(prefs.rows.map(row=>row.plugin_id));
   const cashBalance=typeof wallet?.cashWalletBalance==='function'?await wallet.cashWalletBalance(req.user.id):0;
   const plugins=completeCatalog.map(item=>{
    const provider=item.kind==='composio'?'cx:'+item.id:item.id;
    const meta=linked.get(provider)||null;
    const builtin=item.kind==='builtin', composioPlugin=item.kind==='composio';
    const fleetPlugin=item.kind==='fleet', connector=item.kind==='connector';
    const freeComposio=freePluginIds.includes(item.id);
    const connected=!!meta, active=!!meta&&(meta.status?meta.status==='active':true);
    const expired=fleetPlugin&&Number(meta?.expiresAt||0)<=now();
    const configured=composioConfigs.some(cfg=>cfg.id===item.id&&cfg.authConfigId&&Array.isArray(cfg.tools)&&cfg.tools.length&&env.COMPOSIO_API_KEY);
    const locked=builtin?!builtinPlans.includes(req.user.plan)
      :composioPlugin?!(composioPlans.includes(req.user.plan)&&(req.user.plan!=='free'||freeComposio))
      :connector?!((req.user.plan!=='free'&&plans.includes(req.user.plan))||(req.user.plan==='free'&&cashBalance>0))
      :false;
    return {id:item.id,icon:item.icon||'🔌',name:item.name||item.id,desc:item.desc||'',cats:Array.isArray(item.cats)?item.cats:[],kind:item.kind,soon:!!item.soon||(composioPlugin&&!configured),locked,
      freeEligible:composioPlugin&&freeComposio,enabled:builtin?enabledBuiltins.has(item.id):fleetPlugin?active&&!expired:connected&&active,
      pending:composioPlugin&&meta?.status==='pending',meta};
   });
   return res.json({categories:CATEGORIES,plugins});
  } catch(error){return next(error);}
 });

 registerPostgresPluginPreferenceRoutes(app,{db,need,requirePluginTest,catalog:catalog.length?catalog:BUILTIN_CATALOG,builtinPlans});
 registerPostgresFleetConnectorRoutes(app,{db,need,requirePluginTest,enc,env,fetchImpl,now});
 const agent=createPostgresPluginAgentAdapter(adapters);
 return Object.freeze({agent,builtins,fleet,composio});
}
