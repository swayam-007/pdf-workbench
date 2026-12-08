// Local ZIP32, STORE method: no recompression or alteration of PDF bytes.
const TABLE=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
export function crc32(bytes){let c=0xffffffff;for(const v of bytes)c=TABLE[(c^v)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
const encoder=new TextEncoder(), MAX=0xffffffff;
const header=n=>{const bytes=new Uint8Array(n),v=new DataView(bytes.buffer);return {bytes,u16:(p,x)=>v.setUint16(p,x,true),u32:(p,x)=>v.setUint32(p,x,true)};};
function safeName(name){return String(name).split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g,'_').replace(/^\.+$/,'file')||'file.pdf';}
export function makeZip(entries){
 if(!entries.length||entries.length>=65535)throw Error('ZIP requires 1–65534 files.');
 const pieces=[],central=[],used=new Set();let offset=0,centralSize=0;
 for(const entry of entries){
  const name=safeName(entry.name);let path='Processed PDFs/'+name,i=2;
  while(used.has(path.toLowerCase()))path='Processed PDFs/Duplicate '+i+++'/'+name;
  used.add(path.toLowerCase());
  const filename=encoder.encode(path),data=entry.bytes instanceof Uint8Array?entry.bytes:new Uint8Array(entry.bytes);
  if(filename.length>65535||offset+30+filename.length+data.length>=MAX)throw Error('Batch exceeds ZIP32 size limit; download individual files or split the batch.');
  const crc=crc32(data),l=header(30),c=header(46);
  l.u32(0,0x04034b50);l.u16(4,20);l.u16(6,0x800);l.u16(12,33);l.u32(14,crc);l.u32(18,data.length);l.u32(22,data.length);l.u16(26,filename.length);
  c.u32(0,0x02014b50);c.u16(4,20);c.u16(6,20);c.u16(8,0x800);c.u16(14,33);c.u32(16,crc);c.u32(20,data.length);c.u32(24,data.length);c.u16(28,filename.length);c.u32(42,offset);
  pieces.push(l.bytes,filename,data);central.push(c.bytes,filename);offset+=30+filename.length+data.length;centralSize+=46+filename.length;
 }
 if(offset+centralSize+22>=MAX)throw Error('Batch exceeds ZIP32 size limit; download individual files or split the batch.');
 const end=header(22);end.u32(0,0x06054b50);end.u16(8,entries.length);end.u16(10,entries.length);end.u32(12,centralSize);end.u32(16,offset);
 return new Blob([...pieces,...central,end.bytes],{type:'application/zip'});
}

// Write a STORE archive incrementally. Data descriptors allow CRC computation
// during a single pass. Only one chunk and the small directory are in memory.
export async function writeZip(entries,sink,onProgress=()=>{}){
 if(!entries.length||entries.length>=65535)throw Error('ZIP requires 1–65534 files.');
 const central=[],used=new Set();let offset=0,centralSize=0;
 for(let index=0;index<entries.length;index++){
  const entry=entries[index],file=entry.file;
  const name=safeName(entry.name);let path='Processed PDFs/'+name,i=2;
  while(used.has(path.toLowerCase()))path='Processed PDFs/Duplicate '+i+++'/'+name;
  used.add(path.toLowerCase());
  const filename=encoder.encode(path),size=file.size;
  if(filename.length>65535||offset+30+filename.length+size+16>=MAX)throw Error('Batch exceeds ZIP32 size limit; split the batch.');
  const start=offset,l=header(30),c=header(46),descriptor=header(16);
  l.u32(0,0x04034b50);l.u16(4,20);l.u16(6,0x808);l.u16(12,33);l.u16(26,filename.length);
  await sink.write(l.bytes);await sink.write(filename);
  let crc=0xffffffff;
  for(let at=0;at<size;at+=1024*1024){
   const chunk=new Uint8Array(await file.slice(at,Math.min(size,at+1024*1024)).arrayBuffer());
   for(let j=0;j<chunk.length;j++)crc=TABLE[(crc^chunk[j])&255]^(crc>>>8);
   await sink.write(chunk);
  }
  crc=(crc^0xffffffff)>>>0;
  descriptor.u32(0,0x08074b50);descriptor.u32(4,crc);descriptor.u32(8,size);descriptor.u32(12,size);
  await sink.write(descriptor.bytes);
  c.u32(0,0x02014b50);c.u16(4,20);c.u16(6,20);c.u16(8,0x808);c.u16(14,33);c.u32(16,crc);c.u32(20,size);c.u32(24,size);c.u16(28,filename.length);c.u32(42,start);
  central.push(c.bytes,filename);centralSize+=46+filename.length;offset+=30+filename.length+size+16;
  onProgress(index+1,entries.length);
 }
 if(offset+centralSize+22>=MAX)throw Error('Batch exceeds ZIP32 size limit; split the batch.');
 for(const piece of central)await sink.write(piece);
 const end=header(22);end.u32(0,0x06054b50);end.u16(8,entries.length);end.u16(10,entries.length);end.u32(12,centralSize);end.u32(16,offset);
 await sink.write(end.bytes);
}
