"""JPX「東証上場銘柄一覧」を新しい月のものに入れ替え、TOPIX・市場区分・業種を反映して data.bin を作り直す。
毎平日に定期実行する（C:/Users/yt/automation/tasks.json の shikiho-quiz-jpx）。JPX は毎月第3営業日の9時以降に前月末分を載せるので、
手元が前月末分なら何もしない。TOPIX の定期入替（次回は2028年10月の最終営業日）も、毎月の追加・除外もこれで入る。"""
import datetime, shutil, sys, urllib.request
import openpyxl
import build

URL = "https://www.jpx.co.jp/markets/statistics-equities/misc/tvdivq0000001vg2-att/data_j.xlsx"


def read(path):
    """(日付 YYYYMMDD, 上場銘柄のコード, TOPIXのコード)。形が変わっていたら例外にして、今のデータを残す"""
    wb = openpyxl.load_workbook(path, read_only=True)
    rows = list(wb.active.iter_rows(values_only=True))
    wb.close()
    h = rows[0]
    if (h[0], h[1], h[3], h[5], h[9]) != ("日付", "コード", "市場・商品区分", "33業種区分", "規模区分"):
        raise RuntimeError(f"JPXの一覧の列が変わっている: {h}")
    topix = {str(r[1]): r[2] for r in rows[1:] if str(r[9]).startswith("TOPIX")}
    if len(rows) < 3500 or not 700 <= len(topix) <= 2300:
        raise RuntimeError(f"JPXの一覧の件数がおかしい: 全体{len(rows)} TOPIX{len(topix)}")
    return str(rows[1][0]), {str(r[1]): r[2] for r in rows[1:]}, topix


def main():
    today = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).date()
    want = (today.replace(day=1) - datetime.timedelta(days=1)).strftime("%Y%m")
    old_date, _, old = read(build.JPX)
    if old_date[:6] >= want:
        return print(f"最新（{old_date}時点）。何もしない")
    new = build.JPX.with_name("data_j_new.xlsx")
    req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        new.write_bytes(r.read())
    date, listed, topix = read(new)
    if date <= old_date:
        new.unlink()
        return print(f"{want}分はまだ載っていない（JPXは{date}時点）")
    backup = build.JPX.with_name("data_j_prev.xlsx")
    shutil.copy2(build.JPX, backup)
    new.replace(build.JPX)
    try:
        build.main()
    except BaseException:
        shutil.copy2(backup, build.JPX)  # 作り直しに失敗したら戻し、次の日にやり直す
        raise
    print(f"{old_date} → {date}")
    print("TOPIX 追加:", "、".join(f"{c} {topix[c]}" for c in topix if c not in old) or "なし")
    print("TOPIX 除外:", "、".join(f"{c} {old[c]}{'' if c in listed else '（上場廃止）'}" for c in old if c not in topix) or "なし")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
