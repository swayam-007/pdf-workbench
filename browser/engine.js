import * as mupdf from 'mupdf';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

const NUMBER=/^Page\s+\d+\s+(?:of|\/)\s*\d+$/i;
const ID=[1,0,0,1,0,0];
const close=x=>x?.destroy?.();
const trimCache=()=>{if(typeof mupdf.shrinkStore==='function')mupdf.shrinkStore(25);};
const clearCache=()=>{if(typeof mupdf.emptyStore==='function')mupdf.emptyStore();else trimCache();};
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const round=a=>Array.from(a,x=>Math.round(x*1000)/1000);
const overlap=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
const inside=(a,b)=>a[0]>=b[0]&&a[1]>=b[1]&&a[2]<=b[2]&&a[3]<=b[3];
const rect=b=>[b.x,b.y,b.x+b.w,b.y+b.h];
const edge=(r,b,mode)=>r[1]>=b[3]-35||(mode==='all'&&(r[3]<=b[1]+35||r[2]<=b[0]+35||r[0]>=b[2]-35));
const candidates=(s,mode)=>s.lines.filter(l=>NUMBER.test(l.text)&&edge(l.box,s.bounds,mode));
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const hash=async bytes=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
const inputSize=input=>input instanceof Blob?input.size:input.byteLength;
const inputBytes=async input=>input instanceof Blob?new Uint8Array(await input.arrayBuffer()):new Uint8Array(input);
// Random-access input stays outside the WASM heap. MuPDF only reads required ranges.
function open(bytes){
  const blob=bytes instanceof Blob;
  const reader=blob?new FileReaderSync():null;
  const size=inputSize(bytes);
  const stream=new mupdf.Stream({
    fileSize(){return size;},
    read(memory,offset,length,position){
      const count=Math.max(0,Math.min(length,size-position));
      if(!count)return 0;
      const chunk=blob?new Uint8Array(reader.readAsArrayBuffer(bytes.slice(position,position+count))):bytes.subarray(position,position+count);
      memory.set(chunk,offset);return chunk.length;
    },
    close(){bytes=null;}
  });
  let d;
  try{d=mupdf.Document.openDocument(stream,'application/pdf');}finally{close(stream);}
  if(!d.isPDF()||d.needsPassword()){close(d);throw Error('Only unencrypted PDFs are supported.');}
  if(d.countPages()<1||d.countPages()>200){close(d);throw Error('Maximum 200 pages per PDF.');}
  return d;
}
function snapshot(p,source=p){
  const bounds=Array.from(p.getBounds());
  if((bounds[2]-bounds[0])*(bounds[3]-bounds[1])>12000000)throw Error('Page too large for safe browser rendering.');
  const st=source.toStructuredText('preserve-spans');
  try{
    const lines=JSON.parse(st.asJSON()).blocks.filter(b=>b.type==='text').flatMap(b=>b.lines.map(l=>({text:l.text.trim(),box:rect(l.bbox)}))).filter(l=>l.text);
    return {bounds,lines};
  }finally{close(st);}
}
// Release native WASM handles immediately rather than relying on GC.
function mapHandles(items,fn){
  try{return items.map(fn);}finally{for(const item of items)close(item);}
}
function metadata(p){
  const link=mapHandles(p.getLinks(),l=>[round(l.getBounds()),l.getURI()]);
  const ann=mapHandles(p.getAnnotations(),a=>[a.getType(),round(a.getBounds()),a.getContents()]);
  const widgets=mapHandles(p.getWidgets(),w=>[w.getFieldType(),w.getName(),w.getValue(),round(w.getBounds())]);
  const o=p.getObject();
  try{
    const geom=['MediaBox','CropBox','Rotate','UserUnit','BleedBox','TrimBox','ArtBox'].map(k=>{
      const v=o.getInheritable(k);try{return v.toString();}finally{if(!v.isNull())close(v);}
    });
    return {link,ann,widgets,geom};
  }finally{close(o);}
}
async function imageInfo(p,source=p){
  const st=source.toStructuredText('preserve-images');
  const pending=[],result=[];
  try{
    st.walk({onImageBlock:(bbox,matrix,image)=>pending.push({box:round(bbox),matrix:round(matrix),image})});
    // One full-resolution decoded image and digest at a time, avoiding concurrent large allocations.
    for(const item of pending){
      const pix=item.image.toPixmap();let digest,w,h;
      try{w=pix.getWidth();h=pix.getHeight();digest=await hash(pix.getPixels());}
      finally{close(pix);close(item.image);item.image=null;}
      result.push({box:item.box,matrix:item.matrix,w,h,digest});
    }
    return result;
  }finally{for(const item of pending)close(item.image);close(st);}
}
function pixels(p,matrix=ID){
  const pm=p.toPixmap(matrix,mupdf.ColorSpace.DeviceRGB,false,true);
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
// Interpret each PDF page once, then reuse its in-memory display list for
// text extraction, full-resolution image digests and the same 72-DPI rendering.
// Only one display list is kept alive at a time.
async function capturePage(p,progress,i,n,label){
  let list,pixmap;
  try{
    progress('Reading '+label+' page '+i+' / '+n,i,n);
    list=p.toDisplayList(true);
    const info=snapshot(p,list),meta=metadata(p);
    progress('Verifying '+label+' images on page '+i+' / '+n,i,n);
    const images=await imageInfo(p,list);
    progress('Rendering '+label+' page '+i+' / '+n,i,n);
    pixmap=list.toPixmap(ID,mupdf.ColorSpace.DeviceRGB,false);
    return {info,meta,images,pixmap};
  }catch(e){close(pixmap);throw e;}finally{close(list);}
}
function compareCaptured(first,second,mask,progress,i,n){
  // Read both WASM views only after allocations have completed.
  const view=pm=>({w:pm.getWidth(),h:pm.getHeight(),stride:pm.getStride(),x:pm.getX(),y:pm.getY(),bytes:pm.getPixels()});
  progress('Comparing rendered pixels '+i+' / '+n,i,n);
  return outside(view(first),view(second),mask);
}
function blankPixels(a,r,scale=1){
  const x0=Math.floor(r[0]*scale-a.x),x1=Math.ceil(r[2]*scale-a.x);
  const y0=Math.floor(r[1]*scale-a.y),y1=Math.ceil(r[3]*scale-a.y);
  if(x0<0||y0<0||x1>a.w||y1>a.h||x0>=x1||y0>=y1)return false;
  for(let y=y0;y<y1;y++){
    for(let x=x0;x<x1;x++){
      let k=y*a.stride+x*3;
      if(a.bytes[k]!==255||a.bytes[k+1]!==255||a.bytes[k+2]!==255)return false;
    }
  }
  return true;
}
// Search the bottom 35 points only. Never resize a page or overwrite existing content.
async function findFooter(p,s,m,w,oldBoxes){
  const b=s.bounds,footer=[b[0],b[3]-35,b[2],b[3]];
  const occupied=[...s.lines.map(l=>l.box),...m.link.map(x=>x[0]),...m.ann.map(x=>x[1]),...m.widgets.map(x=>x[3]),...(await imageInfo(p)).map(im=>im.box)];
  const low=pixels(p);let high=null;
  const right=b[2]-18-w,center=(b[0]+b[2]-w)/2,left=b[0]+18;
  const trials=[[right,b[3]-15]];
  // Reuse the original number's footer location where possible, including on differently sized pages.
  for(const r of oldBoxes){
    if(!inside(r,footer))continue;
    trials.push([r[2]-w,r[3]-2.5],[r[0],r[3]-2.5]);
  }
  for(const x of [right,center,left])for(const dy of [15,19,12,22,8])trials.push([x,b[3]-dy]);
  for(let x=b[2]-w-5;x>=b[0]+5;x-=5)for(const dy of [15,19,12,22,8])trials.push([x,b[3]-dy]);
  const seen=new Set();
  for(const [x,y] of trials){
    const k=x.toFixed(2)+','+y.toFixed(2);if(seen.has(k))continue;seen.add(k);
    const r=[x-2,y-12,x+w+2,y+4];
    if(!inside(r,footer)||occupied.some(o=>overlap(o,r))||!blankPixels(low,r))continue;
    // Recheck at 144 DPI so small drawing strokes are less likely to be missed.
    high??=pixels(p,[2,0,0,2,0,0]);
    if(!blankPixels(high,r,2))continue;
    return {x,y,alternate:x!==right||y!==b[3]-15};
  }
  throw Error('No clear footer position; no output released.');
}
async function verify(aBytes,bBytes,action,mode,progress){
  const a=open(aBytes),b=open(bBytes),issues=[];let removed=0,added=0,unidentified=0,remaining=0;
  try{
    const n=a.countPages();
    if(n!==b.countPages())return {status:'FAIL',issues:['Page count changed'],pages:n};
    for(let i=0;i<n;i++){
      progress('Verifying page '+(i+1)+' / '+n,i+1,n);
      const p=a.loadPage(i),q=b.loadPage(i);let first,second;
      try{
        first=await capturePage(p,progress,i+1,n,'original');
        second=await capturePage(q,progress,i+1,n,'processed');
        const s=first.info,t=second.info,old=candidates(s,mode),next=candidates(t,mode);
        const fail=x=>issues.push('Page '+(i+1)+': '+x);
        if(!equal(s.bounds,t.bounds))fail('Page dimensions changed');
        const non=(x,nums)=>x.lines.filter(l=>!nums.includes(l)).map(l=>[l.text,round(l.box)]);
        if(!equal(non(s,old),non(t,next)))fail('Non-number text or position changed');
        if(!equal(first.meta,second.meta))fail('Page geometry, links, annotations or widgets changed');
        if(!equal(first.images,second.images))fail('Decoded image data or placement changed');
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
        if(!compareCaptured(first.pixmap,second.pixmap,mask,progress,i+1,n))fail('Rendered pixels changed outside allowed number areas');
      }finally{close(first?.pixmap);close(second?.pixmap);close(p);close(q);trimCache();}
    }
    return {status:issues.length?'FAIL':remaining||(!['add','replace','verify-numbered'].includes(action)&&unidentified)?'REVIEW':'PASS',pages:n,removed,added,remaining,unidentified,issues};
  }finally{close(a);close(b);}
}
export async function run(original,other,action,mode='all',progress=()=>{},editOnly=false){
  if(inputSize(original)>256*1024*1024||(other&&inputSize(other)>256*1024*1024))throw Error('Maximum 256 MiB per PDF.');
  if(action.startsWith('verify'))return {report:await verify(original,other,action,mode,progress)};
  let d=open(original),out,changes=0;
  const notes=[],signaturePages=[],originalNumberBoxes=[],numberPositions=[];
  const n=d.countPages();
  try{
    for(let i=0;i<n;i++){
      progress('Inspecting page '+(i+1)+' / '+n,i+1,n);
      const p=d.loadPage(i);
      try{
        const s=snapshot(p),all=candidates(s,'all'),nums=candidates(s,mode);
        originalNumberBoxes[i]=all.map(l=>l.box);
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
      }finally{close(p);if(inputSize(original)>=32*1024*1024)clearCache();else if(i%4===3)trimCache();}
    }
    progress('Releasing cached resources before saving',n,n);
    clearCache();
    progress('Saving edited PDF',n,n);
    if(changes){
      const buf=d.saveToBuffer('garbage=0');
      try{close(d);d=null;clearCache();out=new Uint8Array(buf.asUint8Array());}finally{close(buf);}
    }else out=await inputBytes(original);
  }finally{close(d);clearCache();}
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
          let position;
          try{position=await findFooter(p,s,m,w,originalNumberBoxes[i]||[]);}catch(e){
            if(String(e.message).startsWith('No clear footer position'))throw Error('No clear footer position on page '+(i+1)+'; no output released.');
            throw e;
          }
          const {x,y,alternate}=position;
          numberPositions.push({page:i+1,x,y,alternate});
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
      out=await lib.save({useObjectStreams:false,addDefaultPage:false,updateFieldAppearances:false});
    }finally{close(d);}
  }
  const editInfo={changes,notes,numberPositions,signaturePages};
  if(editOnly)return {bytes:out,editInfo};
  return finalize(original,out,action,mode,editInfo,progress);
}
export async function finalize(original,out,action,mode,editInfo,progress=()=>{}){
  const {changes,notes,numberPositions,signaturePages}=editInfo;
  const report=await verify(original,out,action,action==='remove'?mode:'all',progress);
  if(action==='remove'&&report.removed!==changes){report.status='FAIL';report.issues.push('Removal count mismatch');}
  report.notes=notes;
  report.numberPositions=numberPositions;
  report.signaturePages=signaturePages;
  report.warnings=signaturePages.length?['Signature fields detected on page(s) '+signaturePages.join(', ')+'. Visible appearances and field properties are checked, but editing may invalidate cryptographic signatures. Retain the original signed PDF.']:[];
  if(notes.length&&report.status==='PASS')report.status='REVIEW';
  return {report,bytes:report.status==='FAIL'?null:out};
}
