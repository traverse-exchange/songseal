import re, subprocess, time, xml.etree.ElementTree as ET
from pathlib import Path
def adb(*args):
    return subprocess.check_output(['adb',*args])
def dump(name):
    adb('shell','uiautomator','dump','/sdcard/songseal-functional.xml')
    data=adb('shell','cat','/sdcard/songseal-functional.xml')
    Path('android-runtime',name+'.xml').write_bytes(data)
    return ET.fromstring(data)
def activate(root,label):
    nodes=[n for n in root.iter('node') if n.get('package')=='app.songseal.mobile' and label in (n.get('text'),n.get('content-desc')) and n.get('enabled')=='true' and n.get('clickable')=='true']
    assert len(nodes)==1, f'Expected one accessible clickable {label}, got {len(nodes)}'
    x,y,X,Y=map(int,re.findall(r'\d+',nodes[0].get('bounds','')))
    adb('shell','input','tap',str((x+X)//2),str((y+Y)//2))
    time.sleep(2)
root=dump('functional-before')
activate(root,'Decrypt')
root=dump('functional-decrypt')
assert any(n.get('class')=='android.widget.EditText' and n.get('package')=='app.songseal.mobile' for n in root.iter('node')), 'Decrypt input not exposed'
activate(root,'Encrypt')
root=dump('functional-encrypt')
assert any('Generate Demo Track' in (n.get('text'),n.get('content-desc')) for n in root.iter('node')), 'Encrypt panel not exposed'
print('Accessible tab discovery and touch activation passed')
