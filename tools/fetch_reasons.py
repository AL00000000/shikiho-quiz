"""株探の年末特集「今年の株価上昇率ランキング」から、各社に付いている材料の見出し（その年に上がった背景）を集め、local/reasons.json に置く。
記事の一覧は株探ログ（kabulog）の gainers_yearly.html にある記事番号。新しい年の特集が出たら回し直して build.py を回す。
答えのあとに出す補足にだけ使う（問題文は特色欄のまま）。"""
import html, json, re, sys, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAGE = Path.home() / "kabulog/kabutan-ranking/docs/gainers_yearly.html"
OUT = ROOT / "local/reasons.json"


def text(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    t = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
    t = re.sub(r"<script.*?</script>|<style.*?</style>", "", t, flags=re.S)
    return re.sub(r"\n\s*\n+", "\n", html.unescape(re.sub(r"<[^>]+>", "\n", t)))


def main():
    D = json.loads(re.search(r"const D=(\[.*?\]);", PAGE.read_text(encoding="utf-8")).group(1))
    arts = sorted({(r[0], r[8]) for r in D if r[8]})
    out = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    for y, a in arts:
        key = f"{y}/{a}"
        if key in out:
            continue
        t = text(f"https://kabutan.jp/news/marketnews/?b={a}")
        # 「１. <\n3350\n> メタプラ　東証Ｓ　1947　3480　\nビットコイン価格が… (12/05)」
        # 2013〜2015年の特集には見出しがない。日付のない見出しもある
        rows = re.findall(r"\n\s*[0-9０-９]+\s*[.．]\s*<\n([0-9A-Z]{4})\n>[^\n]*\n([^\n<]+?)\s*(?:\((\d\d/\d\d)\))?[ \t\u3000]*(?=\n)", t)
        out[key] = {c: h.strip() + (f"（{y}/{int(d[:2])}/{int(d[3:])}）" if d else f"（{y}年）") for c, h, d in rows if not re.fullmatch(r"[\d\s.]+", h)}
        print(y, a, len(rows))
        time.sleep(2)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
