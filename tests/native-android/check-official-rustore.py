"""Fresh emulator + official client only. Never accepts terms or signs in."""
import json,re,subprocess,time,xml.etree.ElementTree as ET
from pathlib import Path
OUT=Path('out');OUT.mkdir(exist_ok=True)
def adb(*args,timeout=60):
    return subprocess.check_output(['adb',*args],timeout=timeout,stderr=subprocess.STDOUT).decode(errors='replace')
def snapshot():
    adb('shell','uiautomator','dump','/sdcard/qa-official-store.xml',timeout=30)
    xml=adb('exec-out','cat','/sdcard/qa-official-store.xml')
    (OUT/'official-rustore-screen.xml').write_text(xml)
    subprocess.run(['adb','exec-out','screencap','-p'],stdout=(OUT/'official-rustore-screen.png').open('wb'),check=True,timeout=20)
    return ET.fromstring(xml)
def labels(tree):return ' '.join(n.get('text','')+' '+n.get('content-desc','') for n in tree.iter('node'))
def tap_exact(tree,text):
    for n in tree.iter('node'):
        if n.get('text','').strip()==text and n.get('enabled')!='false':
            m=re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]',n.get('bounds',''))
            if m:
                a,b,c,d=map(int,m.groups());adb('shell','input','tap',str((a+c)//2),str((b+d)//2));return True
    return False
def restriction(text):
    if re.search(r'принять.{0,30}(?:услов|соглаш)|пользовательск\w* соглашен|terms of (?:use|service)|соглас\w* с услов',text,re.I):return 'terms-required-stop-before-acceptance'
    if re.search(r'недоступ\w*.{0,30}(?:регион|стран)|not available in your',text,re.I):return 'region-restriction-no-bypass'
    if re.search(r'войти|вход в|sign in|log in',text,re.I):return 'sign-in-visible-no-credentials-used'
    return None
def main():
    proof=json.loads((OUT/'rustore/active-store-proof.json').read_text())
    if proof.get('verified'):return {'result':'official-api-proof-already-present'}
    # Disposable test apps only; production accounts/devices are not involved.
    for package in ['ru.vputipoputka.poputi.test','ru.vputipoputka.poputi']:
        subprocess.run(['adb','uninstall',package],capture_output=True,timeout=30)
    adb('install','--no-streaming','-r','out/official-rustore.apk',timeout=120)
    badging=subprocess.check_output([__import__('os').environ['AAPT'],'dump','badging','out/official-rustore.apk'],text=True)
    package=re.search(r"^package: name='([^']+)'",badging,re.M).group(1)
    launch=re.search(r"^launchable-activity: name='([^']+)'",badging,re.M).group(1)
    if package!='ru.vk.store':raise RuntimeError('Official installer package unexpected')
    adb('shell','am','start','-n',package+'/'+launch);time.sleep(12)
    tree=snapshot();text=labels(tree)
    gate=restriction(text)
    if gate:return {'result':gate}
    adb('shell','am','start','-a','android.intent.action.VIEW','-d','rustore://apps.rustore.ru/app/ru.vputipoputka.poputi','-p',package)
    time.sleep(8);tree=snapshot();text=labels(tree)
    gate=restriction(text)
    if gate:return {'result':gate}
    if 'По пути' not in text:return {'result':'official-app-card-not-visible'}
    if not tap_exact(tree,'Установить'):return {'result':'official-install-button-unavailable'}
    for _ in range(45):
        time.sleep(2)
        paths=adb('shell','pm','path','ru.vputipoputka.poputi').strip().splitlines()
        if paths:
            base=next((x.removeprefix('package:') for x in paths if x.endswith('/base.apk')),None)
            if base:
                adb('pull',base,'out/rustore/official-active.apk')
                return {'result':'official-store-active-apk-retrieved','splitCount':len(paths)}
        tree=snapshot();gate=restriction(labels(tree))
        if gate:return {'result':gate}
    return {'result':'official-install-not-completed-no-bypass'}
try:result=main()
except Exception as error:result={'result':'official-client-check-unavailable','errorType':type(error).__name__}
(OUT/'official-rustore-result.json').write_text(json.dumps(result)+'\n')
print('OFFICIAL_RUSTORE_CLIENT_CHECK '+json.dumps(result))
