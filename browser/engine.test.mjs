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
test('reject occupied footer',async()=>{await assert.rejects(()=>runPromise(),/occupied/);async function runPromise(){return run(await fixture({numbered:false,blocked:true}),null,'add');}});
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
