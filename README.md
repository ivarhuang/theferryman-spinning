# THE FERRYMAN

飛輪課程線上訂位系統。網頁放在 GitHub Pages（`docs/`），資料與登入全部放在 Supabase，所有操作都在網路上完成，不需要在本機執行任何程式。

## 設定

1. 在 Supabase 專案的 SQL Editor 執行 `supabase/schema.sql`。
2. Authentication → Users 新增管理員帳號（勾選 Auto Confirm User），再執行 schema.sql 最後一段註解中的 `insert into public.admins ...`，把 email 換成該帳號。
3. 網址與公開金鑰（publishable key）設定在 `docs/index.html` 的 `supabase-url`、`supabase-key`。公開金鑰本來就可公開；請勿放入 secret / service_role 金鑰。

## 使用

- 首頁為訂位頁，右上角「管理者」進入後台，以管理員 email 與密碼登入。
- 資料表全部鎖定，網頁只能透過資料庫函式操作；公開函式不會回傳姓名或電話。
- 取消紀錄保留於管理後台。
