import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts,PDFName} from 'pdf-lib';
const base=resolve('dist');
const headers={
 'Content-Security-Policy':"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; style-src 'self'; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
 'X-Content-Type-Options':'nosniff'
};
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm'};
const server=createServer(async(req,res)=>{
 try{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=resolve(base,'.'+(pathname==='/'?'/index.html':pathname));
  if(!file.startsWith(base+'/')){res.writeHead(403);res.end();return;}
  const body=await readFile(file);
  res.writeHead(200,{...headers,'Content-Type':types[extname(file)]||'application/octet-stream'});res.end(body);
 }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 const page=await browser.newPage();
 const requests=[];
 page.on('request',req=>requests.push({method:req.method(),url:req.url()}));
 page.on('console',msg=>console.log('browser:',msg.text()));
 page.on('pageerror',e=>console.error('page error:',e));
 page.on('requestfailed',r=>console.error('request failed:',r.url(),r.failure()));
 const d=await PDFDocument.create(),font=await d.embedFont(StandardFonts.Helvetica);
 for(let i=0;i<3;i++){const p=d.addPage([612,792]);p.drawText('Original engineering text',{x:50,y:700,font,size:12});p.drawText('Page '+(i+7)+' of 10',{x:505,y:15,font,size:9});}
 const bytes=await d.save();
 await page.goto('http://127.0.0.1:'+server.address().port);
 await page.locator('#files').setInputFiles({name:'smoke.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)});
 await page.locator('#start').click();
 await page.locator('#start').waitFor({state:'visible'});
 await page.waitForFunction(()=>!document.getElementById('start').disabled,{},{timeout:90000});
 const results=await page.locator('#results').innerText();
 console.log(results);assert.match(results,/PASS/);assert.match(results,/3 removed/);
 assert.equal(await page.getByText('Download processed PDF',{exact:true}).count(),1);
 assert.equal(requests.filter(r=>r.method==='POST').length,0);
 await page.locator('#files').setInputFiles([{name:'first.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)},{name:'second.pdf',mimeType:'application/pdf',buffer:Buffer.from(bytes)}]);
 await page.locator('#start').click();
 await page.waitForFunction(()=>!document.getElementById('start').disabled,{},{timeout:90000});
 assert.match(await page.locator('#results').innerText(),/2 of 2 PDFs available/);
 const link=page.getByText('Download all processed PDFs (ZIP)',{exact:true});
 assert.equal(await link.count(),1);
 const [archive]=await Promise.all([page.waitForEvent('download'),link.click()]);
 assert.equal(archive.suggestedFilename(),'Processed PDFs.zip');
 const zip=await readFile(await archive.path());
 assert.equal(zip.readUInt32LE(0),0x04034b50);
 assert.equal(zip.readUInt16LE(zip.length-12),2);
 assert.equal(requests.filter(r=>r.method==='POST').length,0);
 // A large raw stream forces the actual large-file two-worker path without private documents.
 const large=await PDFDocument.load(bytes);
 const raw=large.context.register(large.context.stream(new Uint8Array(34*1024*1024),{}));
 large.catalog.set(PDFName.of('SyntheticLargeStream'),raw);
 const big=await large.save({useObjectStreams:false,updateFieldAppearances:false});
 assert.ok(big.length>32*1024*1024);
 await page.locator('#files').setInputFiles({name:'large-local-test.pdf',mimeType:'application/pdf',buffer:Buffer.from(big)});
 await page.locator('#start').click();
 await page.waitForFunction(()=>!document.getElementById('start').disabled,{},{timeout:90000});
 const largeResult=await page.locator('#results').innerText();
 console.log(largeResult);assert.match(largeResult,/PASS/);assert.match(largeResult,/3 removed/);
 assert.equal(requests.filter(r=>r.method==='POST').length,0);
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const fixtureDir=await mkdtemp(resolve(tmpdir(),'pdf-batch-'));
 const paths=[1,2,3].map(i=>resolve(fixtureDir,'large-'+i+'.pdf'));
 try{
 for(const path of paths)await writeFile(path,big);
 await page.locator('#files').setInputFiles(paths);
 await page.locator('#start').click();
 await page.waitForFunction(()=>!document.getElementById('start').disabled,{},{timeout:120000});
 const batchResult=await page.locator('#results').innerText();
 console.log(batchResult);assert.match(batchResult,/3 of 3 PDFs available/);
 const [largeArchive]=await Promise.all([page.waitForEvent('download'),page.getByText('Download all processed PDFs (ZIP)',{exact:true}).click()]);
 const archivePath=await largeArchive.path();
 const {execFileSync}=await import('node:child_process');
 // Python's independent standard ZIP reader verifies the streamed CRC and member names.
 execFileSync('python3',['-c','import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.namelist()==["Processed PDFs/large-1.pdf","Processed PDFs/large-2.pdf","Processed PDFs/large-3.pdf"]; assert all(z.read(n)[:5]==b"%PDF-" for n in z.namelist())',archivePath]);
 await page.getByRole('button',{name:'Clear local results'}).click();
 await page.waitForFunction(()=>document.getElementById('status').textContent==='Local results cleared.');
 assert.equal(await page.evaluate(async()=>{const root=await navigator.storage.getDirectory();let n=0;for await(const [name] of root.entries())if(name.startsWith('pdf-workbench-'))n++;return n;}),0);
 assert.equal(requests.filter(r=>r.method==='POST').length,0);
 console.log('Chromium smoke test passed: worker startup, random-access input, three large PDFs, disk-backed ZIP CRC, local cleanup, CSP, no upload POST.');
 }finally{await rm(fixtureDir,{recursive:true,force:true});}
}finally{await browser?.close();server.close();}
