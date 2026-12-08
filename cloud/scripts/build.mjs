import {readFile,mkdir,writeFile,cp} from 'node:fs/promises';
const manifest=JSON.parse(await readFile('.openai/hosting.json','utf8'));
if(!manifest.project_id||manifest.d1!=='DB')throw new Error('Sites identity and DB binding are required.');
const html=await readFile('public/index.html','utf8'),api=await readFile('worker/api.mjs','utf8');
const worker=api+'\nconst INDEX='+JSON.stringify(html)+';\nexport default {async fetch(request,env){const url=new URL(request.url);if(url.pathname.startsWith("/api/"))return handleApi(request,env);if(url.pathname!=="/"&&url.pathname!=="/index.html")return new Response("Not found",{status:404});return new Response(INDEX,{headers:{...responseHeaders,"Content-Type":"text/html; charset=utf-8"}});}};\n';
await mkdir('dist/server',{recursive:true});await mkdir('dist/.openai',{recursive:true});
await writeFile('dist/server/index.js',worker);await writeFile('dist/.openai/hosting.json',JSON.stringify(manifest,null,2));
await cp('drizzle','dist/.openai/drizzle',{recursive:true});
console.log('Built standalone Worker, preserved frontend and D1 migrations.');
