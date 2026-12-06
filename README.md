# THE FERRYMAN

飛輪課程線上訂位系統。使用 Node.js 24 以上及內建 SQLite，無須安裝 npm 套件。

本機在專案根目錄建立受 Git 忽略的 `.env`，設定 `ADMIN_PASSWORD` 後執行 `npm start`。首頁為 http://127.0.0.1:4173，管理後台為 http://127.0.0.1:4173/admin，管理帳號為 `admin`。請先從後台新增並開放課程。

SQLite 資料放在受 Git 忽略的 `data/`。公開 API 只回傳課程及已占用車位。訂位和取消以伺服器的 SQLite 為準。取消紀錄保留於管理後台。

目前只監聽本機。公開部署需另行取得後端部署同意，並在開放前更換本機測試密碼。
