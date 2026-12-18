a = open('app.js.bak', 'rb').read().decode('utf-8-sig', errors='replace')
b = open('app.js', 'rb').read().decode('utf-8-sig', errors='replace')
print('bak len', len(a), 'cur len', len(b))
import difflib
sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
ops = sm.get_opcodes()
big = [op for op in ops if op[0] != 'equal']
for tag, i1, i2, j1, j2 in big:
    print('===', tag, '===')
    print('BAK:', a[i1:i2][:600])
    print('CUR:', b[j1:j2][:600])
    print()