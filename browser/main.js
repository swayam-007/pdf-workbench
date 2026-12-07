const $=id=>document.getElementById(id);
let worker=null,busy=false,cancelled=false,urls=[],rejectCurrent=null;
$('action').onchange=()=>{const pair=$('action').value.startsWith('verify');$('pair').hidden=!pair;$('files').multiple=!pair;};
function download(parent,blob,name,label){
 const u=URL.createObjectURL(blob);urls.push(u);const a=document.createElement('a');a.href=u;a.download=name;a.textContent=label;parent.append(a);
}
function text(parent,tag,value){const el=document.createElement(tag);el.textContent=value;parent.append(el);return el;}
function process(original,other,action,mode){
 return new Promise((resolve,reject)=>{
  rejectCurrent=reject;worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
  worker.onmessage=({data:m})=>{
   if(m.type==='progress'){$('status').textContent=m.message;$('progress').max=m.total;$('progress').value=m.current;return;}
   worker?.terminate();worker=null;rejectCurrent=null;
   if(m.type==='error')reject(Error(m.message));else resolve(m);
  };
  worker.onerror=e=>{worker?.terminate();worker=null;rejectCurrent=null;reject(Error(e.message||'Browser worker failed'));};
  worker.postMessage({original,other,action,mode},other?[original,other]:[original]);
 });
}
$('cancel').onclick=()=>{cancelled=true;worker?.terminate();worker=null;rejectCurrent?.(Error('Cancelled'));rejectCurrent=null;};
$('start').onclick=async()=>{
 if(busy)return;
 const action=$('action').value,mode=$('mode').value,files=[...$('files').files],other=$('other').files[0];
 if(!files.length||(action.startsWith('verify')&&(files.length!==1||!other))){$('status').textContent='Select the required files.';return;}
 busy=true;cancelled=false;$('start').disabled=true;$('cancel').disabled=false;
 for(const u of urls)URL.revokeObjectURL(u);urls=[];$('results').replaceChildren();
 try{
  for(const f of files){
   if(cancelled)break;
   const item=document.createElement('div');item.className='result';$('results').append(item);text(item,'strong',f.name);
   try{
    if(f.size>256*1024*1024||(action.startsWith('verify')&&other.size>256*1024*1024))throw Error('256 MiB per PDF limit.');
    $('status').textContent='Reading '+f.name;
    const original=await f.arrayBuffer(),second=action.startsWith('verify')?await other.arrayBuffer():null;
    if(cancelled)break;
    const result=await process(original,second,action,mode),r=result.report;
    const status=text(item,'p',r.status+' | '+r.pages+' pages | '+(r.removed??0)+' removed | '+(r.added??0)+' numbered | '+(r.remaining??0)+' old numbers remaining');status.className=r.status.toLowerCase();
    if(r.status==='REVIEW')text(item,'p','Some pages had no recognized number or retained numbers. Review manually.');
    if(r.issues?.length)text(item,'pre',r.issues.join('\n'));
    if(result.bytes&&r.status!=='FAIL')download(item,new Blob([result.bytes],{type:'application/pdf'}),f.name,'Download processed PDF');
    download(item,new Blob([JSON.stringify(r,null,2)],{type:'application/json'}),f.name+'.verification.json','Verification report');
   }catch(e){text(item,'p','FAIL: '+e.message).className='fail';}
  }
  $('status').textContent=cancelled?'Cancelled.':'Finished. Review the results below.';
 }finally{busy=false;$('start').disabled=false;$('cancel').disabled=true;}
};
