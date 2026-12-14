"""メモ「四季報特色欄DB」から問題データを作り、パスワードで暗号化して data.bin に置く。
使い方: python tools/build.py   （メモを更新したら回して、コミット・プッシュ）
パスワードは local/pw.txt（Git対象外）。公開側のコード・コミット文・README に数字を書かない。"""
import gzip, json, os, re, sys, unicodedata
from pathlib import Path
import openpyxl
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
NOTE = max((Path.home() / "notes/notes/投資").glob("四季報特色欄DB_*.md"))
JPX = ROOT / "local/data_j.xlsx"  # 東証上場銘柄一覧。tools/update_jpx.py が毎月入れ替える
N225 = Path.home() / "easy-hayaoshi-quiz/data/stock_meta/n225.txt"  # 日経平均の構成銘柄（入れ替えがあったらここを直す）
ITER = 1_000_000  # app.js の ITER と同じにする

nfkc = lambda s: unicodedata.normalize("NFKC", s)
SUFFIX = re.compile(r"(ホールディングス|ホールディング|グループ本社|グループ|HD|カンパニー|コーポレーション|インターナショナル|ジャパン)$", re.I)

# 名前の一部（統合前の社名・ブランド・親会社名）が特色にそのまま出ていて答えが見える銘柄。伏せる語を目で読んで決めた
EXTRA = {
    "2124": "JAC", "2296": "伊藤ハム 米久", "2433": "博報堂", "2587": "サントリー", "2689": "ディーブイエックス", "2760": "東京エレクトロン",
    "3053": "ペッパー", "3087": "ドトール", "3088": "ココカラ", "3099": "三越 伊勢丹", "3151": "バイタル ケーエスケー", "3183": "ウイン",
    "3377": "バイク王", "3626": "TIS", "3635": "コーエー テクモ", "4031": "片倉 コープ", "4151": "協和 キリン", "4360": "マナック",
    "4689": "LINE ヤフー", "4733": "オービック", "4832": "JFE", "4838": "SKIYAKI", "4927": "ポーラ オルビス", "5757": "サンエツ", "5869": "早稲田",
    "6023": "ダイハツ", "6141": "DMG", "6209": "リケン", "6460": "セガ サミー", "6479": "ミツミ", "6597": "HPC", "6632": "ケンウッド",
    "6819": "伊豆シャボテン", "7189": "西日本", "7832": "バンダイ ナムコ", "8060": "キヤノン", "8133": "伊藤忠", "8198": "マックスバリュ",
    "8304": "あおぞら", "8309": "三井住友", "8316": "三井住友", "8359": "八十二 長野", "8425": "みずほ", "8566": "リコー", "8729": "ソニー",
    "8737": "あかつき", "8841": "TOC", "8844": "コスモス", "9010": "富士急", "9412": "スカパー", "9423": "フォーバル", "9635": "武蔵野",
    "9640": "セゾン", "9684": "スクウェア エニックス", "9713": "ロイヤル", "9832": "オートバックス", "9845": "パーカ", "9846": "天満屋",
    "9853": "ルノアール", "3116": "トヨタ", "2653": "イオン", "4343": "イオン", "7512": "イオン", "8570": "イオン",
}


def core(name):
    a, p = nfkc(name).replace(" ", ""), None
    while a != p:
        p, a = a, SUFFIX.sub("", a) or a
    return a


def mask(text, words):
    """全角半角・大文字小文字・空白の違いを無視して words を〇〇にする"""
    chars, pos = [], []
    for i, ch in enumerate(text):
        for c in nfkc(ch).lower():
            if not c.isspace():
                chars.append(c); pos.append(i)
    flat, hit = "".join(chars), [False] * len(text)
    for w in words:
        w = nfkc(w).lower().replace(" ", "")
        for m in re.finditer(re.escape(w), flat):
            if w.isascii() and m.start() and flat[m.start() - 1].isascii() and flat[m.start() - 1].isalnum():
                continue  # 英単語の途中は伏せない
            for i in range(pos[m.start()], pos[m.end() - 1] + 1):
                hit[i] = True
    out, i = "", 0
    while i < len(text):
        if hit[i]:
            while i < len(text) and hit[i]:
                i += 1
            out += "〇〇"
        else:
            out += text[i]; i += 1
    return out


def main():
    ws = openpyxl.load_workbook(JPX, read_only=True).active
    jpx = {str(r[1]): r for r in ws.iter_rows(min_row=2, values_only=True)}
    asof = str(next(iter(jpx.values()))[0])
    n225 = {l.strip() for l in N225.read_text(encoding="utf-8").splitlines() if l.strip() and not l.startswith("#")}
    items, skipped, masked = [], [], []
    for line in NOTE.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^([0-9][0-9A-Z]{3,4}) (.+?) \| (.+)$", line)
        if not m:
            continue
        code, name, text = m.groups()
        if text == "特色欄なし":
            skipped.append(code); continue
        name = re.sub(r"\s+", " ", re.sub(r"[Ａ-Ｚａ-ｚ０-９＆．　]", lambda c: nfkc(c.group()), name)).strip()
        words = [w for w in [core(name)] + EXTRA.get(code, "").split() if len(w) >= 2]
        q = mask(text, words)
        if q != text:
            masked.append((code, name, q))
        j = jpx.get(code)
        market = re.sub(r"（.*", "", j[3]) if j else ""
        index = ("N" if code in n225 else "") + ("T" if j and str(j[9]).startswith("TOPIX") else "")  # TOPIX は JPX の規模区分が付いている銘柄
        items.append([code, name, text, q if q != text else "", market, j[5] if j else "", index])
    codes = [i[0] for i in items]
    print("日経225", sum("N" in i[6] for i in items), "/ TOPIX", sum("T" in i[6] for i in items))
    assert len(set(codes)) == len(codes)
    unused = [c for c in EXTRA if c not in {m[0] for m in masked}]
    title = re.search(r"^title: (.+)$", NOTE.read_text(encoding="utf-8"), re.M).group(1)
    raw = json.dumps({"source": title, "asof": asof, "items": items}, ensure_ascii=False, separators=(",", ":")).encode()
    pw = (ROOT / "local/pw.txt").read_text().strip().encode()
    salt, iv = os.urandom(16), os.urandom(12)
    key = PBKDF2HMAC(hashes.SHA256(), 32, salt, ITER).derive(pw)
    (ROOT / "data.bin").write_bytes(salt + iv + AESGCM(key).encrypt(iv, gzip.compress(raw, 9), None))
    (ROOT / "local/masked.txt").write_text("\n".join(" ".join(m) for m in masked), encoding="utf-8")
    print(f"{len(items)}問 / 特色なしで除外 {len(skipped)} / 伏せ字 {len(masked)} / 伏せ語が見つからない {unused} / {(ROOT / 'data.bin').stat().st_size}バイト")


if __name__ == "__main__":
    main()
