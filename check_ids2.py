h = open('index.html', encoding='utf-8').read()
for el in ['docList','newDoc','libraryNew','recentGrid','recentCount','journeyBack','newCollectionSidebar']:
    print(el, h.count('id="%s"' % el))
# Also check the nav/sidebar section context for newDoc button
import re
i = h.find('newDoc')
print('--- context ---')
print(repr(h[i-200:i+200]))