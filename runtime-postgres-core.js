import { registerPostgresAuthRoutes } from './auth-postgres.js';
import { registerPostgresAccountRoutes } from './account-postgres-routes.js';
import { registerPostgresDeveloperRoutes } from './developer-postgres-routes.js';
import { registerPostgresApiKeyRoutes } from './api-keys-postgres.js';
import { registerPostgresBotAndPartnerRoutes } from './bots-partners-postgres.js';
import { registerPostgresBillingRoutes, syncPostgresBillingPlans } from './billing-postgres-routes.js';
import { initializePostgresBilling } from './db/billing-postgres.js';
import { registerPostgresAdminAccountRoutes } from './admin-account-postgres.js';
import { createPostgresAdminMiddleware } from './admin-auth-postgres.js';

export async function registerPostgresCoreRoutes(app,{db,env=process.env,plans,videoPackages={},notify=async()=>{},onPricingChange,apiMax=2000,apiRpm=30}){
 if(!db?.query||!db?.transaction||!plans)throw new TypeError('PostgreSQL database and plan catalog are required.');
 if(String(env.JWT_SECRET||'').length<32||env.JWT_SECRET==='badilisha-hii')throw new Error('JWT_SECRET lazima iwe siri salama yenye angalau herufi 32 kabla ya AINEW PostgreSQL kuanzishwa.');
 await initializePostgresBilling(db);
 await syncPostgresBillingPlans(db,plans);
 const auth=registerPostgresAuthRoutes(app,{db,env});
 app.use(auth.authenticate);
 const need=(req,res,next)=>req.user?next():res.status(401).json({error:'Tafadhali ingia kwanza.'});
 const admin=createPostgresAdminMiddleware({env});
 const wallet=registerPostgresBillingRoutes(app,{db,need,admin,plans,onPricingChange});
 registerPostgresAccountRoutes(app,{db,need,plans,env,wallet});
 registerPostgresDeveloperRoutes(app,{db,need,env,wallet,apiMax,apiRpm});
 registerPostgresApiKeyRoutes(app,{db,need,wallet});
 registerPostgresBotAndPartnerRoutes(app,{db,need,plans,notify});
 registerPostgresAdminAccountRoutes(app,{db,admin,plans,videoPackages,notify});
 return Object.freeze({auth,need,admin,wallet});
}
