a = open('app.js.bak', encoding='utf-8').readlines()
b = open('app.js', encoding='utf-8').readlines()
print('lines bak:', len(a), 'cur:', len(b))
import difflib
sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
count = 0
for tag, i1, i2, j1, j2 in sm.get_opcodes():
    if tag != 'equal':
        count += 1
        print('===', tag, f'bak[{i1}:{i2}] cur[{j1}:{j2}] ===')
        for line in a[i1:i2]:
            print('B-', line.rstrip()[:400])
        for line in b[j1:j2]:
            print('C+', line.rstrip()[:400])
        print()
print('total changed blocks:', count)