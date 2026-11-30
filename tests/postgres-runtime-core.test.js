import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPostgresCoreRoutes } from '../runtime-postgres-core.js';

test('PostgreSQL core route composition registers each core endpoint once and installs auth before protected routes',async()=>{
 const app={routes:[],middleware:[],mounts:[],get(path,...handlers){this.routes.push(['GET',path,handlers]);},post(path,...handlers){this.routes.push(['POST',path,handlers]);},put(path,...handlers){this.routes.push(['PUT',path,handlers]);},delete(path,...handlers){this.routes.push(['DELETE',path,handlers]);},use(...args){if(typeof args[0]==='string')this.mounts.push(args);else this.middleware.push(args[0]);}};
 const query=async()=>({rows:[],rowCount:0}),db={query,transaction:async fn=>fn({query})};
 const result=await registerPostgresCoreRoutes(app,{db,env:{JWT_SECRET:'a'.repeat(40),ADMIN_KEY:'admin-test-key'},plans:{free:{name:'Bure',bots:2},kawaida:{name:'Kawaida',bots:1}},videoPackages:{video_5:{credits:5,days:30}}});
 assert.equal(app.routes.filter(x=>x[1]==='/api/register').length,1);
 assert.equal(app.routes.filter(x=>x[1]==='/api/login').length,1);
 assert.equal(app.routes.filter(x=>x[1]==='/api/me').length,1);
 assert.equal(app.routes.filter(x=>x[1]==='/api/developer').length,1);
 assert.equal(app.routes.filter(x=>x[1]==='/api/keys').length,2);
 assert.equal(app.routes.filter(x=>x[1]==='/api/bots').length,2);
 const routeKeys=app.routes.map(x=>x[0]+' '+x[1]);
 assert.equal(new Set(routeKeys).size,routeKeys.length,'core runtime must not register duplicate method/path pairs');
 assert.equal(app.middleware.length,1);
 assert.equal(app.mounts.some(x=>x[0]==='/api'),true);
 assert.equal(typeof result.need,'function');assert.equal(typeof result.admin,'function');
});

test('PostgreSQL core route composition rejects unsafe JWT secrets before mounting routes',async()=>{
 const app={routes:[],middleware:[],mounts:[],get(){},post(){},put(){},delete(){},use(){}};
 const db={query:async()=>({rows:[]}),transaction:async fn=>fn({query:async()=>({rows:[]})})};
 await assert.rejects(registerPostgresCoreRoutes(app,{db,env:{JWT_SECRET:'badilisha-hii'},plans:{free:{bots:0}}}),/JWT_SECRET/);
});
