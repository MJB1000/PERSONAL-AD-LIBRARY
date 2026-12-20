#!/usr/bin/env python3
"""Free, local extraction for Instagram saves: brand, products, on-screen text (OCR), offer/codes, CTA, links,
account type and creative tags. No AI API, no network at run time, no Apify calls. Evidence-only: a field is
filled only when the post itself shows it; every brand/product carries the evidence it came from.

Inputs per post (all already on the record or on disk after process_ig_queue.py finish):
  owner_username, owner_full_name, caption, hashtags, mentions, tagged_users, coauthors, paid_partnership,
  transcript (faster-whisper, local), slides[] -> media files (video/image) sampled with ffmpeg and read with
  RapidOCR (ONNX, CPU) plus an OpenCV face check (talking-head test).
Output: a dict of fields merged onto the record (see FIELDS below), plus a recomputed "tags" block that uses the
same vocabulary as the competitor-ad tags (pipeline/tag_ads.py).

CLI:
  python3 ig_extract.py --build-lexicon              rebuild pipeline/ig_brand_lexicon.json (catalog brands)
  python3 ig_extract.py --record rec.json [--media-root DIR]   print extraction of one saved record
"""
import argparse, difflib, json, logging, os, re, subprocess, sys, tempfile, time, unicodedata
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths

VERSION = 1
PIPELINE = str(paths.PIPELINE_DIR)
LEXICON_PATH = os.path.join(PIPELINE, 'ig_brand_lexicon.json')
SEED_PATHS = [os.path.join(paths.VIEWER_DATA_DIR, 'brands-seed.json'), paths.BRANDS_SEED_MASTER]
ADS_PATH = os.path.join(paths.VIEWER_DATA_DIR, 'ads.json')
REMOVED_BRANDS = {'dr-diamond', 'loaded-tea-shop', 'muscle-nation', 'salt-lab', 'memobottle', 'cider', 'callie', 'fxd'}  # cider/callie/fxd removed 2026-12-16
EXTRA_BRANDS = [{'slug': 'mars-men', 'name': 'Mars Men', 'website': 'https://mengotomars.com', 'handles': ['marsmen', 'mengotomars']}]
STRICT_KEYS = {'eva', 'koala', 'cider', 'loop', 'kitsch', 'ourplace', 'callie', 'bryn', 'fxd', 'stedi', 'bad'}  # too common to match as free text
FIELDS = ['brand', 'brand_candidates', 'products', 'on_screen_text', 'ocr', 'cta', 'links', 'discount_codes',
          'offer_text', 'account_type', 'account_evidence', 'ad_disclosure', 'creative', 'mentions',
          'tagged_users', 'coauthors', 'location', 'tags', 'extract']

def norm(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]', '', s)

