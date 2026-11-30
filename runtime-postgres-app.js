import { registerPostgresCoreRoutes } from './runtime-postgres-core.js';
import { registerPostgresAiStudioRoutes } from './runtime-postgres-ai.js';

export async function registerPostgresApplicationRoutes(app,options){
 const {db,env=process.env,plans,videoPackages={},notify=async()=>{},coreOptions={},aiOptions={}}=options||{};
 if(!db||!plans)throw new TypeError('PostgreSQL database and plan catalog are required.');
 const core=await registerPostgresCoreRoutes(app,{db,env,plans,videoPackages,notify,...coreOptions});
 const ai=await registerPostgresAiStudioRoutes(app,{db,env,plans,videoPackages,notify,wallet:core.wallet,need:core.need,admin:core.admin,...aiOptions});
 return Object.freeze({core,ai});
}
