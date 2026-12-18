data = open('app.js', encoding='utf-8').read()
i = data.find("document.addEventListener('click'")
while i >= 0:
    print(repr(data[i:i+800]))
    print('=' * 20)
    i = data.find("document.addEventListener('click'", i+1)