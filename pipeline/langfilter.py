"""English-only filter for ad copy (local and free: lingua-language-detector; run with pipeline/.venv/bin/python).

classify(ad) -> dict(lang, confidence, english_conf, en_stopword_ratio, letters, decision, reason, text)
decision: 'english' | 'non_english' | 'borderline_keep' | 'empty_keep'
Main copy = body + headline + description. CTA and caption are excluded: CTA labels are Meta UI
strings in the scraper's locale, and caption is usually a domain. URLs, #tags/@handles and
{{DCO placeholders}} are stripped.

An ad is 'non_english' only when its main copy is clearly another language:
  * lingua's top language is not English, with confidence >= 0.50, and
  * >= 25 letters of copy, and
  * English function words (the, and, you, with, ...) make up < 10% of the words.
The function-word check stops English copy full of brand/product names (or a few foreign words)
from being dropped, while foreign sentences that only contain English product names still are.
Empty copy is kept ('empty_keep'). Top-non-English but short/uncertain copy is kept ('borderline_keep').
"""
import re
from lingua import Language, LanguageDetectorBuilder
_det = LanguageDetectorBuilder.from_all_languages().with_preloaded_language_models().build()
_URL = re.compile(r'https?://\S+|www\.\S+|\b\S+\.(com|au|co|uk|us|nz|net|org|shop|store)\b\S*', re.I)
_TAG = re.compile(r'[#@]\w+')
# English function words that are not also common words in the main European languages seen in ads.
EN_STOP = set('''the and you your yours with for our ours this that these those what when where which who why how
is are was were be been being have has had do does did not just more most only than then them they their
it its it's we us i my me he she his her will would can could should from about into over out up off all any
every each get got make made new now here there by of to at on as or if so no yes very too also back still'''.split())
_WORD = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)?", re.U)
def _text(ad):
    g = lambda *ks: next((ad.get(k) for k in ks if ad.get(k)), None)
    parts = [g('body'), g('headline', 'title'), g('description', 'link_description')]
    t = '\n'.join(p for p in parts if isinstance(p, str) and p.strip())
    t = _TAG.sub(' ', _URL.sub(' ', t))
    t = re.sub(r'\{\{[^}]*\}\}', ' ', t)
    return t.strip()
def classify(ad):
    t = _text(ad); letters = sum(ch.isalpha() for ch in t)
    if letters == 0:
        return {'lang': None, 'confidence': None, 'english_conf': None, 'en_stopword_ratio': None, 'letters': 0,
                'decision': 'empty_keep', 'reason': 'no text', 'text': t}
    conf = _det.compute_language_confidence_values(t)
    top = conf[0]; en = next((c.value for c in conf if c.language == Language.ENGLISH), 0.0)
    words = [w.lower() for w in _WORD.findall(t)]
    ratio = sum(w in EN_STOP for w in words) / len(words) if words else 0.0
    base = {'lang': top.language.name.lower(), 'confidence': round(top.value, 3), 'english_conf': round(en, 3),
            'en_stopword_ratio': round(ratio, 3), 'letters': letters, 'text': t}
    if top.language == Language.ENGLISH:
        return {**base, 'decision': 'english', 'reason': 'top language English'}
    if letters >= 25 and top.value >= 0.50 and ratio < 0.10:
        return {**base, 'decision': 'non_english', 'reason': 'clearly another language'}
    if ratio >= 0.10:
        return {**base, 'decision': 'borderline_keep', 'reason': f'detector says {base["lang"]} but {ratio:.0%} English function words'}
    return {**base, 'decision': 'borderline_keep', 'reason': 'leans non-English but too short/uncertain'}
def is_english(ad):
    return classify(ad)['decision'] != 'non_english'
