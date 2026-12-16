# Приватный деплой КГТУ BattleBots (Render / Railway / Fly.io)

Проект собран в **единый сервер** (`server/index.mjs`): он одновременно раздаёт собранный сайт из `dist/` и держит WebSocket-комнаты PvP на `/ws` на одном порту.

## Что уже включено для приватности
- **Закрытый доступ по паролю команды (`TEAM_USER` + `TEAM_PASSWORD`)**: без логина и пароля сервер возвращает `401` как на страницы/3D-модели, так и на WebSocket-подключения PvP.
- **Запрет индексации поисковиками**: отдаётся `robots.txt` (`Disallow: /`) и заголовок `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`, чтобы ссылка не попала в Google/Яндекс.
- **Проверка здоровья `/healthz`**: работает без пароля для хостинга.

---

## Вариант А: Render (бесплатно, проще всего, через Blueprint)
1. Создайте **Private** (приватный) репозиторий на GitHub и загрузите туда папку `kstu-battlebots`:
   ```powershell
   cd c:\Users\LEGION\Desktop\ASAN\asanv2\kstu-battlebots
   git init
   git add .
   git commit -m "KSTU BattleBots private deploy"
   git remote add origin https://github.com/<ВАШ_ЛОГИН>/<ПРИВАТНЫЙ_РЕПО>.git
   git push -u origin main
   ```
2. Зайдите на [render.com](https://render.com) → **New +** → **Blueprint**, подключите этот **приватный** репозиторий — Render сам прочитает `render.yaml`, соберёт проект и **автоматически сгенерирует случайный `TEAM_PASSWORD`**.
3. После деплоя зайдите в **Environment** вашего сервиса в Render, посмотрите сгенерированный `TEAM_PASSWORD` (или задайте свой) и передайте ссылку `https://<имя-сервиса>.onrender.com`, логин `kstu` и пароль только участникам команды.

> Примечание про бесплатный тариф Render: если на сайт никто не заходил 15 минут, сервер «засыпает» и при следующем заходе просыпается за ~30–50 секунд. Если нужен постоянный отклик без засыпания, можно поставить бесплатный пинг `/healthz` раз в 10 минут (например, UptimeRobot) или задеплоить через `Dockerfile` на Railway / Fly.io.

---

## Вариант Б: Railway или Fly.io (через `Dockerfile`)
- **Railway**: создайте проект из приватного GitHub-репозитория (Railway подхватит `Dockerfile`), добавьте в Variables `TEAM_USER=kstu` и `TEAM_PASSWORD=<ваш_пароль>`, включите публичный домен.
- **Fly.io**: `fly launch` в папке `kstu-battlebots` + `fly secrets set TEAM_USER=kstu TEAM_PASSWORD=<ваш_пароль>` + `fly deploy`.