# ---------------------------------------------------------------- lexicon
def build_lexicon():
    seed = []
    for p in SEED_PATHS:
        if os.path.exists(p):
            d = json.load(open(p)); seed = d if isinstance(d, list) else d.get('brands') or []
            if seed: break
    pages = {}
    if os.path.exists(ADS_PATH):
        for a in json.load(open(ADS_PATH)): pages.setdefault(a['brand_slug'], a.get('page_name'))
    out = []
    for b in seed + EXTRA_BRANDS:
        slug = b['slug']
        if slug in REMOVED_BRANDS: continue
        names = {b['name']}
        pn = pages.get(slug)
        if pn and not re.search(r'customer service|gift ideas|williams', pn, re.I):
            names.add(re.sub(r'\s+(australia|official|au|pty ltd)$', '', pn, flags=re.I))
        handles = set(b.get('handles') or [])
        for m in re.findall(r'(?:instagram|ig)\s*@([A-Za-z0-9._]+)', b.get('notes') or '', re.I): handles.add(m)
        domains = set()
        w = b.get('website') or ''
        m = re.search(r'https?://(?:www\.)?([^/]+)', w)
        if m: domains.add(m.group(1).lower())
        out.append({'slug': slug, 'name': b['name'], 'names': sorted(names), 'handles': sorted(handles), 'domains': sorted(domains),
                    'strict': any(norm(n) in STRICT_KEYS or len(norm(n)) < 5 for n in names)})
    json.dump({'built_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'brands': out}, open(LEXICON_PATH, 'w'), indent=1)
    return out

def load_lexicon():
    try: return json.load(open(LEXICON_PATH))['brands']
    except Exception: return build_lexicon()

class Lex:
    def __init__(self, brands):
        self.brands = brands; self.alias = {}
        for b in brands:
            keys = {norm(n) for n in b['names']} | {norm(h) for h in b['handles']} | {norm(d.split('.')[0]) for d in b['domains']}
            for k in keys:
                if k: self.alias.setdefault(k, b)
            b['_rx'] = [re.compile(r'(?<![a-z0-9])' + r'[\s\-_.]*'.join(re.escape(t) for t in re.findall(r'[a-z0-9]+', n.lower())) + r'(?![a-z0-9])')
                        for n in b['names'] if len(norm(n)) >= 4]
    def find(self, handle=None, name=None):
        for v in (handle, name):
            k = norm(v or '')
            if k and k in self.alias: return self.alias[k]
        return None

# ---------------------------------------------------------------- OCR / frames
_ocr = None
def get_ocr():
    global _ocr
    if _ocr is None:
        logging.getLogger('RapidOCR').setLevel(logging.ERROR)
        from rapidocr import RapidOCR
        _ocr = RapidOCR()
        logging.getLogger('RapidOCR').setLevel(logging.ERROR)
    return _ocr

_face = None
def get_face():
    global _face
    if _face is None:
        import cv2
        _face = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    return _face

def probe_duration(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True)
    try: return float(r.stdout.strip())
    except ValueError: return 0.0

def grab_frames(path, n, workdir, tag):
    dur = probe_duration(path); out = []
    if dur <= 0: return out
    for i in range(n):
        t = max(0.2, min(dur - 0.3, dur * (i + 0.5) / n)) if dur > 1 else 0
        dst = os.path.join(workdir, f'{tag}-{i}.jpg')
        r = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-ss', f'{t:.2f}', '-i', path, '-frames:v', '1',
                            '-vf', 'scale=720:-2', dst], capture_output=True)
        if r.returncode == 0 and os.path.exists(dst) and os.path.getsize(dst) > 500: out.append((dst, (i + 0.5) / n))
    return out

def ocr_image(path):
    import cv2
    im = cv2.imread(path)
    if im is None: return [], 0.0
    h, w = im.shape[:2]
    if w > 960: im = cv2.resize(im, (960, int(h * 960 / w)))
    res = get_ocr()(im)
    lines = []
    for t, s in zip(res.txts or [], res.scores or []):
        t = re.sub(r'\s+', ' ', t).strip()
        if float(s) >= 0.85 and len(re.sub(r'[^A-Za-z0-9]', '', t)) >= 3: lines.append(t[:160])
    g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY); H, W = g.shape
    faces = get_face().detectMultiScale(g, 1.1, 6, minSize=(int(W * 0.12), int(W * 0.12)))
    face = max([fw * fh / (W * H) for _, _, fw, fh in faces], default=0.0)
    return lines, face

def read_media(rec, media_for, workdir):
    """-> dict(lines[], frames, frames_with_text, frames_with_face, first_text[(frac,line)])"""
    items = []   # (path, kind)
    slides = rec.get('slides') or []
    nvid = sum(1 for s in slides if s.get('type') == 'video')
    for s in slides[:10]:
        p = media_for(s['src'])
        if not p: continue
        items.append((p, s.get('type') or 'image'))
    lines, seen_l, nfr, ntext, nface, first = [], [], 0, 0, 0, []
    budget = 12
    for si, (p, kind) in enumerate(items):
        if budget <= 0: break
        if kind == 'video':
            n = min(6 if nvid <= 1 else 2, budget)
            frames = grab_frames(p, n, workdir, f's{si}')
        else:
            frames = [(p, 0.0)]
        for fp, frac in frames:
            budget -= 1; nfr += 1
            try: ls, face = ocr_image(fp)
            except Exception as e: ls, face = [], 0.0
            if face >= 0.03: nface += 1
            fresh = 0
            for l in ls:
                k = norm(l)
                if not k or any(k == s or (len(k) > 6 and (k in s or s in k)) or difflib.SequenceMatcher(None, k, s).ratio() > 0.85 for s in seen_l): continue
                seen_l.append(k); lines.append(l); fresh += 1
                if len(first) < 3 and si == 0: first.append((round(frac, 2), l))
            if ls: ntext += 1
    return {'lines': lines[:40], 'frames': nfr, 'frames_with_text': ntext, 'frames_with_face': nface, 'first': first}

