data = open('app.js', encoding='utf-8').read()
import re
# Show the exact wiring lines for the + buttons
for m in re.finditer(r"\$\('#(newDoc|libraryNew)'\)\.onclick=[^\n]+", data):
    print('WIRING:', m.group(0))
    print('---')
# Show startNewDocument in full
i = data.find('function startNewDocument')
j = data.find('\n', i)
print('STARTNEWDOC:', data[i: j if j>0 else i+2000])
print()
# Show createDocument in full
k = data.find('async function createDocument')
k2 = data.find('\n', k)
print('CREATEDOC:', data[k:k2])