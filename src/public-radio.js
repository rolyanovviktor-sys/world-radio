import {handleMcpRequest,handleCatalogRequest,handleRadioCommand,UPSTREAM_TIMEOUT_MS} from "./index.js";
import {playerHtml} from "./player.js";
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const aliceOrigins=["https://alice.yandex.ru","https://ya.ru","https://yandex.ru"];
// Only an original, non-musical 4-second diagnostic tone. No station is contacted.
export function diagnosticWav(){
 const hz=16000,samples=hz*4,b=new Uint8Array(44+samples*2),v=new DataView(b.buffer);
 const label=(offset,value)=>{for(let i=0;i<value.length;i++)b[offset+i]=value.charCodeAt(i);};
 label(0,"RIFF");v.setUint32(4,b.length-8,true);label(8,"WAVEfmt ");v.setUint32(16,16,true);
 v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,hz,true);v.setUint32(28,hz*2,true);
 v.setUint16(32,2,true);v.setUint16(34,16,true);label(36,"data");v.setUint32(40,samples*2,true);
 for(let i=0;i<samples;i++){const t=i/hz,env=Math.min(1,t/.12,(4-t)/.12);v.setInt16(44+2*i,Math.round(4200*env*Math.sin(2*Math.PI*440*t)),true);}
 return b;
}
function audioResponse(request){
 if(!["GET","HEAD"].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:"GET, HEAD"}});
 const b=diagnosticWav(),h={...headers,"Content-Type":"audio/wav","Accept-Ranges":"bytes"};
 const range=request.headers.get("range");
 if(range&&request.method==="GET"){
   const m=/^bytes=(\d+)-(\d*)$/.exec(range);
   if(m){let start=Number(m[1]),end=Math.min(m[2]?Number(m[2]):b.length-1,b.length-1);
     if(!Number.isSafeInteger(start)||start<0||start>=b.length||end<start)return new Response(null,{status:416,headers:{...h,"Content-Range":"bytes */"+b.length}});
     return new Response(b.slice(start,end+1),{status:206,headers:{...h,"Content-Range":"bytes "+start+"-"+end+"/"+b.length,"Content-Length":String(end-start+1)}});
   }
 }
 return new Response(request.method==="HEAD"?null:b,{headers:{...h,"Content-Length":String(b.length)}});
}
export async function handlePublicRadio(request,env={},fetchFn=fetch){
 const url=new URL(request.url),path=url.pathname;
 if(path==="/alice/mcp"){
   // Explicitly separate anonymous access to public station metadata from OAuth-protected /mcp.
   // No shared owner secret, user tokens, private data, or upstream audio fetches.
   return handleMcpRequest(request,fetchFn,Math.min(UPSTREAM_TIMEOUT_MS,4000),{
     ALLOWED_ORIGINS:[url.origin,...aliceOrigins].join(","),
     RATE_LIMIT_MAX_REQUESTS:"40",RATE_LIMIT_WINDOW_MS:"60000",MAX_BODY_BYTES:"32768"
   },{publicAlice:true});
 }
 if(path==="/radio/mcp"){
   return handleMcpRequest(request,fetchFn,4000,{ALLOWED_ORIGINS:[url.origin,"https://chatgpt.com","https://chat.openai.com"].join(","),RATE_LIMIT_MAX_REQUESTS:"40",RATE_LIMIT_WINDOW_MS:"60000",MAX_BODY_BYTES:"32768"},{publicRadio:true});
 }
 if(path==="/catalog")return handleCatalogRequest(request,fetchFn,env);
 if(path==="/radio-command")return handleRadioCommand(request,fetchFn,env);
 if(path==="/player"&&request.method==="GET")return new Response(playerHtml(false),{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; media-src https:; frame-ancestors 'none'; base-uri 'none'"}});
 if(path==="/diagnostic-tone.wav")return audioResponse(request);
 if(path==="/audio-check"&&request.method==="GET")return new Response('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>World Radio — Проверка звука</title><h1>Проверка звука World Radio</h1><p>Нажмите кнопку воспроизведения. Прозвучит короткий тестовый сигнал, не радиоэфир.</p><audio controls preload="none" src="/diagnostic-tone.wav"></audio><p><a href="/player">Перейти к мировому радио</a></p></html>',{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});
 return null;
}
