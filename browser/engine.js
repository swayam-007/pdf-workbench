import * as mupdf from 'mupdf';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

const NUMBER=/^Page\s+\d+\s+(?:of|\/)\s*\d+$/i;
const ID=[1,0,0,1,0,0];
const close=x=>x?.destroy?.();
const trimCache=()=>{if(typeof mupdf.shrinkStore==='function')mupdf.shrinkStore(50);};
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const round=a=>Array.from(a,x=>Math.round(x*1000)/1000);
const overlap=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
const inside=(a,b)=>a[0]>=b[0]&&a[1]>=b[1]&&a[2]<=b[2]&&a[3]<=b[3];
const rect=b=>[b.x,b.y,b.x+b.w,b.y+b.h];
const edge=(r,b,mode)=>r[1]>=b[3]-35||(mode==='all'&&(r[3]<=b[1]+35||r[2]<=b[0]+35||r[0]>=b[2]-35));
const candidates=(s,mode)=>s.lines.filter(l=>NUMBER.test(l.text)&&edge(l.box,s.bounds,mode));
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const hash=async bytes=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
function open(bytes){
  let d=mupdf.Document.openDocument(bytes,'application/pdf');
  if(!d.isPDF()||d.needsPassword()){close(d);throw Error('Only unencrypted PDFs are supported.');}
  if(d.countPages()<1||d.countPages()>200){close(d);throw Error('Maximum 200 pages per PDF.');}
  return d;
}
function snapshot(p){
  const bounds=Array.from(p.getBounds());
  if((bounds[2]-bounds[0])*(bounds[3]-bounds[1])>12000000)throw Error('Page too large for safe browser rendering.');
  const st=p.toStructuredText('preserve-spans');
  try{
    const lines=JSON.parse(st.asJSON()).blocks.filter(b=>b.type==='text').flatMap(b=>b.lines.map(l=>({text:l.text.trim(),box:rect(l.bbox)}))).filter(l=>l.text);
    return {bounds,lines};
  }finally{close(st);}
}
function metadata(p){
  const link=p.getLinks().map(l=>[round(l.getBounds()),l.getURI()]);
  const ann=p.getAnnotations().map(a=>[a.getType(),round(a.getBounds()),a.getContents()]);
  const widgets=p.getWidgets().map(w=>[w.getFieldType(),w.getName(),w.getValue(),round(w.getBounds())]);
  const o=p.getObject();
  const geom=['MediaBox','CropBox','Rotate','UserUnit','BleedBox','TrimBox','ArtBox'].map(k=>o.getInheritable(k).toString());
  return {link,ann,widgets,geom};
}
async function imageInfo(p){
  const st=p.toStructuredText('preserve-images');
  const images=[];
  try{
    st.walk({onImageBlock:(bbox,matrix,image)=>{
      const pix=image.toPixmap();
      try{const bytes=new Uint8Array(pix.getPixels());images.push({box:round(bbox),matrix:round(matrix),w:pix.getWidth(),h:pix.getHeight(),digest:hash(bytes)});}finally{close(pix);}
    }});
    return await Promise.all(images.map(async x=>({...x,digest:await x.digest})));
  }finally{close(st);}
}
function pixels(p){
  const pm=p.toPixmap(ID,mupdf.ColorSpace.DeviceRGB,false,true);
  try{return {w:pm.getWidth(),h:pm.getHeight(),stride:pm.getStride(),x:pm.getX(),y:pm.getY(),bytes:new Uint8Array(pm.getPixels())};}finally{close(pm);}
}
// Compare exact RGB bytes in 32-bit chunks where aligned, without lowering DPI.
function sameRange(a,b,start,end,aw,bw){
  while(start<end&&(start&3)){if(a[start]!==b[start])return false;start++;}
  let k=start>>>2,stop=end>>>2;
  while(k<stop){if(aw[k]!==bw[k])return false;k++;}
  start=stop*4>start?stop*4:start;
  while(start<end){if(a[start]!==b[start])return false;start++;}
  return true;
}
function outside(a,b,mask){
  if(!equal([a.w,a.h,a.stride,a.x,a.y],[b.w,b.h,b.stride,b.x,b.y]))return false;
  const aw=new Uint32Array(a.bytes.buffer,a.bytes.byteOffset,Math.floor(a.bytes.byteLength/4));
  const bw=new Uint32Array(b.bytes.buffer,b.bytes.byteOffset,Math.floor(b.bytes.byteLength/4));
  if(!mask.length)return sameRange(a.bytes,b.bytes,0,a.bytes.length,aw,bw);
  for(let y=0;y<a.h;y++){
    const intervals=mask.filter(r=>y+a.y>=r[1]-2&&y+a.y<=r[3]+2).map(r=>[Math.max(0,Math.floor(r[0]-a.x-2)),Math.min(a.w,Math.ceil(r[2]-a.x+2))]).sort((a,b)=>a[0]-b[0]);
    let x=0;
    for(const [s,e] of [...intervals,[a.w,a.w]]){
      if(s>x&&!sameRange(a.bytes,b.bytes,y*a.stride+x*3,y*a.stride+s*3,aw,bw))return false;
      x=Math.max(x,e);
    }
  }
  return true;
}
function blank(p,r){
  const a=pixels(p);
  for(let y=Math.max(0,Math.floor(r[1]-a.y));y<Math.min(a.h,Math.ceil(r[3]-a.y));y++){
    for(let x=Math.max(0,Math.floor(r[0]-a.x));x<Math.min(a.w,Math.ceil(r[2]-a.x));x++){
      let k=y*a.stride+x*3;
      if(a.bytes[k]!==255||a.bytes[k+1]!==255||a.bytes[k+2]!==255)return false;
    }
  }
  return true;
}
async function verify(aBytes,bBytes,action,mode,progress){
  const a=open(aBytes),b=open(bBytes),issues=[];let removed=0,added=0,unidentified=0,remaining=0;
  try{
    const n=a.countPages();
    if(n!==b.countPages())return {status:'FAIL',issues:['Page count changed'],pages:n};
    for(let i=0;i<n;i++){
      progress('Verifying page '+(i+1)+' / '+n,i+1,n);
      const p=a.loadPage(i),q=b.loadPage(i);
      try{
        const s=snapshot(p),t=snapshot(q),old=candidates(s,mode),next=candidates(t,mode);
        const fail=x=>issues.push('Page '+(i+1)+': '+x);
        if(!equal(s.bounds,t.bounds))fail('Page dimensions changed');
        const non=(x,nums)=>x.lines.filter(l=>!nums.includes(l)).map(l=>[l.text,round(l.box)]);
        if(!equal(non(s,old),non(t,next)))fail('Non-number text or position changed');
        if(!equal(metadata(p),metadata(q)))fail('Page geometry, links, annotations or widgets changed');
        progress('Verifying images on page '+(i+1)+' / '+n,i+1,n);
        if(!equal(await imageInfo(p),await imageInfo(q)))fail('Decoded image data or placement changed');
        const numbered=action==='add'||action==='replace'||action==='verify-numbered';
        const same=(x,y)=>x.text===y.text&&equal(round(x.box),round(y.box));
        let mask=old.filter(x=>!next.some(y=>same(x,y))).map(x=>x.box);
        removed+=mask.length;
        if(!old.length)unidentified++;
        if(numbered){
          const expected='Page '+(i+1)+' of '+n;
          const footer=[t.bounds[0],t.bounds[3]-35,t.bounds[2],t.bounds[3]];
          if(next.length!==1||next[0].text!==expected||!inside(next[0].box,footer))fail('Expected exactly one sequential footer number');
          else {added++;if(!old.some(x=>same(x,next[0])))mask.push(next[0].box);}
        }else{
          remaining+=next.length;
          if(next.some(x=>!old.some(y=>same(x,y))))fail('Unexpected new numbering');
        }
        progress('Comparing rendered page '+(i+1)+' / '+n,i+1,n);
        if(!outside(pixels(p),pixels(q),mask))fail('Rendered pixels changed outside allowed number areas');
      }finally{close(p);close(q);if(i%4===3)trimCache();}
    }
    return {status:issues.length?'FAIL':remaining||(!['add','replace','verify-numbered'].includes(action)&&unidentified)?'REVIEW':'PASS',pages:n,removed,added,remaining,unidentified,issues};
  }finally{close(a);close(b);}
}
export async function run(original,other,action,mode='all',progress=()=>{}){
  if(original.byteLength>256*1024*1024||other?.byteLength>256*1024*1024)throw Error('Maximum 256 MiB per PDF.');
  if(action.startsWith('verify'))return {report:await verify(original,other,action,mode,progress)};
  let d=open(original),out,changes=0;
  const notes=[],signaturePages=[];
  const n=d.countPages();
  try{
    for(let i=0;i<n;i++){
      progress('Inspecting page '+(i+1)+' / '+n,i+1,n);
      const p=d.loadPage(i);
      try{
        const s=snapshot(p),all=candidates(s,'all'),nums=candidates(s,mode);
        const m=metadata(p);
        if(m.widgets.some(w=>/signature|^sig$/i.test(String(w[0]))))signaturePages.push(i+1);
        if(action==='add'&&all.length)throw Error('Existing page numbers found. Choose Replace.');
        if(action==='add'||!nums.length)continue;
        if(m.ann.some(a=>/redact/i.test(a[0]))){
          notes.push('Page '+(i+1)+': existing redaction annotation; skipped to avoid applying unrelated redactions.');
          continue;
        }
        let safe=0;
        for(const l of nums){
          if(s.lines.some(x=>x!==l&&overlap(x.box,l.box))||[...m.link.map(x=>x[0]),...m.ann.map(x=>x[1]),...m.widgets.map(x=>x[3])].some(x=>overlap(x,l.box))){
            notes.push('Page '+(i+1)+': page number overlaps other text or an interactive field; left unchanged.');
            continue;
          }
          const a=p.createAnnotation('Redact');a.setRect(l.box);close(a);safe++;
        }
        if(safe){p.applyRedactions(false,0,0,0);changes+=safe;}
      }finally{close(p);}
    }
    progress('Saving edited PDF',n,n);
    if(changes){const buf=d.saveToBuffer('garbage=0');try{out=new Uint8Array(buf.asUint8Array());}finally{close(buf);}}else out=new Uint8Array(original);
  }finally{close(d);trimCache();}
  if(action==='add'||action==='replace'){
    d=open(out);
    try{
      const lib=await PDFDocument.load(out,{updateMetadata:false});
      const font=await lib.embedFont(StandardFonts.Helvetica);
      for(let i=0;i<n;i++){
        progress('Adding number '+(i+1)+' / '+n,i+1,n);
        const p=d.loadPage(i),lp=lib.getPage(i);
        try{
          const s=snapshot(p),m=metadata(p);
          if(candidates(s,'all').length)throw Error('Old number remains on page '+(i+1));
          const text='Page '+(i+1)+' of '+n,w=font.widthOfTextAtSize(text,9),b=s.bounds;
          const x=b[2]-18-w,y=b[3]-15,r=[x-2,y-12,x+w+2,y+4];
          if(!inside(r,b)||s.lines.some(l=>overlap(l.box,r))||[...m.link.map(x=>x[0]),...m.ann.map(x=>x[1]),...m.widgets.map(x=>x[3])].some(z=>overlap(z,r))||(await imageInfo(p)).some(im=>overlap(im.box,r))||!blank(p,r))throw Error('Footer is occupied on page '+(i+1)+'; no output released.');
          const crop=lp.getCropBox(),rotation=((lp.getRotation().angle%360)+360)%360;
          let px,py;
          if(rotation===0){px=crop.x+x-b[0];py=crop.y+crop.height-(y-b[1]);}
          else if(rotation===90){px=crop.x+y-b[1];py=crop.y+x-b[0];}
          else if(rotation===180){px=crop.x+crop.width-(x-b[0]);py=crop.y+y-b[1];}
          else if(rotation===270){px=crop.x+crop.width-(y-b[1]);py=crop.y+crop.height-(x-b[0]);}
          else throw Error('Unsupported page rotation');
          lp.drawText(text,{x:px,y:py,font,size:9,rotate:degrees(rotation),color:rgb(0,0,0)});
        }finally{close(p);}
      }
      out=await lib.save({useObjectStreams:false,addDefaultPage:false});
    }finally{close(d);}
  }
  const report=await verify(original,out,action,action==='remove'?mode:'all',progress);
  if(action==='remove'&&report.removed!==changes){report.status='FAIL';report.issues.push('Removal count mismatch');}
  report.notes=notes;
  report.signaturePages=signaturePages;
  report.warnings=signaturePages.length?['Signature fields detected on page(s) '+signaturePages.join(', ')+'. Visible appearances and field properties are checked, but editing may invalidate cryptographic signatures. Retain the original signed PDF.']:[];
  if(notes.length&&report.status==='PASS')report.status='REVIEW';
  return {report,bytes:report.status==='FAIL'?null:out};
}
