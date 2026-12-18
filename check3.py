data = open('app.js', encoding='utf-8').read()
import re
# db init
i = data.find('indexedDB')
print('--- first indexedDB context ---')
print(repr(data[max(0,i-200):i+400]))
print()
# find openDB / init
for name in ['openDB','initDB','function init','IndexedDB','indexedDB.open']:
    for m in re.finditer(name, data):
        s = m.start()
        print('>>', repr(data[s-40:s+300]))
        print('----')
        break