#!/usr/bin/env python3
"""Free, local ad tagger (no LLM API). Rule-based first pass + reviewed overrides.

Usage:
  python3 tag_ads.py --ads <ads.json> --transcripts <transcripts.json> --out <tags.json>
         [--overrides <tag-overrides.json>] [--only-new] [--review-out <review.txt>]

- --only-new: keep existing entries in --out and tag only ad ids that are missing.
- --overrides: JSON {ad_id: {hook?, angles?, offer?, production?}} written by the agent after
  reading each ad (the routine agent reviews the rule pass for new ads; see README).
  Reviewed entries get "source": "reviewed"; untouched ones keep "source": "rules".
- --review-out: compact text dump (one block per ad: brand, copy excerpt, transcript excerpt,
  proposed tags) for the agent to read and correct.
Schema per ad id:
  {"hook": str, "angles": [str, ...1-2], "offer": [str, ...] (["none"] if none),
   "format": "video"|"image", "production": "ugc"|"produced"|null, "source": "rules"|"reviewed", "v": 1}
"""
import argparse, json, os, re

HOOKS = ["problem/solution", "demo", "testimonial/UGC", "before-after", "unboxing", "founder story",
         "humour", "social proof", "comparison", "listicle", "lifestyle", "other"]
ANGLES = ["gifting", "durability", "convenience", "price/value", "quality", "identity/tribe", "health",
          "aesthetics", "comfort", "performance", "sustainability"]
OFFERS = ["none", "% off", "$ off", "free shipping", "free gift", "bundle", "BOGO", "sale/limited time"]

