import{graphemeSegments}from "../subtitles";export const THAI_DIGITS="๐๑๒๓๔๕๖๗๘๙";export function normalizeThaiDigits(s:string):string{return s.replace(/[๐-๙]/gu,d=>String(THAI_DIGITS.indexOf(d)));}export function normalizeForMatch(s:string):string{return normalizeThaiDigits(s).normalize("NFC").toLocaleLowerCase("th-TH").replace(/[\u200B-\u200D\uFEFF]/gu,"").replace(/\s+/gu,"").replace(/[^\p{L}\p{M}\p{N}+\-.%]/gu,"");}const W:Array<[string,number|"ten"|"hundred"|"thousand"|"ten-thousand"|"hundred-thousand"|"million"]>=[["ศูนย์",0],["หนึ่ง",1],["เอ็ด",1],["สอง",2],["ยี่",2],["สาม",3],["สี่",4],["ห้า",5],["หก",6],["เจ็ด",7],["แปด",8],["เก้า",9],["สิบ","ten"],["ร้อย","hundred"],["พัน","thousand"],["หมื่น","ten-thousand"],["แสน","hundred-thousand"],["ล้าน","million"]];const L=[...W].sort((a,b)=>b[0].length-a[0].length);function thaiInt(s:string):number|null{let i=0,t=0,sec=0,cur=0,saw=false;while(i<s.length){const x=L.find(([w])=>s.startsWith(w,i));if(!x)return null;i+=x[0].length;if(typeof x[1]==="number"){cur=x[1];saw=true;continue;}const m=x[1]==="ten"?10:x[1]==="hundred"?100:x[1]==="thousand"?1e3:x[1]==="ten-thousand"?1e4:x[1]==="hundred-thousand"?1e5:1e6;if(x[1]==="million"){t+=(sec+(cur||(sec===0?1:0)))*m;sec=0;cur=0;}else{sec+=(cur||1)*m;cur=0;}}return saw?t+sec+cur:null;}export function numericValue(s:string):string|null{
 const v=normalizeThaiDigits(s).normalize("NFC").toLocaleLowerCase("th-TH").replace(/[\s,]/gu,"").replace(/^(?:฿|thb)/u,"").replace(/(?:บาท|thb|฿)$/u,"");
 if(/^\d+(?:\.\d+)?$/u.test(v)){const n=Number(v);return Number.isFinite(n)?String(n):null;}
 const point=v.indexOf("จุด");
 if(point>=0){
  const whole=thaiInt(v.slice(0,point));
  const tail=v.slice(point+4);
  const digits:Array<string>=[];
  let cursor=0;
  while(cursor<tail.length){
   const found=L.find(([word,kind])=>typeof kind==="number"&&tail.startsWith(word,cursor));
   if(!found)return null;
   digits.push(String(found[1]));
   cursor+=found[0].length;
  }
  return whole!==null&&digits.length?String(Number(whole+"."+digits.join(""))):null;
 }
 const n=thaiInt(v);return n===null?null:String(n);
}export function countGraphemes(s:string):number{return graphemeSegments(s).length;}