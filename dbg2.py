data = open('app.js', encoding='utf-8').read()
def show(start_marker, end_search, maxlen=1200):
    i = data.find(start_marker)
    print('###', start_marker, 'at', i)
    print(data[i:i+maxlen])
    print()
show('function openDoc(id)', None, 900)
show('function showView(view', None, 1500)