def rx(p): return re.compile(p, re.I)
OFFER_RX = [
    ("% off", rx(r"\b\d{1,2}\s?%\s*(off|discount|sitewide|less)\b|\b(save|extra|take|get)\s+\d{1,2}\s?%|\bup\s+to\s+\d{1,2}\s?%\s*(off|less|savings|discount)|\d{1,2}\s?[-–]\s?\d{1,2}\s?%\s*off|\b\d{1,2}\s?%\s*off\s+(your|first|all|everything)")),
    ("$ off", rx(r"(save|take)\s+(an?\s+)?(extra\s+)?[$£€]\s?\d[\d,.]*|[$£€]\s?\d[\d,.]*\s*off\b")),
    ("free shipping", rx(r"free\s+(standard\s+|express\s+)?(shipping|delivery|postage)|ships?\s+free")),
    ("free gift", rx(r"free\s+(gift|bonus|mystery)|bonus\s+(gift|pack)|gift\s+with\s+purchase|\bgwp\b|mystery\s+box|free\s+(?!shipping|delivery|postage|returns|standard|express|metro)[\w' -]{2,30}\s+with\s+(every|your|any|all)\s+(\w+\s+)?(order|purchase)s?|(get|receive|claim|score)\s+(a\s+)?free\s+(?!shipping|delivery|postage|returns|standard|express|metro)\w+")),
    ("bundle", rx(r"\bbundle|\bvalue\s+pack|\bcombo\b|\bkit\s+(deal|offer)|\bstarter\s+(kit|pack|set)\b")),
    ("BOGO", rx(r"buy\s+one,?\s+get\s+one|\bbogo\b|\bb1g1\b|buy\s+\d+,?\s+get\s+\d+|\b\d\s+for\s+[$£€]")),
    ("sale/limited time", rx(r"\bsale\b|black\s+friday|cyber\s+(monday|week)|\bbfcm\b|limited[-\s]time|ends\s+(tonight|soon|midnight|today|sunday|monday)|today\s+only|last\s+chance|while\s+stocks?\s+last|\bhurry\b|lowest\s+price|biggest\s+(sale|deal)|doorbuster|flash\s+(sale|deal)|deal\s+(ends|won't\s+last)|early\s+access|boxing\s+day|clearance")),
]
ANGLE_RX = [
    ("gifting", rx(r"\bgift|christmas|xmas|stocking|secret\s+santa|for\s+(him|her|dad|mum|mom)\b|father'?s\s+day|mother'?s\s+day|holiday|present\b|valentine")),
    ("durability", rx(r"durab|lifetime\s+warranty|built\s+to\s+last|tough|indestructible|heavy[-\s]duty|lasts?\s+(for\s+)?(years|forever|a\s+lifetime)|rugged|won'?t\s+(break|rip|crack)|bomb[-\s]?proof|warranty|abrasion|scratch[-\s]resist")),
    ("convenience", rx(r"\beasy\b|effortless|in\s+seconds|hands[-\s]free|no\s+more\s+|convenien|on\s+the\s+go|fits\s+in\s+your\s+pocket|one[-\s]tap|quick\s+(release|setup)|lightweight|portable|saves?\s+(you\s+)?time|dishwasher[-\s]safe|clean[-\s]?up")),
    ("price/value", rx(r"\bsave\b|\bvalue\b|price|affordable|cheap|\bdeal\b|\boff\b|worth\s+(it|every)|half\s+the\s+cost|\bbudget\b")),
    ("quality", rx(r"premium|quality|craftsman|handmade|hand[-\s]crafted|finest|professional|restaurant[-\s]quality|luxur|best[-\s]in[-\s]class|engineered|precision")),
    ("identity/tribe", rx(r"\btradies?\b|\btrades(man|people)?\b|\bmates?\b|\baussie|australian[-\s](made|owned)|community|join\s+(the|our)|\bour\s+crew\b|\bwork\s?wear|built\s+for\s+(the\s+)?(job|men|tradies)|\bmen\s+who\b|for\s+real\s+(men|women)|\bfam\b")),
    ("health", rx(r"\bhealth|sleep|testosterone|energy|metabolism|gut\b|wellness|stress|anxiety|hearing|noise|tinnitus|immune|supplement|vitamin|lymph|bloat|weight|libido|recovery|non[-\s]toxic|pfas|ptfe|chemicals?\b")),
    ("aesthetics", rx(r"\bstyle|stylish|gorgeous|beautiful|aesthetic|\blook(s|ing)?\s+(good|great|amazing)|colou?rs?\b|colorway|design|sleek|minimal|fashion|outfit|\bchic\b|elegant|cute\b|jewell?ery|necklace|bracelet|ring\b|glow")),
    ("comfort", rx(r"comfort|\bcomfy|\bsoft\b|cosy|cozy|breathable|cushion|all[-\s]day\s+wear|plush|mattress|pillow|relax")),
    ("performance", rx(r"performance|power(ful)?\b|\bfast\b|grip|traction|torque|waterproof|weatherproof|insulat|keeps?\s+(it\s+|drinks?\s+)?(cold|hot|ice)|non[-\s]?stick|sear|mount|secure|holds?\b")),
    ("sustainability", rx(r"sustainab|eco[-\s]friendly|recycled|plastic[-\s]free|biodegrad|carbon|planet|organic|compostable|ethical")),
]
HOOK_RX = [
    ("before-after", rx(r"before\s+(and|&|/)\s+after|\bbefore\s*:|\bafter\s*:|transformation|results?\s+after\s+\d+\s+(days|weeks)|day\s+1\s+vs|\bweeks?\s+later")),
    ("unboxing", rx(r"unbox|what'?s\s+in\s+the\s+box|let'?s\s+open|just\s+arrived|came\s+in\s+the\s+mail|package\s+(came|arrived)")),
    ("founder story", rx(r"\bfounder|i\s+started\s+(this|the)\s+(company|brand|business)|we\s+started\s+\w+\s+(because|when|in\s+(19|20)\d\d)|our\s+story|started\s+in\s+(my|a|our)\s+(garage|kitchen|shed)|co-?founder")),
    ("comparison", rx(r"\bvs\.?\b|versus|compared\s+to|unlike\s+(other|most|traditional|cheap)|other\s+brands|cheap\s+(knock-?offs|alternatives)|the\s+difference\s+between|switch(ed)?\s+from|better\s+than")),
    ("listicle", rx(r"^\s*(\d+|three|four|five|top)\s+(reasons|ways|things|tips|signs|mistakes|hacks|features)|\b\d+\s+(reasons|ways|things|tips|signs|mistakes|hacks)\s+(why|to|you)|reasons\s+why")),
    ("social proof", rx(r"\d[\d,.]*\+?\s*(k\s+)?(\d+\s*)?(happy\s+|five[-\s]star\s+|5[-\s]star\s+|verified\s+)?(customers|reviews|tradies|people|owners|users|sold|households|aussies)|\bbest[-\s]?sell|sold\s+out|as\s+seen\s+(on|in)|award[-\s]winning|rated\s+\d|\d(\.\d)?\s*(stars?|★)|trusted\s+by|over\s+\d[\d,]*\s*(million|m)\b|viral|tiktok\s+made\s+me")),
    ("testimonial/UGC", rx(r"^\W*(i\b|i'?ve\b|i'?m\b|my\b|me\b|honestly|okay\s+so|so\s+i|this\s+is\s+my|ok\s+so|let\s+me\s+tell\s+you|i\s+was\s+today)|\breview\b|\"[^\"]{20,}\"\s*[-–—]\s*\w+|★★★★★|⭐⭐⭐⭐⭐|i\s+(love|tried|bought|got|use|switched|wasn'?t\s+sure)")),
    ("problem/solution", rx(r"tired\s+of|ditch\s+(your|the)|too\s+busy|streak|chaf|sick\s+of|struggl|no\s+more\s+|say\s+goodbye|stop\s+\w+ing|problem|fix(es)?\b|finally\b|annoying|hate\s+(when|it)|ever\s+(had|wondered|noticed)|can'?t\s+(sleep|stand|find)|ruined|keeps?\s+(falling|breaking|slipping)|\bpain\b|struggle|is\s+your\s+\w+\s+(killing|ruining)|why\s+(your|you)")),
    ("humour", rx(r"\blol\b|😂|🤣|\bjoke|\bprank|plot\s+twist|pov\s*:|when\s+your\s+(wife|husband|missus|mate|boss)|nobody:|me\s+when")),
    ("demo", rx(r"watch\s+(this|how|me)|here'?s\s+how|how\s+(it|to)\s+(works|use)|let\s+me\s+show|look\s+at\s+(this|how)|see\s+how|in\s+action|step\s+\d|just\s+(clip|snap|click|twist|press)|tested|test\s+(it|this)|drop\s+test")),
]
FIRST_PERSON = rx(r"\b(i|i'm|i've|i'd|my|me|myself)\b")

