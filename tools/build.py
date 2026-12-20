"""メモ「四季報特色欄DB」から問題データを作り、パスワードで暗号化して data.bin に置く。
使い方: python tools/build.py   （メモを更新したら回して、コミット・プッシュ）
パスワードは local/pw.txt（Git対象外）。公開側のコード・コミット文・README に数字を書かない。"""
import csv, gzip, io, json, os, re, sys, unicodedata, zipfile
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
EDINET = ROOT / "local/Edinetcode.zip"  # 会社名の読み。https://disclosure2dl.edinet-fsa.go.jp/searchdocument/codelist/Edinetcode.zip
RANKS = Path.home() / "kabulog/kabutan-ranking/kensho_yearly/data/result.json"  # 株ログの年間騰落率ランキング（kensho_yearly/analyze.py が作る）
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
    # 読みの一致・系列名から洗い出した分（4℃→ヨンドシー など）。業種の言葉（製粉）と所在地（群馬県内で）は手がかりとして残す
    "1719": "安藤", "1720": "東急", "1850": "南海 辰村 NANKAI", "1898": "東急", "1930": "北陸電力", "1945": "東京電力", "2109": "三井 大日本明治",
    "2270": "雪印 ミルク", "2531": "宝酒造 タカラ", "2573": "コカ", "2579": "コカ", "2670": "ABC", "2767": "円谷", "3030": "HUB", "3159": "丸善",
    "3289": "東急", "3417": "大木", "3431": "宮地", "3633": "GMO", "3695": "GMO", "3708": "特種 東海", "3769": "GMO", "3788": "GMO",
    "4051": "GMO", "410A": "GMO", "415A": "GMO", "416A": "富士興産", "4183": "三井", "4203": "住友", "4212": "積水", "4228": "積水",
    "4307": "野村", "4506": "住友", "4676": "フジ", "4691": "ワシントン", "4716": "オラクル", "472A": "Mirrativ", "4765": "SBI", "4772": "SM",
    "4784": "GMO", "4812": "電通", "4816": "東映", "4888": "ステラ", "4976": "ドライルーブ", "5015": "BP", "5121": "フジクラ", "5232": "住友",
    "5250": "GMO", "554A": "BATONZ", "5715": "古河", "5834": "SBI", "5838": "楽天", "5844": "京都銀行", "6047": "グノシー", "6178": "日本郵便",
    "6180": "GMO", "6305": "日立", "6617": "東光 高岳", "7003": "三井", "7126": "GINZAGlobalStyle", "2371": "価格.com", "3046": "JINS", "8153": "モス", "9063": "オカケン", "9343": "ibis", "9979": "庄や", "7177": "GMO", "7186": "横浜銀行",
    "7198": "SBI", "7222": "日産", "7326": "SBI", "7327": "第四 北越", "7374": "ワークス", "7380": "十六", "7389": "愛知銀行", "7421": "かっぱ",
    "7453": "良品", "7531": "清和 中央", "7611": "日高", "7970": "信越", "8008": "4℃", "8031": "三井", "8053": "住友", "8058": "三菱",
    "8097": "三愛", "8098": "稲畑", "8105": "ビットコイン", "8244": "近鉄", "8291": "日産", "8303": "SBI", "8331": "千葉興業銀行", "8337": "千葉銀行",
    "8364": "清水", "8418": "山口", "8593": "三菱", "8802": "三菱", "8835": "太平洋", "9006": "京浜", "9023": "東京メトロ 地下鉄", "9042": "阪急 阪神",
    "9101": "郵船", "9119": "飯野", "9142": "JR九州", "9304": "澁澤", "9360": "鈴与", "9361": "伏木", "9405": "朝日", "9409": "朝日",
    "9723": "オークラ京都", "9850": "杵屋", "9950": "8番",
}


def readings():
    """証券コード → 会社名の読み（カタカナ。「カブシキガイシャ」は除く）"""
    with zipfile.ZipFile(EDINET) as z:
        rows = list(csv.reader(io.StringIO(z.read("EdinetcodeDlInfo.csv").decode("cp932"))))
    name, code = rows[1].index("提出者名（ヨミ）"), rows[1].index("証券コード")
    return {r[code][:4]: re.sub(r"カブシキ[ガカ]イシャ|\s", "", nfkc(r[name])) for r in rows[2:] if r[code].endswith("0")}


def ranks():
    """年 → 上位50社。big は時価総額500億円以上だけで順位づけ（年の途中で届いた銘柄は届いた日の終値から）、all は絞らない。
    各行は [コード, 騰落率, 順位, 起点の日（途中で500億円に届いた銘柄だけ）]"""
    d = json.loads(RANKS.read_text(encoding="utf-8"))
    out = {}
    for y in d["years"]:
        out[y["year"]] = {"d1": y["d1"], "n": [y["all"]["n"], y["nraw"]],
                          "big": [[r["c"], r["ret"], i + 1, r["sd"] if r["mode"] == "cross" else ""] for i, r in enumerate(y["rows"][:50])],
                          "all": [[r["c"], r["ret"], i + 1, ""] for i, r in enumerate(y["raw30"][:50])]}
    # 上がった背景：株探の年末特集の見出し（tools/fetch_reasons.py で local/reasons.json に集める。2014〜2025年、絞らない上位50〜100社）
    why = ROOT / "local/reasons.json"
    for k, v in (json.loads(why.read_text(encoding="utf-8")) if why.exists() else {}).items():
        y = int(k[:4])
        if y in out:
            out[y].setdefault("why", {}).update(v)
    return out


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
    yomi = readings()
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
        items.append([code, name, text, q if q != text else "", market, j[5] if j else "", index, yomi.get(code, "")])
    codes = [i[0] for i in items]
    print("読みなし", [i[1] for i in items if not i[7]])
    print("日経225", sum("N" in i[6] for i in items), "/ TOPIX", sum("T" in i[6] for i in items))
    assert len(set(codes)) == len(codes)
    unused = [c for c in EXTRA if c not in {m[0] for m in masked}]
    title = re.search(r"^title: (.+)$", NOTE.read_text(encoding="utf-8"), re.M).group(1)
    raw = json.dumps({"source": title, "asof": asof, "ranks": ranks(), "items": items}, ensure_ascii=False, separators=(",", ":")).encode()
    pw = (ROOT / "local/pw.txt").read_text().strip().encode()
    salt, iv = os.urandom(16), os.urandom(12)
    key = PBKDF2HMAC(hashes.SHA256(), 32, salt, ITER).derive(pw)
    (ROOT / "data.bin").write_bytes(salt + iv + AESGCM(key).encrypt(iv, gzip.compress(raw, 9), None))
    (ROOT / "local/masked.txt").write_text("\n".join(" ".join(m) for m in masked), encoding="utf-8")
    print(f"{len(items)}問 / 特色なしで除外 {len(skipped)} / 伏せ字 {len(masked)} / 伏せ語が見つからない {unused} / {(ROOT / 'data.bin').stat().st_size}バイト")


if __name__ == "__main__":
    main()
