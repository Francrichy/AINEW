import { registerPostgresConnectionRoutes } from './connections-postgres.js';
import { registerPostgresPluginPreferenceRoutes } from './plugin-preferences-postgres.js';
import { registerPostgresFleetConnectorRoutes, createPostgresFleetAgentAdapter } from './fleet-connector-postgres.js';
import { createPostgresComposio, createPostgresComposioAgentAdapter } from './composio-postgres.js';
import { createPostgresBuiltinPluginAdapter } from './builtin-plugins-postgres.js';
import { createPostgresPluginAgentAdapter } from './plugin-agent-postgres.js';

const BUILTIN_CATALOG = ['hali_ya_hewa','kiwango_fedha','habari','wikipedia','hesabu','saa_tarehe','biashara_zana','mkopo_nyumba'].map(id=>({id,kind:'builtin'}));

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
 registerPostgresPluginPreferenceRoutes(app,{db,need,requirePluginTest,catalog:catalog.length?catalog:BUILTIN_CATALOG,builtinPlans});
 registerPostgresFleetConnectorRoutes(app,{db,need,requirePluginTest,enc,env,fetchImpl,now});
 const agent=createPostgresPluginAgentAdapter(adapters);
 return Object.freeze({agent,builtins,fleet,composio});
}
