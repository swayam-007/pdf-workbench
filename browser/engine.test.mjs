import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts,rgb,degrees,PDFName,PDFString} from 'pdf-lib';
import {run} from './engine.js';
async function fixture({n=2,numbered=true,blocked=false,modified=false,rotated=false}={}){
 const d=await PDFDocument.create();const font=await d.embedFont(StandardFonts.Helvetica);
 for(let i=0;i<n;i++){const p=d.addPage([612,792]);p.drawText(modified?'Changed body':'Engineering test document',{x:50,y:720,size:12,font});p.drawRectangle({x:50,y:500,width:150,height:50,color:rgb(.2,.4,.6)});if(numbered)p.drawText('Page '+(i+8)+' of '+(n+9),{x:505,y:15,size:9,font});if(blocked)p.drawText('Footer content must remain',{x:450,y:15,size:9,font});if(rotated)p.setRotation(degrees(90));}
 return d.save();
}
test('remove numbers and keep body',async()=>{const a=await fixture();const r=await run(a,null,'remove');assert.equal(r.report.status,'PASS');assert.equal(r.report.removed,2);assert.ok(r.bytes);});
test('add sequential numbers',async()=>{const r=await run(await fixture({numbered:false}),null,'add');assert.equal(r.report.status,'PASS');assert.equal(r.report.added,2);});
test('replace old numbers',async()=>{const r=await run(await fixture(),null,'replace');assert.equal(r.report.status,'PASS');assert.equal(r.report.added,2);});
test('add numbers using alternate clear footer when bottom right is occupied',async()=>{
 const r=await run(await fixture({numbered:false,blocked:true}),null,'add');
 assert.equal(r.report.status,'PASS');assert.equal(r.report.added,2);assert.ok(r.bytes);
 assert.equal(r.report.numberPositions.length,2);assert.ok(r.report.numberPositions.every(p=>p.alternate));
});
test('replace old numbers and find a clear position on one page with an occupied bottom right',async()=>{
 const d=await PDFDocument.create(),font=await d.embedFont(StandardFonts.Helvetica);
 for(let i=0;i<4;i++){
  const p=d.addPage([612,792]);p.drawText('Engineering body text',{x:50,y:700,size:12,font});
  p.drawText('Page '+(i+4)+' of 9',{x:60,y:15,size:9,font});
  if(i===3)p.drawText('Original footer content must remain',{x:440,y:15,size:9,font});
 }
 const r=await run(await d.save(),null,'replace');
 assert.equal(r.report.status,'PASS');assert.equal(r.report.removed,4);assert.equal(r.report.added,4);
 assert.ok(r.report.numberPositions[3].alternate);assert.ok(r.bytes);
});
test('reject when the entire bottom margin is occupied',async()=>{
 const d=await PDFDocument.create(),p=d.addPage([612,792]);p.drawRectangle({x:0,y:0,width:612,height:35,color:rgb(0,0,0)});
 const bytes=await d.save();
 await assert.rejects(()=>run(bytes,null,'add'),/No clear footer position on page 1/);
});
test('reject changed body',async()=>{const r=await run(await fixture(),await fixture({modified:true}),'verify');assert.equal(r.report.status,'FAIL');});
test('reject excess pages',async()=>{await assert.rejects(async()=>run(await fixture({n:201}),null,'remove'),/200/);});

test('remove page numbers from a PDF containing a signature widget',async()=>{
 const d=await PDFDocument.load(await fixture());const p=d.getPage(0);
 const field=d.context.obj({Type:PDFName.of('Annot'),Subtype:PDFName.of('Widget'),FT:PDFName.of('Sig'),T:PDFString.of('ApprovalSignature'),Rect:[50,300,230,340],P:p.ref,F:4});
 const ref=d.context.register(field);d.getForm().acroForm.addField(ref);p.node.addAnnot(ref);
 const original=await d.save({updateFieldAppearances:false});
 const result=await run(original,null,'remove');assert.equal(result.report.status,'PASS');assert.equal(result.report.removed,2);assert.ok(result.bytes);assert.deepEqual(result.report.signaturePages,[1]);
 const output=await PDFDocument.load(result.bytes);assert.equal(output.getForm().getSignature('ApprovalSignature').getName(),'ApprovalSignature');
});

