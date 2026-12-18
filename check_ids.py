import re
h = open('index.html', encoding='utf-8').read()
ids = set(re.findall(r'id="([^"]+)"', h))
data = open('app.js', encoding='utf-8').read()
refs = set(re.findall(r"\$\('#([A-Za-z][\w-]*)'\)", data))
refs |= set(re.findall(r"'#([A-Za-z][\w-]*)'", data))
missing = sorted(r for r in refs if r not in ids)
print('IDs referenced in app.js but missing from index.html:')
for m in missing:
    print(' ', m)
print('total missing:', len(missing))