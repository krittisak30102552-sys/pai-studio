import { alignTokenSequence } from "./sequence-alignment";
import { tokenizeScript } from "./script-tokenizer";
import { tokenizeTimedItems, type RawTimedItem } from "./transcript-tokenizer";
import type { AlignedScriptToken, MatchStatus, ScriptAlignmentResult, ScriptToken } from "./types";
export interface AlignScriptOptions { originalScript:string; transcript:string; words:RawTimedItem[]; segments:RawTimedItem[]; duration:number; signal?:AbortSignal }
function valid(start:number,end:number,duration:number):boolean{return Number.isFinite(start)&&Number.isFinite(end)&&Number.isFinite(duration)&&duration>0&&start>=0&&end>start&&start<duration+.02&&end<=duration+.1;}
function estimateParts(tokens:ScriptToken[],start:number,end:number):Array<{start:number;end:number}>{const weights=tokens.map(t=>Math.max(1,Array.from(t.normalized).length)),total=weights.reduce((a,b)=>a+b,0);if(!total||end<=start)return[];let cursor=0;return weights.map((w,i)=>{const from=start+(end-start)*cursor/total;cursor+=w;return{start:from,end:i===weights.length-1?end:start+(end-start)*cursor/total};});}
function emptyResult(script:string,transcript:string,count:number):ScriptAlignmentResult{return{originalScript:script,actualTranscript:transcript,alignedTokens:[],matchedTokenCount:0,unmatchedTokenCount:count,estimatedTokenCount:0,timingCount:0,coverage:0,timingCoverage:0,estimatedRatio:0,warnings:["ไม่มี Timestamp Evidence ที่เชื่อถือได้"],numericMismatches:[],unmatchedTranscript:[],timingMode:"unavailable"};}
function statusForGroup(statuses:MatchStatus[]):MatchStatus{if(statuses.includes("approximate"))return"approximate";if(statuses.includes("phonetic"))return"phonetic";if(statuses.includes("normalized"))return"normalized";return"exact";}
export function alignScriptToTranscript(input:AlignScriptOptions):ScriptAlignmentResult{
 const scriptTokens=tokenizeScript(input.originalScript),words=input.words.filter(x=>valid(x.start,x.end,input.duration)),segments=input.segments.filter(x=>valid(x.start,x.end,input.duration)),useWords=words.length>0,asrTokens=tokenizeTimedItems(useWords?words:segments);
 if(!asrTokens.length)return emptyResult(input.originalScript,input.transcript,scriptTokens.length);
 const sequence=alignTokenSequence(scriptTokens,asrTokens,input.signal);if(sequence.cancelled)return emptyResult(input.originalScript,input.transcript,scriptTokens.length);
 const alignedByIndex=new Map<number,AlignedScriptToken>();
 const segmentMappings=new Map<string,{scriptIndexes:Set<number>;asrIndexes:Set<number>;statuses:MatchStatus[]}>();
 for(const group of sequence.groups){
  const matchedScript=group.scriptIndexes.map(i=>scriptTokens[i]),matchedAsr=group.asrIndexes.map(i=>asrTokens[i]),isSegment=matchedAsr.some(t=>t.source==="asr-segment");
  if(isSegment){
   for(const asrIndex of group.asrIndexes){const token=asrTokens[asrIndex];if(token.source!=="asr-segment"||!token.segmentId)continue;const mapping=segmentMappings.get(token.segmentId)??{scriptIndexes:new Set<number>(),asrIndexes:new Set<number>(),statuses:[]};group.scriptIndexes.forEach(i=>mapping.scriptIndexes.add(i));mapping.asrIndexes.add(asrIndex);mapping.statuses.push(group.status);segmentMappings.set(token.segmentId,mapping);}
   continue;
  }
  const start=Math.min(...matchedAsr.map(t=>t.start)),end=Math.max(...matchedAsr.map(t=>t.end)),estimated=matchedScript.length>1,parts=estimated?estimateParts(matchedScript,start,end):[];
  matchedScript.forEach((token,offset)=>{const s=parts[offset]?.start??start,e=parts[offset]?.end??end,ok=valid(s,e,input.duration);alignedByIndex.set(group.scriptIndexes[offset],{scriptTokenId:token.id,original:token.original,sourceStart:token.sourceStart,sourceEnd:token.sourceEnd,asrTokenIds:matchedAsr.map(x=>x.id),start:ok?s:null,end:ok?e:null,timingSource:!ok?"unresolved":estimated?"anchor-interpolated":"asr-word",matchStatus:group.status,similarity:group.similarity,estimated,needsReview:estimated||group.status==="approximate"});});
 }
 for(const mapping of segmentMappings.values()){
  const scriptIndexes=[...mapping.scriptIndexes].sort((a,b)=>a-b);
  const asrIndexes=[...mapping.asrIndexes].sort((a,b)=>a-b);
  if(!scriptIndexes.length||!asrIndexes.length)continue;

  const matchedAsrTokens=asrIndexes.map(i=>asrTokens[i]);
  const segmentIds=new Set(matchedAsrTokens.map(t=>t.segmentId).filter(Boolean));
  const segmentTokens=asrTokens.filter(t=>
    t.source==="asr-segment" && t.segmentId && segmentIds.has(t.segmentId)
  );
  const start=Math.min(...segmentTokens.map(t=>t.start));
  const end=Math.max(...segmentTokens.map(t=>t.end));
  const matchedScript=scriptIndexes.map(i=>scriptTokens[i]);
  const hasUnmatchedTokensInSegment=segmentTokens.length>matchedAsrTokens.length;
  const estimated=matchedScript.length>1 || hasUnmatchedTokensInSegment;
  const parts=estimated?estimateParts(matchedScript,start,end):[];
  const status=statusForGroup(mapping.statuses);

  matchedScript.forEach((token,offset)=>{
    const s=parts[offset]?.start??start;
    const e=parts[offset]?.end??end;
    const ok=valid(s,e,input.duration);
    alignedByIndex.set(scriptIndexes[offset],{
      scriptTokenId:token.id,
      original:token.original,
      sourceStart:token.sourceStart,
      sourceEnd:token.sourceEnd,
      asrTokenIds:segmentTokens.map(x=>x.id),
      start:ok?s:null,
      end:ok?e:null,
      timingSource:!ok?"unresolved":estimated?"segment-estimated":"asr-segment",
      matchStatus:status,
      similarity:mapping.statuses.includes("exact")?1:.9,
      estimated,
      needsReview:estimated||status==="approximate",
    });
  });
}
const alignedTokens=scriptTokens.map((token,index)=>alignedByIndex.get(index)??({scriptTokenId:token.id,original:token.original,sourceStart:token.sourceStart,sourceEnd:token.sourceEnd,asrTokenIds:[],start:null,end:null,timingSource:"unresolved",matchStatus:"unmatched",similarity:0,estimated:false,needsReview:true} as AlignedScriptToken));
 const matched=alignedTokens.filter(t=>t.matchStatus!=="unmatched").length,timing=alignedTokens.filter(t=>t.start!==null&&t.end!==null).length,estimated=alignedTokens.filter(t=>t.estimated).length,total=alignedTokens.length,warnings:string[]=[];
 if(total-matched)warnings.push(`มีข้อความ ${total-matched} ส่วนที่ไม่พบในเสียงพากย์`);
 if(sequence.unmatchedAsrIndexes.length)warnings.push(`เสียงมีข้อความเพิ่ม ${sequence.unmatchedAsrIndexes.length} ส่วนที่ไม่มีในบทต้นฉบับ`);
 if(sequence.numericMismatchPairs.length)warnings.push("พบตัวเลขหรือราคาที่อาจไม่ตรงกับเสียงพากย์");
 if(estimated)warnings.push(`มีเวลาโดยประมาณ ${estimated} ส่วนจากขอบเขตเสียง`);
 if(timing<total)warnings.push("บางข้อความยังไม่มี Timing Evidence ที่เชื่อถือได้");
 return{originalScript:input.originalScript,actualTranscript:input.transcript,alignedTokens,matchedTokenCount:matched,unmatchedTokenCount:total-matched,estimatedTokenCount:estimated,timingCount:timing,coverage:total?matched/total:0,timingCoverage:total?timing/total:0,estimatedRatio:total?estimated/total:0,warnings,numericMismatches:sequence.numericMismatchPairs,unmatchedTranscript:sequence.unmatchedAsrIndexes.map(i=>asrTokens[i]?.text).filter(Boolean),timingMode:useWords?"word":"segment"};
}
