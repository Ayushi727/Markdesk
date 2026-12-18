lines = open('app.js', encoding='utf-8').read().split('\n')
print('total lines:', len(lines))
for i, l in enumerate(lines):
    # top-level statements inside the IIFE: no leading whitespace
    if l.strip() and not l[0].isspace() and not l.startswith('/'):
        print(f'{i+1:4d}  {l[:150]}')