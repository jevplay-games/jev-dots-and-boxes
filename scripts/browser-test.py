"""Browser interaction checks. Install: pip install playwright; playwright install chromium.
Normal: python scripts/browser-test.py
Restricted navigation environment: python scripts/browser-test.py --embedded
The embedded mode loads the actual source in an about:blank document, bridges
HTTP via urllib to the real dev API, and runs the actual analysis code in a Blob
Worker. It does NOT test top-level navigation, CSP, native cookie handling or OAuth.
"""
import argparse, base64, json, os, re, urllib.request, urllib.error, http.cookiejar
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
ROOT=Path(__file__).resolve().parent.parent
parser=argparse.ArgumentParser();parser.add_argument('--url',default='http://127.0.0.1:8787');parser.add_argument('--embedded',action='store_true');args=parser.parse_args()
REPORTS=ROOT/'reports';REPORTS.mkdir(exist_ok=True)
def flatten(name):
    code=(ROOT/'public'/name).read_text()
    code=re.sub(r'^import .*;\n','',code,flags=re.M)
    return re.sub(r'\bexport\s+(?=(?:const|function|async function)\b)','',code)
with sync_playwright() as p:
    executable=os.environ.get('CHROMIUM_EXECUTABLE')
    browser=p.chromium.launch(**({'executable_path':executable} if executable else {}),headless=True,args=['--no-sandbox'])
    context=browser.new_context(viewport={'width':1440,'height':1080},device_scale_factor=1)
    page=context.new_page();errors=[];page.on('pageerror',lambda error:(errors.append(str(error)),print('PAGE ERROR:',error)))
    if args.embedded:
        opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        def bridge(source,data):
            headers=dict(data.get('headers',{}));method=data.get('method','GET')
            if method!='GET':headers['Origin']=args.url
            request=urllib.request.Request(args.url+data['url'],method=method,headers=headers,data=data.get('body','').encode() if method!='GET' else None)
            try: response=opener.open(request,timeout=40)
            except urllib.error.HTTPError as error:response=error
            return {'text':response.read().decode(),'status':response.code,'headers':dict(response.headers)}
        page.expose_binding('__httpBridge',bridge)
        html=(ROOT/'public/index.html').read_text();html=re.sub(r'<script[^>]*>.*?</script>','',html,flags=re.S);html=re.sub(r'<link[^>]+>','',html)
        # A <base> lets images (mark, art) load from the dev server; fonts are inlined because cross-origin font loads need CORS.
        html=html.replace('<head>',f'<head><base href="{args.url}/">',1)
        page.set_content(html);brand_css=(ROOT/'public/brand/brand.css').read_text()
        for font in ['inter-var.woff2','vt323.woff2']:brand_css=brand_css.replace(f'url(/brand/{font})','url(data:font/woff2;base64,'+base64.b64encode((ROOT/'public/brand'/font).read_bytes()).decode()+')')
        page.add_style_tag(content=brand_css);page.add_style_tag(content=(ROOT/'public/game.css').read_text())
        workers='\n'.join(flatten(f) for f in ['games/box-score/rules.js','games/box-score/analysis.js','analysis-worker.js'])
        setup='''if(!crypto.randomUUID)crypto.randomUUID=()=>[...crypto.getRandomValues(new Uint8Array(16))].map((v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('');
        window.fetch=async (url,init={})=>{const r=await window.__httpBridge({url:String(url),...init});return new Response(r.text,{status:r.status,headers:r.headers});};
        const NativeWorker=window.Worker;const workerBlob=new Blob([WORKER_CODE],{type:'text/javascript'});
        window.Worker=class extends NativeWorker{constructor(){super(URL.createObjectURL(workerBlob));}};
        '''.replace('WORKER_CODE',json.dumps(workers))
        code='\n'.join(flatten(f) for f in ['brand/brand.js','games/box-score/rules.js','games/box-score/analysis.js','analytics.js','game.js'])
        page.add_script_tag(content=setup+code)
    else:page.goto(args.url)
    expect(page.locator('.edge')).to_have_count(40, timeout=15000)
    expect(page.locator('#board .dot')).to_have_count(25)
    page.select_option('#difficulty', 'easy')
    available_edge = page.locator('.edge.available:not([disabled])').first
    new_game = page.locator('#new-game')
    remaining = page.locator('#remaining')

    # The first move creates an authoritative match.
    available_edge.click()
    expect(new_game).to_be_enabled(timeout=40000)
    assert int(page.locator('#event-count').inner_text()) >= 5

    available_edge.focus()
    page.keyboard.press('ArrowRight')
    expect(page.locator('.edge:focus')).to_have_count(1)
    before = remaining.inner_text()
    page.keyboard.press('Enter')
    expect(remaining).not_to_have_text(before, timeout=40000)
    expect(new_game).to_be_enabled(timeout=40000)

    # Complete the game to exercise captures and retained turns.
    for _ in range(38):
        if remaining.inner_text() == '0 EDGES LEFT':
            break
        available_edge.click()
        expect(new_game).to_be_enabled(timeout=40000)
    expect(remaining).to_have_text('0 EDGES LEFT')
    assert int(page.locator('#human-score').inner_text()) + int(page.locator('#jev-score').inner_text()) == 16
    page.click('#audit')
    expect(page.locator('#audit-result')).to_have_text(re.compile(r'^Valid:'), timeout=10000)
    page.evaluate("document.querySelector('#toast').hidden=true;document.activeElement.blur();window.scrollTo(0,0)");page.screenshot(path=str(REPORTS/'desktop-preview.png'),full_page=True,animations='disabled')
    page.click('[data-tab="candidates"]');assert page.locator('#candidate-rows tr').count()>0
    page.click('[data-tab="timeline"]');assert page.locator('.event').count()>40
    page.locator('.event summary').first.click();assert page.locator('.event[open] pre').is_visible()
    page.click('[data-tab="replay"]');page.locator('#replay-slider').fill('20');page.locator('#replay-slider').dispatch_event('input');assert page.locator('#replay-position').inner_text()=='20 / 40'
    page.click('[data-tab="leaderboard"]')
    leaderboard_status = page.locator('#leaderboard-status')
    expect(leaderboard_status).to_contain_text('No verified')
    page.click('[data-scope="channel"]')
    expect(leaderboard_status).to_contain_text('Launch')
    page.click('[data-tab="overview"]');page.click('#rules-open');assert page.locator('#rules-dialog').is_visible();page.click('[data-close="rules-dialog"]')
    viewports=[]
    for width,height in [(390,844),(320,740)]:
        page.set_viewport_size({'width':width,'height':height});page.wait_for_timeout(100)
        overflow=page.evaluate('document.documentElement.scrollWidth > window.innerWidth')
        assert not overflow,f'Horizontal page overflow at {width}px'
        viewports.append({'width':width,'height':height,'overflow':overflow})
        # Scroll to the top first: a full-page capture taken mid-page paints the sticky header over the board.
        if width==390:page.evaluate("document.querySelector('#toast').hidden=true;document.activeElement.blur();window.scrollTo(0,0)");page.screenshot(path=str(REPORTS/'mobile-preview.png'),full_page=True,animations='disabled')
    assert not errors,errors
    report={'passed':True,'mode':'embedded-source-with-real-HTTP-bridge' if args.embedded else 'normal-navigation','checks':['40 legal initial edges','25 dots','server-created match','mouse moves','keyboard navigation','complete 40-edge game','captures total 16','hash and replay audit','candidate inspector','event inspector','replay scrubber','world leaderboard','channel authorization','rules dialog','390px layout','320px layout','no uncaught page errors'],'pageErrors':errors,'viewports':viewports,'limitations':['Embedded mode does not validate navigation, CSP enforcement, browser cookie attributes, OAuth redirects or download behavior.'] if args.embedded else []}
    (REPORTS/'browser-tests.json').write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2));browser.close()
