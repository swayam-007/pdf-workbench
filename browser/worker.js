self.onmessage=async({data})=>{
  try {
    self.postMessage({type:'stage',message:'Loading PDF engine…'});
    const {run,finalize}=await import('./engine.js');
    const progress=(message,current,total)=>self.postMessage({type:'progress',message,current,total});
    const input=x=>x instanceof Blob?x:new Uint8Array(x);
    const original=input(data.original),other=data.other?input(data.other):null;
    self.postMessage({type:'stage',message:'PDF engine ready. Opening document…'});
    const result=data.phase==='finalize'
      ?await finalize(original,other,data.action,data.mode,data.editInfo,progress)
      :await run(original,other,data.action,data.mode,progress,data.phase==='edit');
    const type=data.phase==='edit'?'edited':'done';
    if(data.phase==='finalize'&&other instanceof Blob){
      // The verified file already exists in local storage. Do not send it back through RAM.
      self.postMessage({type,report:result.report});
    }else if(result.bytes){
      const a=result.bytes;
      const bytes=a.byteOffset===0&&a.byteLength===a.buffer.byteLength?a.buffer:a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength);
      self.postMessage({type,report:result.report,editInfo:result.editInfo,bytes},[bytes]);
    }else self.postMessage({type,report:result.report});
  }catch(e){self.postMessage({type:'error',message:String(e?.message||e)});}
};
self.postMessage({type:'stage',message:'Starting local PDF worker…'});
