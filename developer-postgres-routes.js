import { hashPostgresApiKey } from './api-keys-postgres.js';
export { hashPostgresApiKey };
import { createPostgresBilling } from './db/billing-postgres.js';

const asyncRoute = handler => (req,res,next) => Promise.resolve(handler(req,res,next)).catch(next);

export function registerPostgresDeveloperRoutes(app,{db,need,env=process.env,wallet=createPostgresBilling(db),apiMax=2000,apiRpm=30}){
 if(!db?.query||typeof need!=='function'||typeof wallet?.cashWalletBalance!=='function')throw new TypeError('PostgreSQL, authentication and Wallet are required.');
 app.get('/api/developer',need,asyncRoute(async(req,res)=>{
  const balance=await wallet.cashWalletBalance(req.user.id);
  if(req.user.plan==='free'&&balance<=0)return res.status(402).json({error:'Ongeza salio la Wallet kutumia API.'});
  return res.json({
   baseUrl:(env.SITE_URL||'').replace(/\/$/,''),endpoint:'/v1/chat',
   authentication:'Bearer mlm_...',pricing:'Matumizi halisi ya tokens hukatwa kwenye Cash Wallet kwa TZS.',
   limits:{walletBalanceTzs:balance,maxTokens:apiMax,requestsPerMinute:apiRpm},
   example:{method:'POST',path:'/v1/chat',headers:{Authorization:'Bearer YOUR_MLIMANI_API_KEY','Content-Type':'application/json'},body:{messages:[{role:'user',content:'Habari Mlimani'}]}}
  });
 }));
 return app;
}