def text_of(a):
    return " ".join(x for x in [a.get("headline"), a.get("body"), a.get("description"), a.get("cta")] if x)

def rule_tags(a, tr):
    copy = text_of(a)
    t = (tr or {}).get("text") or ""
    both = copy + "\n" + t
    is_video = bool(a.get("videos"))
    offer = [o for o, r in OFFER_RX if r.search(both)]
    if not offer: offer = ["none"]
    scores = []
    for name, r in ANGLE_RX:
        n = len(r.findall(both))
        if n: scores.append((n, name))
    if offer != ["none"]:
        scores = [(n + 2, nm) if nm == "price/value" else (n, nm) for n, nm in scores] or [(2, "price/value")]
        if not any(nm == "price/value" for _, nm in scores): scores.append((2, "price/value"))
    scores.sort(key=lambda x: (-x[0], ANGLES.index(x[1])))
    angles = [n for _, n in scores[:2]] or ["quality"]
    hook = None
    lead = (t[:400] if t else "") + "\n" + copy[:400]
    for name, r in HOOK_RX:
        if r.search(lead): hook = name; break
    if not hook:
        hook = "demo" if is_video else "lifestyle"
    prod = None
    if is_video and t:
        words = max(1, len(t.split()))
        fp = len(FIRST_PERSON.findall(t))
        prod = "ugc" if fp / words > 0.04 else "produced"
    elif is_video:
        prod = "produced"
    return {"hook": hook, "angles": angles, "offer": offer, "format": "video" if is_video else "image",
            "production": prod, "source": "rules", "v": 1}

def validate(tag):
    assert tag["hook"] in HOOKS, tag
    assert 1 <= len(tag["angles"]) <= 2 and all(x in ANGLES for x in tag["angles"]), tag
    assert tag["offer"] and all(x in OFFERS for x in tag["offer"]), tag
    assert ("none" not in tag["offer"]) or tag["offer"] == ["none"], tag
    assert tag["format"] in ("video", "image") and tag["production"] in ("ugc", "produced", None), tag

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ads", required=True); ap.add_argument("--transcripts", required=True)
    ap.add_argument("--out", required=True); ap.add_argument("--overrides")
    ap.add_argument("--only-new", action="store_true"); ap.add_argument("--review-out")
    ap.add_argument("--review-ids", help="comma list or @file of ids to include in --review-out")
    a = ap.parse_args()
    ads = json.load(open(a.ads))
    trs = json.load(open(a.transcripts)) if os.path.exists(a.transcripts) else {}
    out = json.load(open(a.out)) if (a.only_new and os.path.exists(a.out)) else {}
    ov = json.load(open(a.overrides)) if a.overrides and os.path.exists(a.overrides) else {}
    n_new = 0
    for ad in ads:
        i = ad["ad_id"]
        if i in out and i not in ov: continue
        tag = out.get(i) if i in out else rule_tags(ad, trs.get(i))
        if i not in out: n_new += 1
        if i in ov:
            tag = {**tag, **ov[i], "source": "reviewed"}
            if "none" in tag["offer"] and len(tag["offer"]) > 1: tag["offer"] = [x for x in tag["offer"] if x != "none"]
        validate(tag)
        out[i] = tag
    ids = {ad["ad_id"] for ad in ads}
    json.dump({k: out[k] for k in sorted(out) if k in ids}, open(a.out, "w"), indent=1, ensure_ascii=True)
    print(f"tagged {len(out)} ads ({n_new} new, {sum(1 for k in ov if k in ids)} overrides applied)")
    if a.review_out:
        want = None
        if a.review_ids:
            s = open(a.review_ids[1:]).read() if a.review_ids.startswith("@") else a.review_ids
            want = set(x.strip() for x in re.split(r"[,\s]+", s) if x.strip())
        with open(a.review_out, "w") as f:
            for ad in ads:
                if want is not None and ad["ad_id"] not in want: continue
                tg = out[ad["ad_id"]]
                copy = re.sub(r"\s+", " ", text_of(ad))[:260]
                t = re.sub(r"\s+", " ", (trs.get(ad["ad_id"]) or {}).get("text") or "")[:260]
                f.write(f"{ad['ad_id']} [{ad['brand_slug']}] {tg['format']}/{tg['production']} :: {tg['hook']} | {','.join(tg['angles'])} | {','.join(tg['offer'])}\n  C: {copy}\n")
                if t: f.write(f"  T: {t}\n")

if __name__ == "__main__":
    main()
