// Parse common radio requests deterministically; preserve a supplied station name.
const norm=v=>String(v||"").toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\p{N}\s]+/gu," ").replace(/\s+/g," ").trim();
const genre=[["metal",/метал|\bmetal\b/u],["rock",/(?:^| )(?:рок\p{L}*|rock)(?: |$)/u],["jazz",/джаз|\bjazz\b/u],["classical",/классик|классическ|\bclassical\b/u],["news",/новост|\bnews\b/u],["pop",/(?:^| )(?:поп\p{L}*|pop)(?: |$)/u],["hip hop",/хип хоп|hip hop|рэп|\brap\b/u],["dance",/танцеваль|\bdance\b/u],["electronic",/электрон|electronic|techno|техно/u],["chillout",/спокойн|релакс|chillout|relax/u],["80s",/(?:^| )(?:80|80s|восьмидесятых)(?: |$)/u],["90s",/(?:^| )(?:90|90s|девяностых)(?: |$)/u],["oldies",/ретро|oldies/u],["talk",/разговорн|\btalk\b/u],["folk",/народн|\bfolk\b/u],["country",/кантри|country music/u]];
const country=[["DE",/герман|немецк|\bgermany\b/u],["RU",/росси|русск|\brussia\b/u],["JP",/япони|японск|\bjapan\b/u],["FR",/франци|француз|\bfrance\b/u],["GB",/британ|англи|united kingdom|\bbritain\b/u],["US",/америк|\busa\b|united states|(?:^| )сша(?: |$)/u],["BR",/бразили|бразиль|\bbrazil\b/u],["IT",/итали|итальян|\bitaly\b/u],["ES",/испани|испанск|\bspain\b/u],["PL",/польш|польск|\bpoland\b/u],["UA",/украин|\bukraine\b/u],["TR",/турци|турецк|\bturkey\b/u],["IN",/инди|индий|\bindia\b/u],["CA",/канад|\bcanada\b/u],["AU",/австрали|\baustralia\b/u],["CN",/китай|\bchina\b/u]];
const language=[["russian",/русск|\brussian\b/u],["german",/немецк|\bgerman\b/u],["english",/английск|\benglish\b/u],["french",/француз|\bfrench\b/u],["spanish",/испанск|\bspanish\b/u],["japanese",/японск|\bjapanese\b/u],["italian",/итальян|\bitalian\b/u],["portuguese",/португаль|\bportuguese\b/u]];
const find=(table,v)=>table.find(([,pattern])=>pattern.test(v))?.[0];
export function radioIntent(args){
 const phrase=norm(args.request),langClause=phrase.match(/(?:^| )(?:на|in) (\p{L}+)(?: языке)?(?: |$)/u);
 const lang=args.language?(find(language,norm(args.language))||args.language):langClause?find(language,langClause[1]):undefined;
 const placePhrase=lang&&langClause?phrase.replace(langClause[0]," "):phrase;
 const place=args.country?(find(country,norm(args.country))||args.country):find(country,placePhrase);
 const tag=args.tag?(find(genre,norm(args.tag))||args.tag):find(genre,phrase);
 const residual=phrase.replace(/(?:^| )(?:алиса|включи|включить|поставь|поставить|запусти|запустить|найди|хочу|послушать|слушать|радио|радиостанцию|музыку|любое|любую|случайное|пожалуйста|play|radio|listen|to|please|some|any|station)(?= |$)/gu," ").replace(/\s+/g," ").trim();
 const query=args.query||args.name||(!tag&&!place&&!lang?residual.slice(0,120):undefined);
 return {...(query?{query}:{}),...(place?{country:place}:{}),...(tag?{tag}:{}),...(lang?{language:lang}:{}),limit:25};
}
