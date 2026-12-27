// Client-local playback: no proxy, server audio or automatic network request.
export const PLAYER_URI = "ui://world-radio/player-v1.html";
export const PLAYER_MIME = "text/html;profile=mcp-app";
export const INLINE_ORIGINS = ["https://s35.derstream.net"];
export function playerLink(origin, station) {
  const url = new URL("/player", origin);
  url.hash = new URLSearchParams({ name: station.name, stream: station.streamUrl }).toString();
  return url.href;
}
export function createPlaybackController(audio, report, {setTimer=setTimeout, clearTimer=clearTimeout}={}) {
  let generation=0, timer, active=false, state="idle";
  function update(next) { state=next; report(next); }
  function clear() { clearTimer(timer); }
  function reset() { generation++; active=false; clear(); audio.pause(); audio.removeAttribute("src"); audio.load(); }
  function stop() { reset(); update("stopped"); }
  function fail(reason) { reset(); update(reason); }
  function watchdog() { clear(); timer=setTimer(()=>{if(active) fail("timeout");},25000); }
  function play(url) {
    reset(); active=true; const token=generation;
    update("connecting"); audio.src=url; watchdog();
    try { Promise.resolve(audio.play()).catch(()=>{if(active && token===generation) fail("error");}); }
    catch { if(active && token===generation) fail("error"); }
  }
  audio.addEventListener("playing",()=>{if(active){clear();update("playing");}});
  for(const event of ["waiting","stalled"]) audio.addEventListener(event,()=>{if(active){update("buffering");watchdog();}});
  audio.addEventListener("error",()=>{if(active && audio.error) fail("error");});
  audio.addEventListener("ended",()=>{if(active) stop();});
  return {play,stop,getState:()=>state};
}
function browserMain(factory, inlineOrigins, embedded) {
  const $=id=>document.getElementById(id);
  const audio=$("audio"), play=$("play"), stop=$("stop"), external=$("external");
  const messages={idle:"Выберите станцию",ready:"Нажмите «Включить»",connecting:"Подключение…",playing:"Браузер воспроизводит поток",buffering:"Буферизация…",stopped:"Остановлено",timeout:"Поток не отвечает. Повторите попытку.",error:"Не удалось воспроизвести поток. Проверьте формат и адрес.",unsupported:"Этот адрес нельзя воспроизвести здесь. Откройте веб-проигрыватель."};
  const controller=factory(audio,state=>{$("status").textContent=messages[state]||state;});
  let selected=null, link=null;
  function validUrl(value) {
    try {
      const url=new URL(value);
      if(url.protocol!=="https:"||url.username||url.password||url.port||!url.hostname.includes(".")||/^(?:\d+\.){3}\d+$/.test(url.hostname)||/\.(local|localhost|internal|test|invalid)$/.test(url.hostname)) return null;
      return url;
    } catch {return null;}
  }
  function select(station, playerUrl) {
    controller.stop(); selected=validUrl(station?.streamUrl);
    $("station").textContent=String(station?.name||"Радиостанция").slice(0,160);
    $("source").textContent=selected?.hostname||"";
    try {const u=new URL(playerUrl); if(u.protocol==="https:"&&u.pathname==="/player"&&!u.username&&!u.password) link=u.href; else link=null;}catch{link=null;}
    external.hidden=!embedded||!link;
    play.disabled=!selected||(embedded&&!inlineOrigins.includes(selected.origin));
    $("status").textContent=play.disabled?messages.unsupported:messages.ready;
  }
  play.onclick=()=>{if(selected&&!play.disabled) controller.play(selected.href);};
  stop.onclick=()=>controller.stop();
  external.onclick=()=>{if(link){if(window.openai?.openExternal) window.openai.openExternal({href:link,redirectUrl:false}); else window.open(link,"_blank","noopener,noreferrer");}};
  $("volume").oninput=event=>{audio.volume=Number(event.target.value);};
  window.addEventListener("pagehide",()=>controller.stop());
  if(!embedded) {
    const params=new URLSearchParams(location.hash.slice(1));
    select({name:params.get("name"),streamUrl:params.get("stream")});
    return;
  }
  function result(value) {const data=value?.structuredContent;if(data?.selectedStation)select(data.selectedStation,data.playerUrl);}
  let id=0;
  const initId=++id;
  window.addEventListener("message",event=>{
    if(event.source!==window.parent||event.data?.jsonrpc!=="2.0")return;
    const message=event.data;
    if(message.id===initId&&!message.error)window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"},"*");
    if(message.method==="ui/notifications/tool-result")result(message.params);
  });
  window.parent.postMessage({jsonrpc:"2.0",id:initId,method:"ui/initialize",params:{appInfo:{name:"world-radio-player",version:"0.4.0"},appCapabilities:{},protocolVersion:"2026-01-26"}},"*");
  // Compatibility with older ChatGPT hosts; never starts audio automatically.
  if(window.openai?.toolOutput) result({structuredContent:window.openai.toolOutput});
}
export function playerHtml(embedded=false) {
  const script="(function browserMain(factory, inlineOrigins, embedded) {\n  const $=id=>document.getElementById(id);\n  const audio=$(\"audio\"), play=$(\"play\"), stop=$(\"stop\"), external=$(\"external\");\n  const messages={idle:\"Выберите станцию\",ready:\"Нажмите «Включить»\",connecting:\"Подключение…\",playing:\"Браузер воспроизводит поток\",buffering:\"Буферизация…\",stopped:\"Остановлено\",timeout:\"Поток не отвечает. Повторите попытку.\",error:\"Не удалось воспроизвести поток. Проверьте формат и адрес.\",unsupported:\"Этот адрес нельзя воспроизвести здесь. Откройте веб-проигрыватель.\"};\n  const controller=factory(audio,state=>{$(\"status\").textContent=messages[state]||state;});\n  let selected=null, link=null;\n  function validUrl(value) {\n    try {\n      const url=new URL(value);\n      if(url.protocol!==\"https:\"||url.username||url.password||url.port||!url.hostname.includes(\".\")||/^(?:\\d+\\.){3}\\d+$/.test(url.hostname)||/\\.(local|localhost|internal|test|invalid)$/.test(url.hostname)) return null;\n      return url;\n    } catch {return null;}\n  }\n  function select(station, playerUrl) {\n    controller.stop(); selected=validUrl(station?.streamUrl);\n    $(\"station\").textContent=String(station?.name||\"Радиостанция\").slice(0,160);\n    $(\"source\").textContent=selected?.hostname||\"\";\n    try {const u=new URL(playerUrl); if(u.protocol===\"https:\"&&u.pathname===\"/player\"&&!u.username&&!u.password) link=u.href; else link=null;}catch{link=null;}\n    external.hidden=!embedded||!link;\n    play.disabled=!selected||(embedded&&!inlineOrigins.includes(selected.origin));\n    $(\"status\").textContent=play.disabled?messages.unsupported:messages.ready;\n  }\n  play.onclick=()=>{if(selected&&!play.disabled) controller.play(selected.href);};\n  stop.onclick=()=>controller.stop();\n  external.onclick=()=>{if(link){if(window.openai?.openExternal) window.openai.openExternal({href:link,redirectUrl:false}); else window.open(link,\"_blank\",\"noopener,noreferrer\");}};\n  $(\"volume\").oninput=event=>{audio.volume=Number(event.target.value);};\n  window.addEventListener(\"pagehide\",()=>controller.stop());\n  if(!embedded) {\n    const params=new URLSearchParams(location.hash.slice(1));\n    select({name:params.get(\"name\"),streamUrl:params.get(\"stream\")});\n    return;\n  }\n  function result(value) {const data=value?.structuredContent;if(data?.selectedStation)select(data.selectedStation,data.playerUrl);}\n  let id=0;\n  const initId=++id;\n  window.addEventListener(\"message\",event=>{\n    if(event.source!==window.parent||event.data?.jsonrpc!==\"2.0\")return;\n    const message=event.data;\n    if(message.id===initId&&!message.error)window.parent.postMessage({jsonrpc:\"2.0\",method:\"ui/notifications/initialized\"},\"*\");\n    if(message.method===\"ui/notifications/tool-result\")result(message.params);\n  });\n  window.parent.postMessage({jsonrpc:\"2.0\",id:initId,method:\"ui/initialize\",params:{appInfo:{name:\"world-radio-player\",version:\"0.4.0\"},appCapabilities:{},protocolVersion:\"2026-01-26\"}},\"*\");\n  // Compatibility with older ChatGPT hosts; never starts audio automatically.\n  if(window.openai?.toolOutput) result({structuredContent:window.openai.toolOutput});\n})(function createPlaybackController(audio, report, {setTimer=setTimeout, clearTimer=clearTimeout}={}) {\n  let generation=0, timer, active=false, state=\"idle\";\n  function update(next) { state=next; report(next); }\n  function clear() { clearTimer(timer); }\n  function reset() { generation++; active=false; clear(); audio.pause(); audio.removeAttribute(\"src\"); audio.load(); }\n  function stop() { reset(); update(\"stopped\"); }\n  function fail(reason) { reset(); update(reason); }\n  function watchdog() { clear(); timer=setTimer(()=>{if(active) fail(\"timeout\");},25000); }\n  function play(url) {\n    reset(); active=true; const token=generation;\n    update(\"connecting\"); audio.src=url; watchdog();\n    try { Promise.resolve(audio.play()).catch(()=>{if(active && token===generation) fail(\"error\");}); }\n    catch { if(active && token===generation) fail(\"error\"); }\n  }\n  audio.addEventListener(\"playing\",()=>{if(active){clear();update(\"playing\");}});\n  for(const event of [\"waiting\",\"stalled\"]) audio.addEventListener(event,()=>{if(active){update(\"buffering\");watchdog();}});\n  audio.addEventListener(\"error\",()=>{if(active && audio.error) fail(\"error\");});\n  audio.addEventListener(\"ended\",()=>{if(active) stop();});\n  return {play,stop,getState:()=>state};\n},[\"https://s35.derstream.net\"],"+JSON.stringify(embedded)+");";
  return '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>World Radio</title><style>body{font:15px system-ui;color:CanvasText;background:Canvas;margin:0;padding:16px;box-sizing:border-box}main{max-width:560px;margin:auto;border:1px solid #8886;border-radius:16px;padding:20px}h1{font-size:22px;margin:0 0 8px}p{overflow-wrap:anywhere}button{font:inherit;padding:12px 18px;border:1px solid #8888;border-radius:10px;cursor:pointer}button:disabled{opacity:.5;cursor:default}#play{background:#187b50;color:white}#stop{background:Canvas;color:CanvasText}#status{min-height:44px}label{display:flex;align-items:center;gap:12px;margin:16px 0}#external{margin-top:12px}</style><main><h1 id="station">World Radio</h1><p id="source"></p><p id="status" role="status" aria-live="polite">Ожидание станции</p><audio id="audio" preload="none"></audio><button id="play" disabled>▶ Включить</button> <button id="stop">■ Стоп</button><label>Громкость <input id="volume" type="range" min="0" max="1" step=".05" value="1"></label><button id="external" hidden>Открыть веб-проигрыватель</button></main><script>'+script+'</script></html>';
}
export function playerResource() {
  return {uri:PLAYER_URI,name:"World Radio player",description:"Browser-local audio controls. No remote device playback.",mimeType:PLAYER_MIME,_meta:{ui:{prefersBorder:true,csp:{resourceDomains:INLINE_ORIGINS,connectDomains:[]}}}};
}