test('batch ZIP preserves PDF bytes and original filenames',async()=>{
 const {makeZip,crc32}=await import('./batch-zip.js');
 assert.equal(crc32(new TextEncoder().encode('123456789')),0xcbf43926);
 const a=await fixture(),b=await fixture({n:3});
 const zip=new Uint8Array(await makeZip([{name:'First document.pdf',bytes:a},{name:'Second document.pdf',bytes:b}]).arrayBuffer());
 const v=new DataView(zip.buffer),dec=new TextDecoder();let offset=0;
 for(const [name,bytes] of [['First document.pdf',a],['Second document.pdf',b]]){
  assert.equal(v.getUint32(offset,true),0x04034b50);
  const size=v.getUint32(offset+18,true),len=v.getUint16(offset+26,true);
  assert.equal(dec.decode(zip.subarray(offset+30,offset+30+len)),'Processed PDFs/'+name);
  assert.equal(size,bytes.length);
  assert.deepEqual(zip.subarray(offset+30+len,offset+30+len+size),bytes);
  offset+=30+len+size;
 }
 assert.equal(v.getUint32(offset,true),0x02014b50);
 assert.equal(v.getUint32(zip.length-22,true),0x06054b50);
 assert.equal(v.getUint16(zip.length-12,true),2);
});

test('image-heavy 86-page removal retains full verification',async()=>{
 const {deflateSync}=await import('node:zlib');
 const {crc32}=await import('./batch-zip.js');
 const chunk=(type,data)=>{
  const t=Buffer.from(type),head=Buffer.alloc(4),tail=Buffer.alloc(4);
  head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(Buffer.concat([t,data])));
  return Buffer.concat([head,t,data,tail]);
 };
 const w=512,h=512,header=Buffer.alloc(13);header.writeUInt32BE(w,0);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
 const raw=Buffer.alloc(h*(w*3+1));
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const k=y*(w*3+1)+1+x*3;raw[k]=x%256;raw[k+1]=y%256;raw[k+2]=(x*y)%256;}
 const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
 const d=await PDFDocument.create(),font=await d.embedFont(StandardFonts.Helvetica),im=await d.embedPng(png);
 for(let i=0;i<86;i++){const p=d.addPage([612,792]);p.drawImage(im,{x:40,y:220,width:530,height:430});p.drawText('Inspection record '+i,{x:40,y:700,size:12,font});p.drawText('Page '+(i+1)+' of 86',{x:505,y:15,size:9,font});}
 const start=performance.now(),r=await run(await d.save(),null,'remove');
 console.log('86-page synthetic image batch verified in '+((performance.now()-start)/1000).toFixed(2)+' seconds');
 assert.equal(r.report.status,'PASS',JSON.stringify(r.report.issues));assert.equal(r.report.removed,86);assert.ok(r.bytes);
});

test('verification rejects a changed vector drawing even when text is identical',async()=>{
 const a=await fixture();const d=await PDFDocument.load(a);
 d.getPage(0).drawRectangle({x:150,y:520,width:20,height:10,color:rgb(1,0,0)});
 const b=await d.save({updateFieldAppearances:false});
 const r=await run(a,b,'verify');
 assert.equal(r.report.status,'FAIL');
 assert.ok(r.report.issues.some(x=>x.includes('Rendered pixels changed')));
});
test('verification rejects a changed embedded image even with the same placement',async()=>{
 const {deflateSync}=await import('node:zlib');
 const {crc32}=await import('./batch-zip.js');
 function png(color){
  const chunk=(type,data)=>{const t=Buffer.from(type),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(Buffer.concat([t,data])));return Buffer.concat([head,t,data,tail]);};
  const ih=Buffer.alloc(13);ih.writeUInt32BE(2,0);ih.writeUInt32BE(1,4);ih[8]=8;ih[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',deflateSync(Buffer.from([0,...color,...color]))),chunk('IEND',Buffer.alloc(0))]);
 }
 async function doc(color){
  const d=await PDFDocument.load(await fixture());const im=await d.embedPng(png(color));
  d.getPage(0).drawImage(im,{x:50,y:300,width:120,height:60});return d.save();
 }
 const r=await run(await doc([20,40,60]),await doc([20,40,61]),'verify');
 assert.equal(r.report.status,'FAIL');assert.ok(r.report.issues.some(x=>x.includes('Decoded image data or placement changed')));
});
