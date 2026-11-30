import { timingSafeEqual } from 'node:crypto';

export function createPostgresAdminMiddleware({env=process.env}={}){
 const configured=Buffer.from(String(env.ADMIN_KEY||''),'utf8');
 return function requirePlatformAdmin(req,res,next){
  const supplied=Buffer.from(String(req.headers['x-admin-key']||''),'utf8');
  if(!configured.length||configured.length!==supplied.length||!timingSafeEqual(configured,supplied)){
   return res.status(403).json({error:'Hapana.'});
  }
  return next();
 };
}
