import {createServer} from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import {handleApi,responseHeaders} from '../worker/api.mjs';
import {localDb} from './sqlite-adapter.mjs';
mkdirSync('.local',{recursive:true});
// Isolated local data; no production Site or existing letter database is read.
const db=localDb(':memory:'),origin='http://127.0.0.1:4321';
const server=createServer(async(req,res)=>{try{let body='';for await(const chunk of req){body+=chunk;if(body.length>64000){res.writeHead(413);res.end();return;}}const request=new Request(origin+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body})});const response=req.url.startsWith('/api/')?await handleApi(request,{DB:db}):new Response(readFileSync('public/index.html','utf8'),{headers:{...responseHeaders,'Content-Type':'text/html; charset=utf-8'}});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));}catch{res.writeHead(500);res.end('Local preview failed');}});
server.listen(4321,'127.0.0.1',()=>console.log('XR Watch Party preview: '+origin));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>{db.close();process.exit(0);}));
