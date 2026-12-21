# 每日 99 書單：Muse → bibi-bot JSON 格式

Muse 把書單貼到 `KOBO99_INBOX_CHANNEL_ID` 指定的 Discord 頻道，bot 驗證後存進資料庫，
每天 10:00 起推播當天的書（Kobo 先發，Readmoo 緊接在後）。

## 每則訊息

- 一本書一則訊息，內容放在 ```json 區塊裡（Discord 一則上限 2000 字）。
- 也接受一則裡放陣列 `[...]` 或 `{ "source": "Readmoo", "books": [...] }`；
  外層的 `source` 會套到沒寫 `source` 的每一本。

## 欄位

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `source` | 建議 | `"Kobo"` 或 `"Readmoo"`，不分大小寫。沒帶就當成 Kobo（舊格式）。其他值整本略過。 |
| `date` | ✅ | 這本書特價的日期，`YYYY-MM-DD` |
| `title` | ✅ | 書名（前後的《》會自動拿掉） |
| `author` | | 作者原文 |
| `publisher` | | 出版社 |
| `description` | | 簡介原文 |
| `cover` | | 封面圖網址（https） |
| `url` | | 書籍頁網址（https）。Kobo 舊格式的 `twUrl` 也收 |

網址只收各家自己的網域，其他的會清成空白（書還是會存，只是沒有連結或封面）：

- Kobo：連結 `https://www.kobo.com/tw/...`；封面 `kobo.com`、`kobobooks.com`、`kobo-blog.transforms.svdcdn.com`
- Readmoo：連結和封面都要在 `readmoo.com`（含 `cdn.readmoo.com` 等子網域）

## 範例

```json
{"date":"2026-12-21","title":"書名","author":"作者","publisher":"出版社","description":"簡介原文","cover":"https://cdn.readmoo.com/...","url":"https://readmoo.com/book/...","source":"Readmoo"}
```

```json
{"date":"2026-12-21","title":"書名","author":"作者","publisher":"出版社","description":"簡介原文","cover":"https://kobo-blog.transforms.svdcdn.com/...","url":"https://www.kobo.com/tw/zh/ebook/...","source":"Kobo"}
```

## bot 的回覆

收到後 bot 會按 ✅ 並回一行，例如 `Readmoo 2026-w51：收到 1 本，這期共 7 本 / 7 天`。
期別是「週四～下週三」，只是資料庫分組用，Readmoo 的特價週期不同也沒關係，推播只看 `date`。
