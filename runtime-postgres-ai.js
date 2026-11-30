import { registerPostgresPluginRuntime } from './plugin-runtime-postgres.js';
import { registerPostgresChatRoutes } from './chat-postgres.js';
import { registerPostgresImageRoute } from './image-postgres.js';
import { registerPostgresApiChatRoute } from './api-chat-postgres.js';
import { registerPostgresStudioProviderRoutes } from './studio-provider-adapters-postgres.js';
import { registerPostgresStudioAsyncRoutes } from './studio-async-postgres.js';
import { registerPostgresStudioFalRoutes } from './studio-fal-postgres.js';
import { registerPostgresLiveAvatarRoutes } from './liveavatar-postgres.js';
import { registerPostgresFilmJobRoutes } from './film-jobs-postgres.js';
import { registerPostgresPawaPayRoutes } from './pawapay-postgres.js';
import { registerPostgresVideoRoutes } from './video-postgres.js';

export async function registerPostgresAiStudioRoutes(app,{
 db,env=process.env,plans,videoPackages={},wallet,need,admin,notify=async()=>{},
 pluginRuntimeOptions={},chatOptions={},imageOptions={},apiChatOptions={},liveAvatarOptions={},videoOptions={},
}){
 if(!db?.query||!wallet||typeof need!=='function'||typeof admin!=='function'||!plans)throw new TypeError('PostgreSQL, auth, admin, Wallet and plans are required.');
 const planKeys=Object.keys(plans);
 const plugins=registerPostgresPluginRuntime(app,{db,need,env,wallet,plans:planKeys,builtinPlans:planKeys,pluginPlans:planKeys,composioPlans:planKeys,...pluginRuntimeOptions});
 registerPostgresChatRoutes(app,{db,env,plans,wallet,need,activeTools:plugins.agent.activeTools,getTool:plugins.agent.getTool,executeTool:plugins.agent.executeTool,...chatOptions});
 registerPostgresImageRoute(app,{db,env,...imageOptions});
 registerPostgresApiChatRoute(app,{db,env,plans,wallet,...apiChatOptions});
 await registerPostgresStudioProviderRoutes(app,{db,need,env,wallet});
 registerPostgresStudioAsyncRoutes(app,{db,need,env,wallet});
 registerPostgresStudioFalRoutes(app,{db,need,admin,env,wallet});
 registerPostgresLiveAvatarRoutes(app,{db,need,env,wallet,...liveAvatarOptions});
 registerPostgresFilmJobRoutes(app,{db,need,env,wallet});
 const video=registerPostgresVideoRoutes(app,{db,need,env,wallet,...videoOptions});
 await video.recoverQueuedJobs();
 registerPostgresPawaPayRoutes(app,{db,need,env,videoPackages,notify});
 return Object.freeze({plugins,video});
}
