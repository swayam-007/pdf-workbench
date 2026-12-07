import json, sys
from pathlib import Path
from engine import process, verify, pdf
if sys.platform == 'linux':
    import resource
    resource.setrlimit(resource.RLIMIT_CPU,(210,220))
    resource.setrlimit(resource.RLIMIT_AS,(2*1024**3,2*1024**3))
    resource.setrlimit(resource.RLIMIT_FSIZE,(384*1024**2,384*1024**2))
a, src, dst, mode = sys.argv[1:]
for path in ([src,dst] if a.startswith('verify') else [src]):
    with pdf.open(path) as d:
        if not d.is_pdf or d.needs_pass: raise ValueError('Expected an unencrypted PDF')
        if not 1<=len(d)<=200: raise ValueError('Limit: 200 pages per PDF')
        if d.get_sigflags()>0: raise ValueError('Signed PDF: editing may invalidate signatures')
        for p in d:
            if p.rect.width*p.rect.height > 12_000_000: raise ValueError('Page dimensions exceed safe rendering limit')
try:
    r=verify(Path(src),Path(dst),'all' if a=='verify-numbered' else mode,numbered=a=='verify-numbered') if a.startswith('verify') else process(Path(src),Path(dst),'all' if a=='replace' else mode,action=a)
except ValueError as exc:
    r=dict(pages=0,removed=0,remaining=0,unidentified=0,added=0,issues=[str(exc)])
print(json.dumps(r),flush=True)
