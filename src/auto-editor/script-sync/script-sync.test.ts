import{describe,expect,it}from"vitest";import{normalizeForMatch,normalizeThaiDigits,numericValue}from"./normalize-thai";import{MAX_SCRIPT_FILE_BYTES,stripUtf8Bom}from"./script-input";import{tokenizeScript}from"./script-tokenizer";import{alignScriptToTranscript}from"./script-alignment";import{alignTokenSequence}from"./sequence-alignment";import{CAPTION_PRESETS,createCaptionSettings,validateCaptionSettings}from"./caption-presets";import{createCaptionBlocks}from"./caption-segmentation";import{validateCaptionBlocks}from"./caption-validation";const words=[{id:"1",text:"วันนี้",start:.1,end:.5,source:"asr-word"as const},{id:"2",text:"เรา",start:.5,end:.72,source:"asr-word"as const},{id:"3",text:"มี",start:.72,end:.9,source:"asr-word"as const},{id:"4",text:"กระเป๋า",start:.9,end:1.45,source:"asr-word"as const},{id:"5",text:"กบ",start:1.45,end:1.75,source:"asr-word"as const},{id:"6",text:"ราคา",start:1.9,end:2.2,source:"asr-word"as const},{id:"7",text:"เก้าสิบเก้า",start:2.2,end:2.9,source:"asr-word"as const},{id:"8",text:"บาท",start:2.9,end:3.2,source:"asr-word"as const}];describe("script text file input",()=>{it("strips a UTF-8 BOM without trimming source content",()=>{expect(stripUtf8Bom("\uFEFFบทพูด\n  ต่อ")).toBe("บทพูด\n  ต่อ");expect(stripUtf8Bom("บทพูด")).toBe("บทพูด");});it("sets a finite TXT size limit",()=>{expect(MAX_SCRIPT_FILE_BYTES).toBe(1_000_000);});});
describe("Thai script sync",()=>{it("keeps Thai digits and arithmetic signs",()=>{expect(normalizeThaiDigits("๙๙ + ๗")).toBe("99 + 7");expect(normalizeForMatch("T10 + 7")).toContain("+");expect(numericValue("เก้าจุดเก้าเก้า")).toBe("9.99");});it("parses Thai spoken values",()=>{expect(numericValue("เก้าสิบเก้าบาท")).toBe("99");expect(numericValue("หนึ่งพันสองร้อยเก้าสิบเก้าบาท")).toBe("1299");expect(numericValue("9.99 บาท")).toBe("9.99");expect(numericValue("เก้าจุดเก้าเก้า")).toBe("9.99");});it("protects prices and product phrases with original offsets",()=>{const s="วันนี้มี 1,299 บาท และ TikTok Shop กับ T10 + 7",t=tokenizeScript(s);for(const v of["1,299 บาท","TikTok Shop","T10 + 7"])expect(t.some(x=>x.original===v&&x.protected)).toBe(true);const p=t.find(x=>x.original==="1,299 บาท")!;expect(s.slice(p.sourceStart,p.sourceEnd)).toBe(p.original);});it("aligns spoken Thai price to original digits",()=>{const r=alignScriptToTranscript({originalScript:"วันนี้เรามีกระเป๋ากบราคา 99 บาท",transcript:"วันนี้ เรา มี กระเป๋า กบ ราคา เก้าสิบเก้า บาท",words,segments:[],duration:4});expect(r.coverage).toBeGreaterThan(.8);expect(r.numericMismatches).toHaveLength(0);expect(r.alignedTokens.some(x=>x.original==="99 บาท"&&x.start!==null)).toBe(true);});it("flags price mismatch without rewriting script",()=>{const r=alignScriptToTranscript({originalScript:"ราคา 199 บาท",transcript:"ราคาสองร้อยเก้าสิบเก้าบาท",words:[{id:"p",text:"ราคา",start:.1,end:.4,source:"asr-word"},{id:"n",text:"สองร้อยเก้าสิบเก้าบาท",start:.4,end:1.4,source:"asr-word"}],segments:[],duration:2});expect(r.originalScript).toBe("ราคา 199 บาท");expect(r.numericMismatches.length).toBeGreaterThan(0);});it("leaves words absent from audio unresolved",()=>{const r=alignScriptToTranscript({originalScript:"วันนี้เรามีกระเป๋ากบสุดน่ารัก",transcript:"วันนี้ เรา มี กระเป๋า กบ",words,segments:[],duration:4});expect(r.unmatchedTokenCount).toBeGreaterThan(0);expect(r.alignedTokens.some(x=>x.timingSource==="unresolved")).toBe(true);});it("does not fabricate timings when no evidence exists",()=>{const r=alignScriptToTranscript({originalScript:"กระเป๋ากบราคา 99 บาท",transcript:"กระเป๋ากบราคาเก้าสิบเก้าบาท",words:[],segments:[],duration:4});expect(r.timingMode).toBe("unavailable");expect(r.timingCount).toBe(0);});it("preserves long segment boundaries and marks internal times estimated",()=>{const r=alignScriptToTranscript({originalScript:"นี่คือข้อความทดสอบ",transcript:"นี่คือข้อความทดสอบ",words:[],segments:[{id:"s",text:"นี่คือข้อความทดสอบ",start:1.2,end:5.8,source:"asr-segment"}],duration:8});expect(r.timingMode).toBe("segment");expect(r.alignedTokens.length).toBeGreaterThan(1);expect(r.alignedTokens.every(x=>x.timingSource==="segment-estimated")).toBe(true);expect(Math.min(...r.alignedTokens.map(x=>x.start??99))).toBeCloseTo(1.2);expect(Math.max(...r.alignedTokens.map(x=>x.end??0))).toBeCloseTo(5.8);});it("does not merge unresolved script text into a caption between timed anchors",()=>{
 const r=alignScriptToTranscript({
  originalScript:"วันนี้ EXTRA ราคา",
  transcript:"วันนี้ ราคา",
  words:[
   {id:"a",text:"วันนี้",start:.1,end:.5,source:"asr-word"},
   {id:"b",text:"ราคา",start:1,end:1.4,source:"asr-word"},
  ],
  segments:[],duration:2,
 });
 const captions=createCaptionBlocks(r,CAPTION_PRESETS.natural);
 expect(captions.some(item=>item.text.includes("EXTRA"))).toBe(false);
 expect(r.alignedTokens.some(item=>item.original==="EXTRA"&&item.timingSource==="unresolved")).toBe(true);
});
it("marks a partial Script match inside a multi-token Segment as estimated and reviewable",()=>{
 const r=alignScriptToTranscript({
  originalScript:"วันนี้",
  transcript:"วันนี้มี",
  words:[],
  segments:[{id:"seg-extra",text:"วันนี้มี",start:.2,end:2.2,source:"asr-segment"}],
  duration:3,
 });
 expect(r.timingMode).toBe("segment");
 expect(r.alignedTokens[0].estimated).toBe(true);
 expect(r.alignedTokens[0].timingSource).toBe("segment-estimated");
 expect(r.alignedTokens[0].needsReview).toBe(true);
});
it("clamps caption presets and custom settings",()=>{expect(CAPTION_PRESETS.tiktok.maxGraphemes).toBe(16);expect(CAPTION_PRESETS.natural.maxLines).toBe(2);const v=validateCaptionSettings({...createCaptionSettings("custom"),targetMaxWords:99,maxGraphemes:1,pauseThreshold:9});expect(v.targetMaxWords).toBe(12);expect(v.maxGraphemes).toBe(4);expect(v.pauseThreshold).toBe(1.5);});it("segments only evidence-backed tokens and validates ids and time windows",()=>{const r=alignScriptToTranscript({originalScript:"นี่คือข้อความทดสอบ",transcript:"นี่คือข้อความทดสอบ",words:[],segments:[{id:"s",text:"นี่คือข้อความทดสอบ",start:1.2,end:5.8,source:"asr-segment"}],duration:8});const c=createCaptionBlocks(r,CAPTION_PRESETS.natural);expect(c.length).toBeGreaterThan(0);expect(c.every(x=>x.estimated&&x.end<=5.8)).toBe(true);expect(validateCaptionBlocks(r,c).valid).toBe(true);});});
describe("sequence alignment cardinality",()=>{
 const makeScript=(values:string[])=>values.map((original,index)=>({id:`s-${index}`,original,normalized:normalizeForMatch(original),sourceStart:index,sourceEnd:index+1,protected:false,alternatives:[],numericValue:null}));
 const makeAsr=(values:string[])=>values.map((text,index)=>({id:`a-${index}`,text,normalized:normalizeForMatch(text),start:index,end:index+0.5,source:"asr-word" as const}));
 it("matches one script token to multiple ASR words",()=>{
  const result=alignTokenSequence(makeScript(["สั่งซื้อ"]),makeAsr(["สั่ง","ซื้อ"]));
  expect(result.groups.flatMap(group=>group.scriptIndexes)).toEqual([0]);
  expect(result.groups.flatMap(group=>group.asrIndexes)).toEqual([0,1]);
 });
 it("matches multiple script tokens to one ASR word",()=>{
  const result=alignTokenSequence(makeScript(["สั่ง","ซื้อ"]),makeAsr(["สั่งซื้อ"]));
  expect(result.groups.flatMap(group=>group.scriptIndexes)).toEqual([0,1]);
  expect(result.groups.flatMap(group=>group.asrIndexes)).toEqual([0]);
 });
 it("preserves order and count when a word is repeated",()=>{
  const result=alignTokenSequence(makeScript(["ซื้อ","ซื้อ","ซื้อ"]),makeAsr(["ซื้อ","ซื้อ","ซื้อ"]));
  expect(result.groups.flatMap(group=>group.scriptIndexes)).toEqual([0,1,2]);
  expect(result.groups.flatMap(group=>group.asrIndexes)).toEqual([0,1,2]);
 });
});
