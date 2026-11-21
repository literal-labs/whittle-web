export function interTokenGaps(arrivals) {
  if(arrivals.length<2)return null;
  const gaps=arrivals.slice(1).map((t,i)=>t-arrivals[i]).sort((a,b)=>a-b);
  const middle=gaps.length>>1;
  return {count:gaps.length,min:gaps[0],median:(gaps[(gaps.length-1)>>1]+gaps[middle])/2,
    p95:gaps[Math.ceil(gaps.length*.95)-1],max:gaps.at(-1)};
}
export function summarize(samples) {
  const names=[...new Set(samples.map(s=>s.name))];
  return names.map(name=>{
    const runs=samples.filter(s=>s.name===name && !s.warmup);
    const metrics={};
    for(const key of ['visibleTtftMs','textPaintMs','completionMs','ttftMs','promptTps','decodeTps','streamTps','p95GapMs']){
      const xs=runs.map(s=>key==='p95GapMs'?s.interTokenGapMs?.p95:s[key]).filter(Number.isFinite).sort((a,b)=>a-b);
      if(xs.length) metrics[key]={min:xs[0],median:(xs[(xs.length-1)>>1]+xs[xs.length>>1])/2,max:xs.at(-1)};
    }
    const decodeRuns=runs.filter(s=>s.decodeMs>0);
    const ms=decodeRuns.reduce((n,s)=>n+s.decodeMs,0);
    return {name,runs:runs.length,metrics,tokenWeightedDecodeTps:ms ? 1000*decodeRuns.reduce((n,s)=>n+s.tokens.length,0)/ms : null};
  });
}
export function csvReport(report) {
  const keys=['name','round','warmup','promptTokens','generatedTokens','visibleTtftMs','textPaintMs','completionMs','ttftMs','promptTps','decodeTps','streamTps','reason','inputParity','parity','nativeCpuParity','archivedIosParity','interTokenGapMs','speculation'];
  const meta={checkpoint:report.checkpoint.name,checkpointSha256:report.checkpoint.sha256,
    sourceHashes:JSON.stringify(report.sourceHashes),browser:report.chrome??report.browser,adapter:JSON.stringify(report.load.adapter),
    browserMode:report.automation?(report.automation.headless?'headless':'headed'):'interactive browser',
    firstVisibleMethod:report.firstVisibleMethod??'',
    engine:report.load.engine,drafting:report.load.drafting,mode:report.mode,profile:report.load.profile,archiveSha256:report.archiveSha256,
    settings:JSON.stringify(report.settings)};
  keys.push(...Object.keys(meta));
  const rows=report.samples.map(s=>keys.map(k=>{const v=s[k]??meta[k]??'';return typeof v==='object'?JSON.stringify(v):v;}));
  return [keys,...rows].map(row=>row.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
