# Cricket Live

Live cricket score + video website. Zero dependency (sirf Node.js 18+).

## Chalane ke liye
    cp .env.example .env     # ADMIN_PASSWORD badlo
    node server.js
Website: http://localhost:3000  |  Admin: http://localhost:3000/admin (user: `admin`)

## Roles
- scorer: sirf ball entry / undo / status (control room)
- editor: + matches, videos, SMS
- superadmin: + admin users

## SMS
.env me TWILIO_SID / TWILIO_TOKEN / TWILIO_FROM daalo. Khali ho to dry-run (dashboard log me dikhega).
Auto SMS: wicket, innings break, result. Indian provider (MSG91/Fast2SMS) ke liye server.js ka `sms()` function badlo.

## Deploy
Render / Railway / VPS par `node server.js` chalao, HTTPS reverse proxy (Nginx/Caddy) ke peeche. `data/db.json` ka backup rakho.

## GitHub PR
    git init && git checkout -b feature/cricket-live
    git add . && git commit -m "Add cricket live score website"
    git remote add origin <repo-url> && git push -u origin feature/cricket-live
    # phir GitHub par "Compare & pull request" dabao (ya: gh pr create --fill)