# ---------------------------------------------------------------- text rules
AD_TAG_EXACT = {'ad', 'ads', 'pr', 'prgift', 'prgifted', 'advert', 'advertisement', 'paidpartnership', 'paidad', 'sponsored', 'gifted', 'affiliate', 'ambassador', 'collab', 'partner'}
AD_TAG_PART = ('partner', 'sponsored', 'gifted', 'ambassador', 'collab', 'affiliate')
CONTEXT_BEFORE = re.compile(r'(from|by|with|via|thanks to|thank you|partner(?:ing|ed)?|sponsored|gifted|courtesy|ft\.?|feat\.?|using|wearing|shop|brand|collab(?:oration)?)\s*[:\-]?\s*$', re.I)
DISCLOSE_RX = re.compile(r"(?:gifted|sponsored|partnered|in\s+partnership|paid\s+partnership|collab(?:oration)?|ad)\s+(?:by|with|from)\s+((?:[A-Z][\w&'.-]+)(?:\s+[A-Z][\w&'.-]+){0,2})")
BIZ_RX = re.compile(r'\b(official|co|company|store|shop|australia|aus|au|inc|ltd|pty|labs?|brand|clothing|apparel|supplements?|nutrition|workwear|gear|outdoors|boots|footwear|beauty|skincare|cosmetics|coffee|roasters|collective|hq)\b', re.I)
DOMAIN_TLD = r'(?:com\.au|co\.uk|co\.nz|com|au|co|net|org|io|shop|store|app|me|ly|to|nz|uk|ca|us|ee)'
URL_RX = re.compile(r'(?<![@\w.-])((?:https?://)?(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.' + DOMAIN_TLD + r'(?:/[^\s,;)"\']*)?)(?![\w@-])', re.I)
SPOKEN_DOMAIN = re.compile(r'\b([a-z0-9]{3,30})\s+dot\s+(com(?:\s+dot\s+au)?|co|net|org)\b', re.I)
SKIP_DOMAINS = ('instagram.com', 'facebook.com', 'youtube.com', 'youtu.be', 'tiktok.com', 'gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'google.com')
CODE_RX = [
    re.compile(r'\b(?:use|enter|apply|with|using|promo|discount|coupon|voucher|referral|checkout)\s+(?:the\s+)?(?:(?:promo|discount|coupon|voucher|referral)\s+)?code[:\s"\u201c\u2018\'-]+([A-Za-z0-9]{3,20})\b', re.I),
    re.compile(r'\b(?:promo|discount|coupon|voucher|referral)\s+code[:\s"\u201c\u2018\'-]+([A-Za-z0-9]{3,20})\b', re.I),
    re.compile(r'\bcode[:\s"\u201c\u2018\'-]+([A-Z][A-Z0-9]{3,19})\b'),
    re.compile(r'\b(?:use|enter)\s+([A-Z][A-Z0-9]{3,14})\s+(?:at\s+checkout|for\s+\d|to\s+(?:get|save)|and\s+(?:get|save))'),
]
CODE_STOP = set('is at on for to in below above the and you when will it link bio now here today my our this that if or so get off save your yours only just are was available shop use code'.split())
CTA_RX = [
    ('link in bio', re.compile(r'link\s+(?:is\s+)?in\s+(?:my\s+|our\s+|the\s+)?(?:bio|profile|comments)|bio\s+link|tap\s+the\s+link|click\s+the\s+link|link\s+below', re.I)),
    ('shop now', re.compile(r'shop\s+(?:now|today|the|our|here|online|us)|order\s+(?:now|today|yours|here)|buy\s+now|get\s+yours|grab\s+(?:yours|one|your)|available\s+(?:now|at|online|in-?store)|head\s+(?:to|over\s+to)\s+\S+\.(?:com|au)', re.I)),
    ('use code', re.compile(r'\b(?:use|enter|with)\s+(?:the\s+)?(?:promo\s+|discount\s+)?code\b|\b(?:promo|discount)\s+code\b', re.I)),
    ('comment / dm', re.compile(r'comment\s+["\u201c\u2018\']?[A-Za-z0-9]+["\u201d\u2019\']?\s+(?:and|to|below)|comment\s+below|drop\s+a\s+comment|\bdm\s+(?:me|us)\b|send\s+(?:me|us)\s+a\s+dm|message\s+us', re.I)),
    ('follow', re.compile(r'follow\s+(?:me|us|for|along|@)', re.I)),
    ('save / share', re.compile(r'save\s+(?:this|it|for)|share\s+(?:this|with)|send\s+this\s+to|tag\s+(?:a\s+friend|someone)', re.I)),
    ('sign up', re.compile(r'sign\s*up|subscribe|join\s+(?:the\s+|our\s+)?(?:waitlist|list|club|community)|waitlist|pre-?order', re.I)),
    ('learn more', re.compile(r'learn\s+more|find\s+out\s+more|read\s+more|watch\s+the\s+full', re.I)),
]
NOUNS = '''pan pans frypan fry-pan skillet pot pots saucepan wok cookware bakeware knife knives cutlery air-fryer kettle blender toaster grill bbq thermomix
shirt shirts tee t-shirt tshirt hoodie jumper jacket coat vest jeans pants trousers shorts socks hat cap beanie boots boot shoes sneakers sandals thongs dress skirt bra leggings singlet underwear workwear hi-vis hi-viz gloves belt bag backpack wallet sunglasses watch ring necklace bracelet earrings jewellery jewelry scarf
mattress pillow sheets blanket quilt candle diffuser rug lamp towel curtain sofa couch chair desk
bottle tumbler cup mug flask lunchbox cooler esky straw
serum moisturiser moisturizer cleanser sunscreen shampoo conditioner lotion mask supplement supplements powder protein creatine vitamins capsules gummies tonic lipstick mascara foundation concealer blush perfume fragrance razor toothbrush
headphones earbuds earplugs speaker charger case phone camera tripod drone laptop keyboard mouse projector mount
drill saw toolbox torch headlamp ladder trailer ute wrench spanner hammer pliers screwdriver glue sealant
dumbbell dumbbells kettlebell shaker band mat treadmill
tent swag sleeping-bag fishing-rod esky backpack
collar leash harness
stroller pram nappy nappies
coffee tea broth latte chocolate sauce spice
set kit bundle'''.split()
NOUN_RX = re.compile(r"(?P<pre>(?:[\w'\u2019&.-]+\s+){0,2})\b(?P<noun>" + '|'.join(sorted({n.replace('-', '[- ]?') for n in NOUNS}, key=len, reverse=True)) + r")(?P<post>\s+(?:set|kit|pack|bundle|collection))?\b", re.I)
PRE_STOP = set('''the a an this that these those my our your their his her its it is was are were be been to of in on at for with and or but so as by from into over just really very got get gets love loved loving bought buy buying using use used tried try trying see check wear wearing wore wears need needs needed have has had make makes made take takes took put puts give gives gave let lets than then there here what which who how why when where also even only still one two three four five six seven eight nine ten each every all any some no not more most such own other another same new good great best little big favourite favorite amazing beautiful nice perfect up out off down'''.split())
NAMED_RX = re.compile(r"\b(?:introducing|meet|presenting|the\s+all[- ]new|our\s+new|shop\s+the|shop\s+our|get\s+the|try\s+the|new)\s+(?:the\s+)?((?:[A-Z0-9][\w'\u2019&.-]*\s?){1,4})")
NAMED_STOP = {'Holiday', 'Sale', 'Collection', 'Year', 'Years', 'Now', 'Today', 'Here', 'Link', 'Bio', 'Christmas', 'Black', 'Friday', 'Cyber', 'Monday', 'Season', 'Look', 'Drop'}

def snippet(text, m, width=50):
    a, b = max(0, m.start() - width), min(len(text), m.end() + width)
    return re.sub(r'\s+', ' ', text[a:b]).strip()

def find_products(texts):
    """texts: {source: text}. Evidence-only: product nouns / launch-pattern names present in the text."""
    found = {}
    def add(name, src, kind):
        k = re.sub(r'[\s-]+', ' ', name.lower()).strip().rstrip('s')
        if not k or len(k) < 3: return
        e = found.setdefault(k, {'name': name.strip(), 'sources': set(), 'count': 0, 'kind': kind})
        e['sources'].add(src); e['count'] += 1
        if kind == 'named': e['kind'] = 'named'; e['name'] = name.strip()
    for src, text in texts.items():
        if not text: continue
        for m in NAMED_RX.finditer(text):
            words = [w for w in m.group(1).split() if w]
            while words and (words[-1] in NAMED_STOP): words.pop()
            if words and words[0] not in NAMED_STOP and sum(c.isalpha() for c in ' '.join(words)) >= 3: add(' '.join(words), src, 'named')
        for m in NOUN_RX.finditer(text):
            noun, post = m.group('noun'), (m.group('post') or '').strip()
            if noun.lower() == 'set' and re.match(r'\s+(?:up|off|out|down|aside|of)\b', text[m.end():m.end() + 8], re.I): continue
            if noun.lower() in ('set', 'kit', 'bundle') and not m.group('pre').strip(): continue
            pre = []
            for tok in reversed(m.group('pre').split()):
                t = re.sub(r"^[^\w]+|[^\w]+$", '', tok)
                if not t or t.lower() in PRE_STOP or tok[-1:] in '.,;:!?': break
                pre.append(t)
            pre.reverse()
            if noun.lower() in ('set', 'kit', 'bundle') and not any(re.search(r'piece|pack|\d', p, re.I) or p[:1].isupper() for p in pre): continue
            add(' '.join(pre + [noun, post]).strip(), src, 'item')
    names = sorted(found)
    keep = []
    for k in names:
        if any(o != k and o.endswith(' ' + k) for o in names): continue   # "pan" inside "frying pan"
        keep.append(k)
    out = [{'name': found[k]['name'], 'kind': found[k]['kind'], 'sources': sorted(found[k]['sources']), 'count': found[k]['count']} for k in keep]
    out.sort(key=lambda p: (p['kind'] != 'named', -len(p['sources']), -p['count'], p['name'].lower()))
    return out[:6]

# ---------------------------------------------------------------- brand
def hashtag_stems(tags):
    return [(t, norm(t)) for t in tags if t]

def extract_brand(rec, texts, lex, links):
    owner = rec.get('owner_username') or ''
    ofull = rec.get('owner_full_name') or ''
    okey = norm(owner)
    cands = {}
    def cand(handle=None, name=None):
        b = lex.find(handle, name)
        key = b['slug'] if b else norm(handle or name)
        if not key: return None
        c = cands.setdefault(key, {'key': key, 'name': (b['name'] if b else None), 'handle': None, 'catalog': b['slug'] if b else None,
                                   'aliases': set(), 'w': {}, 'ev': {}})
        if handle and not c['handle']: c['handle'] = handle
        if name and not c['name']: c['name'] = name
        for v in (handle, name):
            if v and len(norm(v)) >= 3: c['aliases'].add(norm(v))
        if b:
            for n in b['names'] + b['handles']: c['aliases'].add(norm(n))
        return c
    def bump(c, src, w, detail):
        if c is None: return
        if w > c['w'].get(src, 0): c['w'][src] = w; c['ev'][src] = detail
    coauthors = [x for x in (rec.get('coauthors') or []) if norm(x.get('username')) != okey]
    tagged = [x for x in (rec.get('tagged_users') or []) if norm(x.get('username')) != okey]
    mentions = rec.get('mentions') or []
    caption = texts.get('caption') or ''
    paid = bool(rec.get('paid_partnership'))
    tags = rec.get('hashtags') or []
    disclosure = [('#' + t) for t in tags if norm(t) in AD_TAG_EXACT or any(p in norm(t) for p in AD_TAG_PART)]
    # account type
    ob = lex.find(owner, ofull)
    brandish = bool(ob) or bool(BIZ_RX.search(ofull) or BIZ_RX.search(owner.replace('_', ' ').replace('.', ' ')))
    ev_acc = []
    if brandish: ev_acc.append('owner is a known catalog brand' if ob else 'account name looks like a business (' + (BIZ_RX.search(ofull) or BIZ_RX.search(owner)).group(0) + ')')
    partnered = paid or bool(disclosure) or bool(coauthors)
    if brandish: acc = 'brand'
    elif partnered:
        acc = 'creator'
        if paid: ev_acc.append('paid partnership label')
        if disclosure: ev_acc.append('ad disclosure hashtag ' + disclosure[0])
        if coauthors: ev_acc.append('co-authored with @' + coauthors[0].get('username', ''))
    else: acc = 'unknown'
    # owner candidate
    if owner or ofull:
        c = cand(owner, re.split(r'\s*[|•·]\s*', ofull)[0] if ofull else None)
        if acc == 'brand': bump(c, 'owner', 3.0, 'posted by the brand account @' + owner)
        elif acc == 'unknown': bump(c, 'owner', 1.0, 'account @' + owner + ' (nothing says it is a brand)')
        elif c: cands.pop(c['key'], None)   # a creator is not the brand
    for x in coauthors:
        c = cand(x.get('username'), x.get('full_name')); bump(c, 'coauthor', 3.0, 'co-author @' + x.get('username', ''))
    for x in tagged:
        c = cand(x.get('username'), x.get('full_name')); bump(c, 'tagged', 1.0, 'tagged @' + x.get('username', ''))
    for h in mentions:
        h = h.lstrip('@')
        if norm(h) == okey: continue
        c = cand(h)
        ctx = 0
        for m in re.finditer(r'@' + re.escape(h) + r'\b', caption, re.I):
            if CONTEXT_BEFORE.search(caption[max(0, m.start() - 24):m.start()]): ctx = 1.0
        bump(c, 'mention', 1.5 + ctx, '@' + h + ' in caption' + (' (credit/partner wording)' if ctx else ''))
    for key_text, src, w in ((caption, 'caption', 2.5), (texts.get('transcript') or '', 'transcript', 2.5), (texts.get('ocr') or '', 'on-screen text', 2.5)):
        for m in DISCLOSE_RX.finditer(key_text):
            c = cand(None, m.group(1)); bump(c, 'disclosure-phrase', w, 'named in a sponsorship line: "' + snippet(key_text, m, 20) + '"')
    # catalog names in free text
    low = {s: re.sub(r'\s+', ' ', (t or '').lower()) for s, t in texts.items()}
    for b in lex.brands:
        for src, w in (('caption', 2.0), ('transcript', 2.0), ('ocr', 1.5)):
            if b.get('strict') and src != 'ocr': continue
            if b.get('strict'): continue
            if any(rx.search(low.get(src, '')) for rx in b['_rx']):
                c = cand(b['handles'][0] if b['handles'] else None, b['name'])
                bump(c, {'caption': 'name-caption', 'transcript': 'name-transcript', 'ocr': 'name-ocr'}[src], w, 'name said/written in ' + {'caption': 'the caption', 'transcript': 'the voice track', 'ocr': 'on-screen text'}[src])
    # links
    for l in links:
        stem = norm(re.sub(r'^https?://(?:www\.)?', '', l['url']).split('/')[0].split('.')[0])
        for c in list(cands.values()):
            if stem and len(stem) >= 4 and any(stem == a or (len(a) >= 5 and a in stem) for a in c['aliases']):
                bump(c, 'link', 1.5, 'link ' + l['url'])
        b = lex.alias.get(stem)
        if b: bump(cand(b['handles'][0] if b['handles'] else None, b['name']), 'link', 2.0, 'link ' + l['url'])
    # hashtags / paid partnership corroboration
    for t, k in hashtag_stems(tags):
        for c in cands.values():
            if any(len(a) >= 4 and a in k for a in c['aliases']): bump(c, 'hashtag', 1.5, '#' + t)
    if paid:
        for c in cands.values():
            if set(c['w']) & {'coauthor', 'tagged', 'mention'}: bump(c, 'paid', 2.0, 'post is labelled a paid partnership')
    ranked = []
    for c in cands.values():
        score = round(sum(c['w'].values()), 1)
        ev = [c['ev'][s] for s in sorted(c['w'], key=lambda s: -c['w'][s])]
        ranked.append({'name': c['name'] or ('@' + c['handle'] if c['handle'] else c['key']), 'handle': c['handle'], 'catalog_brand': c['catalog'],
                       'score': score, 'evidence': ev[:6]})
    ranked.sort(key=lambda r: -r['score'])
    brand = None
    if ranked and ranked[0]['score'] >= 3.0:
        t = ranked[0]
        brand = {'name': t['name'], 'handle': t['handle'], 'confidence': 'high' if t['score'] >= 6 else 'medium', 'score': t['score'],
                 'catalog_brand': t['catalog_brand'], 'evidence': t['evidence']}
    others = [r for r in (ranked[1:] if brand else ranked) if r['score'] >= 1.0][:4]
    return brand, others, acc, ev_acc, disclosure

# ---------------------------------------------------------------- orchestrator
def parse_caption_bits(caption):
    return (sorted({m.lower() for m in re.findall(r'@([A-Za-z0-9._]{2,30})', caption or '')}),
            sorted({m for m in re.findall(r'#([A-Za-z0-9_]{2,60})', caption or '')}))

def find_links(texts):
    out, seen = [], set()
    for src in ('caption', 'ocr'):
        for m in URL_RX.finditer(texts.get(src) or ''):
            u = m.group(1).rstrip('.,')
            host = re.sub(r'^https?://(?:www\.)?', '', u.lower()).split('/')[0]
            if any(host.endswith(d) for d in SKIP_DOMAINS) or host in seen or len(host) < 5: continue
            seen.add(host); out.append({'url': u, 'source': 'caption' if src == 'caption' else 'on-screen text'})
    for m in SPOKEN_DOMAIN.finditer(texts.get('transcript') or ''):
        host = m.group(1).lower() + '.' + re.sub(r'\s+dot\s+', '.', m.group(2).lower())
        if host not in seen: seen.add(host); out.append({'url': host, 'source': 'voice track'})
    return out[:6]

def find_codes(texts):
    codes, ev = [], []
    for src, text in texts.items():
        for rx in CODE_RX:
            for m in rx.finditer(text or ''):
                c = m.group(1)
                if c.lower() in CODE_STOP or (src == 'transcript' and len(c) < 4): continue
                if c.islower() and not re.search(r'\d', c) and src != 'transcript' and not re.search(r'(use|with|promo|discount|coupon|voucher)\s', m.group(0), re.I): continue
                u = c.upper()
                if u not in codes: codes.append(u); ev.append(snippet(text, m, 30))
    return codes[:4], ev[:4]

def find_cta(texts):
    out, seen = [], set()
    for src, label in (('caption', 'caption'), ('transcript', 'voice track'), ('ocr', 'on-screen text')):
        t = texts.get(src) or ''
        for name, rx in CTA_RX:
            m = rx.search(t)
            if m and name not in seen: seen.add(name); out.append({'type': name, 'source': label, 'text': snippet(t, m, 25)})
    return out[:6]

def hook_text(rec, texts, media):
    tr = (rec.get('transcript') or '').strip()
    if tr:
        s = re.split(r'(?<=[.!?])\s+', re.sub(r'\s+', ' ', tr))[0]
        return ' '.join(s.split()[:24]), 'voice track'
    if media and media['first']:
        first = [l for f, l in media['first'] if len(l) >= 8]
        if first: return first[0], 'on-screen text'
    cap = (rec.get('caption') or '').strip()
    if cap: return re.split(r'(?<=[.!?\n])\s+', cap)[0][:140], 'caption'
    return None, None

def creative_format(rec, media, speech):
    out, basis = [], []
    typ = rec.get('type'); frames = (media or {}).get('frames') or 0
    face = (media or {}).get('frames_with_face') or 0
    txt = (media or {}).get('frames_with_text') or 0
    if typ == 'carousel': out.append('carousel')
    if typ == 'image': out.append('static image')
    if typ in ('video', 'carousel') and any(s.get('type') == 'video' for s in rec.get('slides') or []):
        if speech and frames and face / frames >= 0.5: out.append('talking head'); basis.append(f'face in {face}/{frames} frames + speech')
        elif speech: out.append('voiceover / b-roll')
        else: out.append('no speech (music only)')
        if frames and txt / frames >= 0.6: out.append('text-led / captions'); basis.append(f'on-screen text in {txt}/{frames} frames')
    elif frames and txt / frames >= 0.6: out.append('text-led / captions')
    return out, basis

def extract_record(rec, media_for, workdir, lex=None, overrides=None, with_media=True):
    t0 = time.time()
    lex = lex or Lex(load_lexicon())
    caption = rec.get('caption') or ''
    men, htags = parse_caption_bits(caption)
    r = dict(rec)
    r['mentions'] = sorted(set(m.lstrip('@').lower() for m in (rec.get('mentions') or [])) | set(men))
    r['hashtags'] = list(dict.fromkeys((rec.get('hashtags') or []) + htags))
    transcript = (rec.get('transcript') or '').strip()
    media = None; inputs = 'caption+transcript'
    if with_media and rec.get('slides'):
        try:
            media = read_media(rec, media_for, workdir)
            inputs = 'caption+transcript+frames' if media['frames'] else inputs
        except Exception as e:
            print('  WARN media read failed:', str(e)[:100]); media = None
    ocr_lines = (media or {}).get('lines') or []
    texts = {'caption': caption, 'transcript': transcript, 'ocr': '\n'.join(ocr_lines)}
    links = find_links(texts)
    brand, others, acc, ev_acc, disclosure = extract_brand(r, texts, lex, links)
    products = find_products(texts)
    codes, code_ev = find_codes(texts)
    cta = find_cta(texts)
    # offer snippets via the same offer regexes the ad tags use
    import tag_ads
    all_text = '\n'.join(x for x in (caption, '\n'.join(ocr_lines)) if x)
    offer_text = []
    for name, rx in tag_ads.OFFER_RX:
        for src, t in (('caption', caption), ('transcript', transcript), ('on-screen text', texts['ocr'])):
            m = rx.search(t or '')
            if m: offer_text.append({'type': name, 'source': src, 'text': snippet(t, m, 35)}); break
    pseudo = {'headline': None, 'body': all_text, 'description': None, 'cta': None,
              'videos': [s['src'] for s in rec.get('slides') or [] if s.get('type') == 'video']}
    tg = tag_ads.rule_tags(pseudo, {'text': transcript}); tag_ads.validate(tg); tg.pop('v', None)
    if codes and tg['offer'] == ['none']: tg['offer'] = ['sale/limited time']
    speech = bool(transcript)
    fmt, basis = creative_format(rec, media, speech)
    ht, hs = hook_text(rec, texts, media)
    loc = rec.get('location')
    out = {
        'brand': brand, 'brand_candidates': others, 'products': products,
        'on_screen_text': ocr_lines,
        'ocr': {'engine': 'rapidocr', 'frames': (media or {}).get('frames', 0), 'frames_with_text': (media or {}).get('frames_with_text', 0)} if media else None,
        'cta': cta, 'links': links, 'discount_codes': codes, 'offer_text': offer_text[:4],
        'account_type': acc, 'account_evidence': ev_acc, 'ad_disclosure': disclosure,
        'creative': {'format': fmt, 'format_basis': basis, 'hook_text': ht, 'hook_source': hs,
                     'has_speech': speech if any(s.get('type') == 'video' for s in rec.get('slides') or []) else None,
                     'faces': f"{(media or {}).get('frames_with_face', 0)}/{(media or {}).get('frames', 0)}" if media else None},
        'mentions': r['mentions'], 'tagged_users': rec.get('tagged_users') or [], 'coauthors': rec.get('coauthors') or [],
        'location': loc, 'tags': tg,
        'extract': {'version': VERSION, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'inputs': inputs, 'seconds': round(time.time() - t0, 1)},
    }
    out['hashtags'] = r['hashtags']
    ov = (overrides or {}).get(rec.get('id'))
    if ov: apply_override(out, ov)
    return out

def apply_override(out, ov):
    """ig-overrides.json entry (agent-reviewed): {"brand": "Name" | {name,handle}, "products": ["x"], "tags": {...}, "discount_codes": [..]}"""
    b = ov.get('brand')
    if isinstance(b, str): out['brand'] = {'name': b, 'handle': None, 'confidence': 'high', 'score': 9.9, 'catalog_brand': None, 'evidence': ['reviewed by the bot'], 'source': 'reviewed'}
    elif isinstance(b, dict): out['brand'] = {'confidence': 'high', 'score': 9.9, 'evidence': ['reviewed by the bot'], 'source': 'reviewed', **b}
    elif b is False: out['brand'] = None
    if 'products' in ov: out['products'] = [{'name': p, 'kind': 'item', 'sources': ['reviewed'], 'count': 1} for p in ov['products']]
    if 'discount_codes' in ov: out['discount_codes'] = ov['discount_codes']
    if 'tags' in ov: out['tags'] = {**out['tags'], **ov['tags'], 'source': 'reviewed'}
    out['extract']['reviewed'] = True

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--build-lexicon', action='store_true'); ap.add_argument('--record'); ap.add_argument('--media-root', default=os.path.join(paths.IG_STATE_DIR, 'media'))
    a = ap.parse_args()
    if a.build_lexicon:
        b = build_lexicon(); print(f'lexicon: {len(b)} brands -> {LEXICON_PATH}'); return
    if a.record:
        rec = json.load(open(a.record))
        wd = tempfile.mkdtemp(prefix='igx-')
        res = extract_record(rec, lambda k: (os.path.join(a.media_root, k) if os.path.exists(os.path.join(a.media_root, k)) else None), wd)
        print(json.dumps(res, indent=1, ensure_ascii=False))

if __name__ == '__main__':
    main()
