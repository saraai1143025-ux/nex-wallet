# Futre

Futre is a standalone wallet-style web app built with Node.js, static HTML/CSS/JS, and SQLite. It uses the NEX wallet backend files for chain helpers, linked wallet balances, live withdrawals, fees, sweep/split configuration, and encrypted wallet secret handling.

## What It Includes

- Signup, login, logout, and session cookies
- Mobile wallet-style UI in `public/index.html`
- User wallet generation for BTC, EVM, and TRON addresses
- SQLite state database in `state/futre.sqlite`
- Deposit address screens with QR codes
- Live linked NEX balances when a Futre user is mapped to a NEX Telegram user
- Withdrawal request flow with live NEX withdrawal execution when enabled
- Activity history and popup notifications for deposits/withdrawals
- Operator command queue for sweep, energy, and split actions
- Local health check endpoint

## Project Layout

```text
futre/
├── package.json
├── package-lock.json
├── README.md
├── public/
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── reference/
│   └── nex-wallet-original.html
└── src/
    └── server.js
```

Runtime files are created under `state/` and are ignored by Git.

```text
state/
├── futre.sqlite
├── futre.sqlite-wal
├── futre.sqlite-shm
├── master.key
├── futre-server.log
└── cloudflared-futre.log
```

Do not publish `state/`, `.env`, private keys, database files, or logs.

## Requirements

- Ubuntu/Linux server
- Node.js `20` or newer
- npm
- NEX wallet project available beside this folder at:

```text
/home/ubuntu/.openclaw/workspace/nex-wallet
```

The server imports files from `../nex-wallet/src/`, so Futre will not fully start unless the NEX wallet project exists.

## Install

From the Futre project folder:

```bash
cd /home/ubuntu/.openclaw/workspace/futre
npm install
```

## Run Locally

```bash
cd /home/ubuntu/.openclaw/workspace/futre
npm start
```

Default local URL:

```text
http://127.0.0.1:19120
```

Health check:

```bash
curl -i http://127.0.0.1:19120/api/health
```

Expected JSON:

```json
{"ok":true}
```

## Check Syntax

```bash
cd /home/ubuntu/.openclaw/workspace/futre
npm run check
```

This runs:

```bash
node --check src/server.js
node --check public/app.js
```

## Environment Variables

Futre reads some values directly from the process environment and many wallet/runtime values from the NEX wallet env file.

Default NEX env path:

```text
/home/ubuntu/.openclaw/workspace/nex-wallet/config/nex-wallet.env
```

Useful Futre variables:

```bash
FUTRE_HOST=127.0.0.1
FUTRE_PORT=19120
NEX_WALLET_DB=/home/ubuntu/.openclaw/workspace/nex-wallet/state/nex-wallet.sqlite
NEX_WALLET_ENV=/home/ubuntu/.openclaw/workspace/nex-wallet/config/nex-wallet.env
FUTRE_LIVE_WITHDRAWALS=true
FUTRE_WITHDRAW_CONFIRM_TIMEOUT_MS=90000
FUTRE_DEPOSIT_POPUP_LOOKBACK_MINUTES=180
COINMARKETCAP_API_KEY=optional_api_key_here
CMC_API_KEY=optional_api_key_here
SIMPLESWAP_API_KEY=server_side_api_key_here
SIMPLESWAP_API_BASE_URL=https://api.simpleswap.io
```

Main wallet address variables used for display/deposit metadata:

```bash
FUTRE_MAIN_BTC_ADDRESS=
FUTRE_MAIN_EVM_ADDRESS=
FUTRE_MAIN_TRON_ADDRESS=
```

Important NEX env variables Futre can use:

```bash
NEX_MASTER_KEY_BASE64=
TRON_ENABLED=true
TRON_NETWORK=mainnet
TRON_API_URL=https://api.trongrid.io
TRON_FULL_HOST=https://api.trongrid.io
TRON_API_KEY=
TRON_USDT_CONTRACT=TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
TRON_MAIN_ADDRESS=
TRON_MAIN_PRIVATE_KEY=
TRON_ENERGY_SPONSOR_ADDRESS=
TRON_ENERGY_SPONSOR_PRIVATE_KEY=

BNB_ENABLED=true
BNB_RPC_URL=https://bsc-dataseed.binance.org
BNB_USDT_CONTRACT=0x55d398326f99059fF775485246999027B3197955
BNB_MAIN_ADDRESS=
BNB_MAIN_PRIVATE_KEY=

ETH_ENABLED=true
ETH_RPC_URL=
ETH_USDT_CONTRACT=0xdAC17F958D2ee523a2206206994597C13D831ec7
ETH_USDC_CONTRACT=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
ETH_MAIN_ADDRESS=
ETH_MAIN_PRIVATE_KEY=

BTC_ENABLED=true
BTC_NETWORK=mainnet
BTC_API_URL=https://blockstream.info/api
BTC_FEE_RATE_SAT_VBYTE=10
BTC_DUST_SATS=546
```

Fee and TRON energy/split configuration:

```bash
WITHDRAWAL_SERVICE_FEE_USD=3
WITHDRAWAL_SERVICE_FEE_USDT_TRC20_USD=3
WITHDRAWAL_SERVICE_FEE_USDT_BEP20_USD=0.01
WITHDRAWAL_SERVICE_FEE_USDT_ERC20_USD=1
WITHDRAWAL_SERVICE_FEE_USDC_ERC20_USD=1
WITHDRAWAL_USER_FEE_OVERRIDES_JSON={}

TRON_ENERGY_PROVIDER=manual
TRON_SWEEP_ENERGY_PAYMENT_ADDRESS=
TRON_SWEEP_ENERGY_PAYMENT_TRX=0.1
TRON_SWEEP_MIN_AVAILABLE_ENERGY=60000
TRON_SWEEP_ENERGY_WAIT_MS=20000
TRON_SWEEP_ENERGY_ATTEMPTS=1
TRON_SWEEP_ENERGY_PAYMENT_OPTIONS_JSON=[]

TRON_USDT_DEPOSIT_SPLIT_ENABLED=false
TRON_USDT_DEPOSIT_SPLIT_SOURCE_ADDRESS=
TRON_USDT_DEPOSIT_SPLIT_DESTINATION_ADDRESS=
TRON_USDT_DEPOSIT_SPLIT_PERCENT=0
```

Keep real values only in private env files. Never commit them.

## API Endpoints

Public/basic endpoints:

```text
GET  /api/health
GET  /api/qr.svg?data=<text>
POST /api/signup
POST /api/login
POST /api/logout
GET  /api/me
GET  /api/crypto-prices
```

Login-required wallet endpoints:

```text
GET  /api/wallet
GET  /api/fees
GET  /api/operator-status
POST /api/operator-command
POST /api/deposit-address
GET  /api/balances
GET  /api/live-trx-balance
GET  /api/popup-notifications
POST /api/withdrawal-request
POST /api/swap-estimate
POST /api/swap-exchange
GET  /api/swap-exchange?id=<local_id>
POST /api/action
```

Swap integration uses SimpleSwap through server-side endpoints only. The browser never receives the SimpleSwap API key. Current swap behavior creates a SimpleSwap exchange and shows the provider deposit address; it does not automatically move internal wallet funds.

Enabled SimpleSwap assets/networks are intentionally limited to BTC/Bitcoin, ETH/ERC20, BNB/BEP20, USDT/TRC20, USDT/BEP20, USDT/ERC20, and USDC/ERC20.

## Supported Assets And Networks

```text
BTC  - Bitcoin
ETH  - ERC20
BNB  - BEP20
TRX  - TRC20
USDC - ERC20
USDT - TRC20, BEP20, ERC20
```

Current behavior:

- TRX balance can display from linked NEX wallet data.
- TRX deposit is disabled in Futre.
- TRX withdrawal is disabled in Futre.
- USDT TRC20 withdrawal uses TRON/NEX runtime configuration.
- USDT BEP20 and ERC20 withdrawals use EVM/NEX runtime configuration.

## Systemd Service

Live service file:

```text
/home/ubuntu/.config/systemd/user/openclaw-futre.service
```

Current service settings:

```text
WorkingDirectory=/home/ubuntu/.openclaw/workspace/futre
Environment=FUTRE_HOST=127.0.0.1
Environment=FUTRE_PORT=19120
ExecStart=/usr/bin/env node /home/ubuntu/.openclaw/workspace/futre/src/server.js
Restart=always
UMask=0077
```

Service commands:

```bash
systemctl --user daemon-reload
systemctl --user enable openclaw-futre.service
systemctl --user start openclaw-futre.service
systemctl --user status openclaw-futre.service --no-pager
systemctl --user restart openclaw-futre.service
systemctl --user stop openclaw-futre.service
```

View logs:

```bash
tail -n 100 /home/ubuntu/.openclaw/workspace/futre/state/futre-server.log
journalctl --user -u openclaw-futre.service -n 100 --no-pager
```

## Cloudflare Quick Tunnel

Tunnel service file:

```text
/home/ubuntu/.config/systemd/user/openclaw-futre-cloudflared.service
```

Tunnel target:

```text
http://127.0.0.1:19120
```

Tunnel commands:

```bash
systemctl --user enable openclaw-futre-cloudflared.service
systemctl --user start openclaw-futre-cloudflared.service
systemctl --user status openclaw-futre-cloudflared.service --no-pager
systemctl --user restart openclaw-futre-cloudflared.service
```

Find the current public quick tunnel URL:

```bash
grep -Eo 'https://[-a-zA-Z0-9.]+\\.trycloudflare\\.com' /home/ubuntu/.openclaw/workspace/futre/state/cloudflared-futre.log | tail -n 1
```

View tunnel logs:

```bash
tail -n 100 /home/ubuntu/.openclaw/workspace/futre/state/cloudflared-futre.log
journalctl --user -u openclaw-futre-cloudflared.service -n 100 --no-pager
```

## Deployment Workflow

Use this when changing Futre code on the live server:

```bash
cd /home/ubuntu/.openclaw/workspace/futre
npm install
npm run check
systemctl --user restart openclaw-futre.service
curl -i http://127.0.0.1:19120/api/health
```

If the public tunnel is needed:

```bash
systemctl --user restart openclaw-futre-cloudflared.service
grep -Eo 'https://[-a-zA-Z0-9.]+\\.trycloudflare\\.com' state/cloudflared-futre.log | tail -n 1
```

## GitHub Backup/Sync

Private GitHub mirror path on this server:

```text
/home/ubuntu/.openclaw/workspace/_github_upload_Saraprivate/futre
```

Sync changed Futre source files into the private repo:

```bash
rsync -a \
  --exclude node_modules \
  --exclude state \
  --exclude .env \
  --exclude '.env.*' \
  /home/ubuntu/.openclaw/workspace/futre/ \
  /home/ubuntu/.openclaw/workspace/_github_upload_Saraprivate/futre/
```

Commit and push from the private repo:

```bash
cd /home/ubuntu/.openclaw/workspace/_github_upload_Saraprivate
git status --short
git add futre
git commit -m "Update futre"
git push
```

Before pushing, always confirm that no secrets or runtime files are tracked:

```bash
git ls-files futre | grep -E '(^|/)(state|node_modules|\\.env|.*\\.sqlite|.*\\.key|.*\\.log)'
```

This command should print nothing.

## Database And State

Futre creates these important runtime files:

```text
state/futre.sqlite
state/master.key
```

`master.key` encrypts Futre-generated private keys in the local SQLite DB. If it is lost, encrypted Futre wallet secrets cannot be recovered from this app database.

Backup example:

```bash
cd /home/ubuntu/.openclaw/workspace/futre
mkdir -p state/backups
sqlite3 state/futre.sqlite ".backup 'state/backups/futre-$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
cp state/master.key "state/backups/master-$(date -u +%Y%m%dT%H%M%SZ).key"
chmod 600 state/backups/*
```

Inspect tables:

```bash
sqlite3 /home/ubuntu/.openclaw/workspace/futre/state/futre.sqlite ".tables"
```

Common useful read-only checks:

```bash
sqlite3 /home/ubuntu/.openclaw/workspace/futre/state/futre.sqlite \
  "SELECT id,email,name,created_at FROM users ORDER BY id DESC LIMIT 10;"

sqlite3 /home/ubuntu/.openclaw/workspace/futre/state/futre.sqlite \
  "SELECT id,user_id,asset,network,amount,status,txid,created_at FROM withdrawal_requests ORDER BY id DESC LIMIT 10;"

sqlite3 /home/ubuntu/.openclaw/workspace/futre/state/futre.sqlite \
  "SELECT id,user_id,title,asset,network,amount,kind,created_at,delivered_at FROM popup_notifications ORDER BY id DESC LIMIT 10;"
```

## Troubleshooting

Check that the service is running:

```bash
systemctl --user status openclaw-futre.service --no-pager
```

Check local health:

```bash
curl -s http://127.0.0.1:19120/api/health
```

Check whether port `19120` is listening:

```bash
ss -ltnp | grep 19120
```

Watch app logs:

```bash
tail -f /home/ubuntu/.openclaw/workspace/futre/state/futre-server.log
```

If the server fails on startup, verify:

- Node.js is version 20 or newer.
- `npm install` has been run.
- `../nex-wallet` exists.
- `../nex-wallet/src/store.js` and chain helper files exist.
- NEX wallet env and DB paths are correct.
- Private state files are readable by the service user.

If withdrawals fail, verify:

- The Futre user is linked to a NEX wallet user.
- `FUTRE_LIVE_WITHDRAWALS` is not set to `false`.
- NEX wallet private keys/master key are configured correctly.
- TRON/EVM/BTC RPC URLs and API keys are working.
- The user has enough linked balance after fees.
- There is no existing pending withdrawal for the same user.

If the public link is broken, verify:

```bash
systemctl --user status openclaw-futre-cloudflared.service --no-pager
tail -n 100 /home/ubuntu/.openclaw/workspace/futre/state/cloudflared-futre.log
```

## Security Notes

- Keep the GitHub repo private.
- Never commit `.env`, `state/`, `*.sqlite`, `*.key`, logs, or private keys.
- Keep runtime files owner-only where possible:

```bash
chmod 700 /home/ubuntu/.openclaw/workspace/futre/state
chmod 600 /home/ubuntu/.openclaw/workspace/futre/state/master.key
chmod 600 /home/ubuntu/.openclaw/workspace/futre/state/*.sqlite 2>/dev/null || true
```

- Do not manually change withdrawal statuses unless you have external proof of the on-chain result.
- Back up `state/futre.sqlite` and `state/master.key` before manual database edits.
- Use `npm run check` and the health endpoint after every code change.

## Original Design Reference

The original forwarded HTML reference is stored at:

```text
reference/nex-wallet-original.html
```

The running app uses the live implementation in `public/` and backend APIs in `src/server.js`.
