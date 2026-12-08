import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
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
 console.log('Chromium smoke test passed: worker startup, local processing, batch ZIP, CSP, no upload POST.');
}finally{await browser?.close();server.close();}
