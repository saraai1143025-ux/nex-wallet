'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const Database = require('better-sqlite3');
const secp = require('@noble/secp256k1');
const { keccak_256 } = require('@noble/hashes/sha3.js');
const { sha256 } = require('@noble/hashes/sha2.js');
const { bytesToHex } = require('@noble/hashes/utils.js');
const { base58check } = require('@scure/base');
const btc = require('@scure/btc-signer');
const QRCode = require('qrcode');

const root = path.join(__dirname, '..');
const publicDir = path.join(root, 'public');
const stateDir = path.join(root, 'state');
const dbPath = path.join(stateDir, 'futre.sqlite');
const masterKeyPath = path.join(stateDir, 'master.key');
const nexDbPath = process.env.NEX_WALLET_DB || path.join(root, '..', 'nex-wallet', 'state', 'nex-wallet.sqlite');
const nexEnvPath = process.env.NEX_WALLET_ENV || path.join(root, '..', 'nex-wallet', 'config', 'nex-wallet.env');
const nexRoot = path.join(root, '..', 'nex-wallet');
const nexStore = require(path.join(nexRoot, 'src', 'store.js'));
const tronChain = require(path.join(nexRoot, 'src', 'chains', 'tron.js'));
const evmChain = require(path.join(nexRoot, 'src', 'chains', 'evm.js'));
const bitcoinChain = require(path.join(nexRoot, 'src', 'chains', 'bitcoin.js'));
const { decryptSecret } = require(path.join(nexRoot, 'src', 'crypto-vault.js'));
const host = process.env.FUTRE_HOST || '127.0.0.1';
const port = Number(process.env.FUTRE_PORT || 19120);
const sessionMaxAge = 7 * 86400;
const coinMarketCapApiKey = process.env.COINMARKETCAP_API_KEY || process.env.CMC_API_KEY || '';
const coinMarketCapSymbols = ['BTC', 'ETH', 'SOL', 'BNB', 'QNT', 'RENDER', 'ETC', 'USDT', 'USDC', 'TRX'];
let coinMarketCapCache = { at: 0, payload: null };
const simpleSwapApiKey = process.env.SIMPLESWAP_API_KEY || '';
const simpleSwapBaseUrl = (process.env.SIMPLESWAP_API_BASE_URL || 'https://api.simpleswap.io').replace(/\/+$/, '');

const supportedPairs = [
  { asset: 'BTC', network: 'Bitcoin', addressType: 'btc', mainEnv: 'FUTRE_MAIN_BTC_ADDRESS' },
  { asset: 'ETH', network: 'ERC20', addressType: 'evm', mainEnv: 'FUTRE_MAIN_EVM_ADDRESS' },
  { asset: 'BNB', network: 'BEP20', addressType: 'evm', mainEnv: 'FUTRE_MAIN_EVM_ADDRESS' },
  { asset: 'TRX', network: 'TRC20', addressType: 'tron', mainEnv: 'FUTRE_MAIN_TRON_ADDRESS' },
  { asset: 'USDC', network: 'ERC20', addressType: 'evm', mainEnv: 'FUTRE_MAIN_EVM_ADDRESS' },
  { asset: 'USDT', network: 'TRC20', addressType: 'tron', mainEnv: 'FUTRE_MAIN_TRON_ADDRESS' },
  { asset: 'USDT', network: 'BEP20', addressType: 'evm', mainEnv: 'FUTRE_MAIN_EVM_ADDRESS' },
  { asset: 'USDT', network: 'ERC20', addressType: 'evm', mainEnv: 'FUTRE_MAIN_EVM_ADDRESS' }
];

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const env = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[key] = value;
  }
  return env;
}

function nexEnvValue(env, key, fallback = '') {
  return process.env[key] ?? env[key] ?? fallback;
}

function parseJsonValue(raw, fallback = {}) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function loadNexFeatureConfig() {
  const env = parseEnvFile(nexEnvPath);
  return {
    source: fs.existsSync(nexEnvPath) ? nexEnvPath : 'futre-env',
    fees: {
      withdrawalUsd: Number(nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USD', 3)),
      withdrawalUsdtTrc20Usd: Number(nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USDT_TRC20_USD', nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USD', 3))),
      withdrawalUsdtBep20Usd: Number(nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USDT_BEP20_USD', 0.01)),
      withdrawalUsdtErc20Usd: Number(nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USDT_ERC20_USD', 1)),
      withdrawalUsdcErc20Usd: Number(nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USDC_ERC20_USD', nexEnvValue(env, 'WITHDRAWAL_SERVICE_FEE_USDT_ERC20_USD', 1))),
      userOverrides: parseJsonValue(nexEnvValue(env, 'WITHDRAWAL_USER_FEE_OVERRIDES_JSON', ''))
    },
    tronEnergy: {
      provider: nexEnvValue(env, 'TRON_ENERGY_PROVIDER', 'manual'),
      sweepPaymentAddress: nexEnvValue(env, 'TRON_SWEEP_ENERGY_PAYMENT_ADDRESS', ''),
      sweepPaymentTrx: Number(nexEnvValue(env, 'TRON_SWEEP_ENERGY_PAYMENT_TRX', 0.1)),
      sweepMinAvailableEnergy: Number(nexEnvValue(env, 'TRON_SWEEP_MIN_AVAILABLE_ENERGY', 60000)),
      sweepPaymentWaitMs: Number(nexEnvValue(env, 'TRON_SWEEP_ENERGY_WAIT_MS', 20000)),
      sweepPaymentAttempts: Number(nexEnvValue(env, 'TRON_SWEEP_ENERGY_ATTEMPTS', 1)),
      sweepPaymentOptions: parseJsonValue(nexEnvValue(env, 'TRON_SWEEP_ENERGY_PAYMENT_OPTIONS_JSON', ''), [])
    },
    depositSplit: {
      tronUsdtEnabled: String(nexEnvValue(env, 'TRON_USDT_DEPOSIT_SPLIT_ENABLED', 'false')).toLowerCase() === 'true',
      tronUsdtSourceAddress: nexEnvValue(env, 'TRON_USDT_DEPOSIT_SPLIT_SOURCE_ADDRESS', ''),
      tronUsdtDestinationAddress: nexEnvValue(env, 'TRON_USDT_DEPOSIT_SPLIT_DESTINATION_ADDRESS', ''),
      tronUsdtPercent: Number(nexEnvValue(env, 'TRON_USDT_DEPOSIT_SPLIT_PERCENT', 0))
    },
    treasury: {
      tronAddress: nexEnvValue(env, 'TRON_MAIN_ADDRESS', nexEnvValue(env, 'FEE_COLLECTION_USDT_TRC20_ADDRESS', '')),
      evmAddress: nexEnvValue(env, 'EVM_MAIN_ADDRESS', nexEnvValue(env, 'BNB_MAIN_ADDRESS', nexEnvValue(env, 'ETH_MAIN_ADDRESS', ''))),
      btcAddress: nexEnvValue(env, 'BTC_MAIN_ADDRESS', '')
    }
  };
}

function loadNexRuntimeConfig() {
  const env = parseEnvFile(nexEnvPath);
  return {
    liveWithdrawals: String(nexEnvValue(env, 'FUTRE_LIVE_WITHDRAWALS', 'true')).toLowerCase() !== 'false',
    confirmationTimeoutMs: Number(nexEnvValue(env, 'FUTRE_WITHDRAW_CONFIRM_TIMEOUT_MS', 90000)),
    masterKeyBase64: nexEnvValue(env, 'NEX_MASTER_KEY_BASE64', ''),
    treasury: {
      tronAddress: nexEnvValue(env, 'TRON_MAIN_ADDRESS', nexEnvValue(env, 'FEE_COLLECTION_USDT_TRC20_ADDRESS', '')),
      tronPrivateKey: nexEnvValue(env, 'TRON_MAIN_PRIVATE_KEY', nexEnvValue(env, 'TRON_ENERGY_SPONSOR_PRIVATE_KEY', ''))
    },
    tron: {
      enabled: String(nexEnvValue(env, 'TRON_ENABLED', 'true')).toLowerCase() === 'true',
      network: nexEnvValue(env, 'TRON_NETWORK', 'mainnet'),
      apiUrl: nexEnvValue(env, 'TRON_API_URL', 'https://api.trongrid.io'),
      fullHost: nexEnvValue(env, 'TRON_FULL_HOST', nexEnvValue(env, 'TRON_API_URL', 'https://api.trongrid.io')),
      apiKey: nexEnvValue(env, 'TRON_API_KEY', ''),
      usdtContract: nexEnvValue(env, 'TRON_USDT_CONTRACT', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'),
      energySponsorAddress: nexEnvValue(env, 'TRON_ENERGY_SPONSOR_ADDRESS', ''),
      energySponsorPrivateKey: nexEnvValue(env, 'TRON_ENERGY_SPONSOR_PRIVATE_KEY', '')
    },
    tronEnergy: {
      provider: nexEnvValue(env, 'TRON_ENERGY_PROVIDER', 'manual'),
      sweepPaymentAddress: nexEnvValue(env, 'TRON_SWEEP_ENERGY_PAYMENT_ADDRESS', ''),
      sweepPaymentTrx: Number(nexEnvValue(env, 'TRON_SWEEP_ENERGY_PAYMENT_TRX', 0.1)),
      sweepPaymentWaitMs: Number(nexEnvValue(env, 'TRON_SWEEP_ENERGY_WAIT_MS', 20000)),
      sweepPaymentAttempts: Number(nexEnvValue(env, 'TRON_SWEEP_ENERGY_ATTEMPTS', 1)),
      sweepMinAvailableEnergy: Number(nexEnvValue(env, 'TRON_SWEEP_MIN_AVAILABLE_ENERGY', 60000)),
      sweepPaymentOptions: parseJsonValue(nexEnvValue(env, 'TRON_SWEEP_ENERGY_PAYMENT_OPTIONS_JSON', ''), []),
      skipSmallPaymentAddresses: String(nexEnvValue(env, 'TRON_SWEEP_ENERGY_SKIP_0_1_FOR_ADDRESSES', '')).split(',').map(x => x.trim()).filter(Boolean)
    },
    bnb: {
      enabled: String(nexEnvValue(env, 'BNB_ENABLED', 'true')).toLowerCase() === 'true',
      rpcUrl: nexEnvValue(env, 'BNB_RPC_URL', 'https://bsc-dataseed.binance.org'),
      usdtContract: nexEnvValue(env, 'BNB_USDT_CONTRACT', '0x55d398326f99059fF775485246999027B3197955'),
      mainPrivateKey: nexEnvValue(env, 'BNB_MAIN_PRIVATE_KEY', nexEnvValue(env, 'EVM_MAIN_PRIVATE_KEY', '')),
      mainAddress: nexEnvValue(env, 'BNB_MAIN_ADDRESS', nexEnvValue(env, 'EVM_MAIN_ADDRESS', ''))
    },
    eth: {
      enabled: String(nexEnvValue(env, 'ETH_ENABLED', 'true')).toLowerCase() === 'true',
      rpcUrl: nexEnvValue(env, 'ETH_RPC_URL', ''),
      usdtContract: nexEnvValue(env, 'ETH_USDT_CONTRACT', '0xdAC17F958D2ee523a2206206994597C13D831ec7'),
      usdcContract: nexEnvValue(env, 'ETH_USDC_CONTRACT', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'),
      mainPrivateKey: nexEnvValue(env, 'ETH_MAIN_PRIVATE_KEY', nexEnvValue(env, 'EVM_MAIN_PRIVATE_KEY', '')),
      mainAddress: nexEnvValue(env, 'ETH_MAIN_ADDRESS', nexEnvValue(env, 'EVM_MAIN_ADDRESS', ''))
    },
    btc: {
      enabled: String(nexEnvValue(env, 'BTC_ENABLED', 'true')).toLowerCase() === 'true',
      network: nexEnvValue(env, 'BTC_NETWORK', 'mainnet'),
      apiUrl: nexEnvValue(env, 'BTC_API_URL', 'https://blockstream.info/api'),
      feeRateSatVbyte: Number(nexEnvValue(env, 'BTC_FEE_RATE_SAT_VBYTE', 10)),
      dustSats: Number(nexEnvValue(env, 'BTC_DUST_SATS', 546))
    }
  };
}

fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
function loadMasterKey() {
  if (!fs.existsSync(masterKeyPath)) {
    fs.writeFileSync(masterKeyPath, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
  }
  try { fs.chmodSync(masterKeyPath, 0o600); } catch (_) {}
  const key = Buffer.from(fs.readFileSync(masterKeyPath, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error('Invalid futre master key');
  return key;
}
const masterKey = loadMasterKey();
const db = new Database(dbPath);
try { fs.chmodSync(dbPath, 0o600); } catch (_) {}
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );
	  CREATE TABLE IF NOT EXISTS wallet_events (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL,
	    action TEXT NOT NULL,
	    detail TEXT,
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
	  CREATE TABLE IF NOT EXISTS wallets (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL UNIQUE,
	    btc_address TEXT NOT NULL,
	    btc_private_key_enc TEXT NOT NULL,
	    evm_address TEXT NOT NULL,
	    evm_private_key_enc TEXT NOT NULL,
	    tron_address TEXT NOT NULL,
	    tron_private_key_enc TEXT NOT NULL,
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
	  CREATE TABLE IF NOT EXISTS balances (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL,
	    asset TEXT NOT NULL,
	    network TEXT NOT NULL,
	    balance TEXT NOT NULL DEFAULT '0',
	    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    UNIQUE(user_id, asset, network),
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
	  CREATE TABLE IF NOT EXISTS withdrawal_requests (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL,
	    asset TEXT NOT NULL,
	    network TEXT NOT NULL,
	    amount TEXT NOT NULL,
	    fee TEXT,
	    net_amount TEXT,
	    to_address TEXT NOT NULL,
	    status TEXT NOT NULL DEFAULT 'pending_main_wallet',
	    txid TEXT,
	    error TEXT,
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
	  CREATE TABLE IF NOT EXISTS operator_commands (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL,
	    command TEXT NOT NULL,
	    target_asset TEXT,
	    target_network TEXT,
	    target_user_id TEXT,
	    status TEXT NOT NULL DEFAULT 'queued',
	    detail TEXT,
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
	  CREATE TABLE IF NOT EXISTS sweep_events (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL,
	    asset TEXT NOT NULL,
	    network TEXT NOT NULL,
	    deposit_address TEXT NOT NULL,
	    main_address TEXT,
	    status TEXT NOT NULL DEFAULT 'waiting_deposit',
	    txid TEXT,
	    amount TEXT,
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
	  CREATE TABLE IF NOT EXISTS nex_account_links (
	    user_id INTEGER PRIMARY KEY,
	    nex_telegram_id TEXT NOT NULL UNIQUE,
	    linked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
		  CREATE TABLE IF NOT EXISTS ledger_entries (
		    id INTEGER PRIMARY KEY AUTOINCREMENT,
		    user_id INTEGER NOT NULL,
		    source TEXT NOT NULL DEFAULT 'futre',
	    source_id TEXT,
	    asset TEXT NOT NULL,
	    network TEXT NOT NULL,
	    amount TEXT NOT NULL,
	    type TEXT NOT NULL,
	    reference TEXT,
	    status TEXT NOT NULL DEFAULT 'confirmed',
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
		    FOREIGN KEY(user_id) REFERENCES users(id),
		    UNIQUE(source, source_id)
		  );
		  CREATE TABLE IF NOT EXISTS popup_notifications (
		    id INTEGER PRIMARY KEY AUTOINCREMENT,
		    user_id INTEGER NOT NULL,
		    title TEXT NOT NULL,
		    body TEXT NOT NULL,
		    asset TEXT,
		    network TEXT,
		    amount TEXT,
		    kind TEXT NOT NULL DEFAULT 'info',
		    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
		    delivered_at TEXT,
		    FOREIGN KEY(user_id) REFERENCES users(id)
		  );
	  CREATE TABLE IF NOT EXISTS popup_notification_sources (
		    id INTEGER PRIMARY KEY AUTOINCREMENT,
		    user_id INTEGER NOT NULL,
		    source TEXT NOT NULL,
		    source_id TEXT NOT NULL,
		    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
		    FOREIGN KEY(user_id) REFERENCES users(id),
		    UNIQUE(user_id, source, source_id)
		  );
	  CREATE TABLE IF NOT EXISTS swap_exchanges (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    user_id INTEGER NOT NULL,
	    provider TEXT NOT NULL DEFAULT 'simpleswap',
	    public_id TEXT,
	    ticker_from TEXT NOT NULL,
	    network_from TEXT NOT NULL,
	    ticker_to TEXT NOT NULL,
	    network_to TEXT NOT NULL,
	    amount TEXT NOT NULL,
	    estimated_amount TEXT,
	    address_to TEXT NOT NULL,
	    address_from TEXT,
	    extra_id_from TEXT,
	    user_refund_address TEXT,
	    fixed INTEGER NOT NULL DEFAULT 0,
	    reverse INTEGER NOT NULL DEFAULT 0,
	    rate_id TEXT,
	    status TEXT NOT NULL DEFAULT 'created',
	    provider_payload TEXT,
	    error TEXT,
	    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	    FOREIGN KEY(user_id) REFERENCES users(id)
	  );
		`);

for (const ddl of [
  'ALTER TABLE withdrawal_requests ADD COLUMN fee TEXT',
  'ALTER TABLE withdrawal_requests ADD COLUMN net_amount TEXT',
  'ALTER TABLE withdrawal_requests ADD COLUMN txid TEXT',
  'ALTER TABLE withdrawal_requests ADD COLUMN error TEXT'
]) {
  try { db.exec(ddl); } catch (_) {}
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function normalizeEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error('Enter a valid email address');
  return value;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const value = String(password || '');
  if (value.length < 6) throw new Error('Password must be at least 6 characters');
  const hash = crypto.scryptSync(value, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const candidate = hashPassword(password, salt).split(':')[1];
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(candidate, 'hex'));
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function normalizeHexAddress(hex) {
  const lower = String(hex).toLowerCase().replace(/^0x/, '');
  const hash = bytesToHex(keccak_256(Buffer.from(lower, 'ascii')));
  let out = '0x';
  for (let i = 0; i < lower.length; i += 1) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

function evmAddressFromPrivateKey(privateKey) {
  const publicKey = secp.getPublicKey(privateKey, false);
  const address = bytesToHex(keccak_256(publicKey.slice(1)).slice(-20));
  return normalizeHexAddress(address);
}

function tronAddressFromPrivateKey(privateKey) {
  const publicKey = secp.getPublicKey(privateKey, false);
  const body = keccak_256(publicKey.slice(1)).slice(-20);
  const raw = new Uint8Array(21);
  raw[0] = 0x41;
  raw.set(body, 1);
  return base58check(sha256).encode(raw);
}

function createWalletBundle() {
  const btcPrivateKey = secp.utils.randomSecretKey();
  const evmPrivateKey = secp.utils.randomSecretKey();
  const tronPrivateKey = secp.utils.randomSecretKey();
  const btcPublicKey = secp.getPublicKey(btcPrivateKey, true);
  return {
    btcAddress: btc.p2wpkh(btcPublicKey, btc.NETWORK).address,
    btcPrivateKey: bytesToHex(btcPrivateKey),
    evmAddress: evmAddressFromPrivateKey(evmPrivateKey),
    evmPrivateKey: bytesToHex(evmPrivateKey),
    tronAddress: tronAddressFromPrivateKey(tronPrivateKey),
    tronPrivateKey: bytesToHex(tronPrivateKey)
  };
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(part => {
    const index = part.indexOf('=');
    if (index === -1) return ['', ''];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1))];
  }).filter(([key]) => key));
}

function sessionUser(req) {
  const token = parseCookies(req).futre_session;
  if (!token) return null;
  return db.prepare(`
    SELECT users.id, users.email, users.name, users.created_at
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND datetime(sessions.expires_at) > datetime('now')
  `).get(tokenHash(token)) || null;
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name || 'Wallet User',
    createdAt: user.created_at
  };
}

async function latestCryptoPrices() {
  const now = Date.now();
  if (coinMarketCapCache.payload && now - coinMarketCapCache.at < 60000) return coinMarketCapCache.payload;
  if (!coinMarketCapApiKey) throw new Error('CoinMarketCap API key missing');

  const params = new URLSearchParams({
    symbol: coinMarketCapSymbols.join(','),
    convert: 'USD',
    skip_invalid: 'true'
  });
  const response = await fetch(`https://pro-api.coinmarketcap.com/v1/cryptocurrency/quotes/latest?${params}`, {
    headers: {
      'accept': 'application/json',
      'X-CMC_PRO_API_KEY': coinMarketCapApiKey
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body?.status?.error_message || `CoinMarketCap request failed (${response.status})`;
    throw new Error(message);
  }
  const prices = {};
  Object.entries(body.data || {}).forEach(([symbol, value]) => {
    const quote = value?.quote?.USD;
    if (!quote || typeof quote.price !== 'number') return;
    prices[symbol.toUpperCase()] = {
      price: quote.price,
      change24h: typeof quote.percent_change_24h === 'number' ? quote.percent_change_24h : 0,
      lastUpdated: quote.last_updated || value.last_updated || null
    };
  });
  const payload = {
    source: 'coinmarketcap',
    updatedAt: new Date().toISOString(),
    prices
  };
  coinMarketCapCache = { at: now, payload };
  return payload;
}

function simpleSwapNetwork(network) {
  const value = String(network || '').trim();
  const map = {
    Bitcoin: 'btc',
    BTC: 'btc',
    ERC20: 'eth',
    Ethereum: 'eth',
    BEP20: 'bsc',
    BSC: 'bsc',
    TRC20: 'trx',
    Tron: 'trx',
    TRON: 'trx'
  };
  return map[value] || value.toLowerCase();
}

const simpleSwapAllowedPairs = new Set([
  'BTC:Bitcoin',
  'ETH:ERC20',
  'BNB:BEP20',
  'USDT:TRC20',
  'USDT:BEP20',
  'USDT:ERC20',
  'USDC:ERC20'
]);

function assertSimpleSwapAllowed(pair) {
  const key = `${pair.asset}:${pair.network}`;
  if (!simpleSwapAllowedPairs.has(key)) throw new Error('This swap asset/network is not enabled');
  return pair;
}

function simpleSwapCurrency(asset, network) {
  const ticker = String(asset || '').trim().toLowerCase();
  if (!ticker) throw new Error('Missing swap asset');
  const mappedNetwork = simpleSwapNetwork(network);
  if (!mappedNetwork) throw new Error('Missing swap network');
  return { ticker, network: mappedNetwork };
}

function simpleSwapClientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || '';
}

async function simpleSwapRequest(req, method, pathname, { query = {}, body = null } = {}) {
  if (!simpleSwapApiKey) throw new Error('SimpleSwap API key missing');
  const url = new URL(pathname, `${simpleSwapBaseUrl}/`);
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  });
  const headers = {
    'accept': 'application/json',
    'x-api-key': simpleSwapApiKey
  };
  const clientIp = simpleSwapClientIp(req);
  if (clientIp) headers['x-client-ip'] = clientIp;
  if (body) headers['content-type'] = 'application/json';
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.message || payload?.error || `SimpleSwap request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function simpleSwapResult(payload) {
  return payload && Object.prototype.hasOwnProperty.call(payload, 'result') ? payload.result : payload;
}

function simpleSwapAmount(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'object') {
    for (const key of ['amount', 'amountTo', 'estimatedAmount', 'estimatedAmountTo', 'value']) {
      if (value[key] !== undefined && value[key] !== null) return String(value[key]);
    }
    return fallback;
  }
  return String(value);
}

function simpleSwapExchangePayload(row) {
  let providerPayload = {};
  try { providerPayload = row.provider_payload ? JSON.parse(row.provider_payload) : {}; } catch (_) {}
  return {
    id: row.id,
    provider: row.provider,
    publicId: row.public_id,
    from: { ticker: row.ticker_from, network: row.network_from },
    to: { ticker: row.ticker_to, network: row.network_to },
    amount: row.amount,
    estimatedAmount: row.estimated_amount,
    addressTo: row.address_to,
    addressFrom: row.address_from,
    extraIdFrom: row.extra_id_from,
    refundAddress: row.user_refund_address,
    fixed: Boolean(row.fixed),
    reverse: Boolean(row.reverse),
    rateId: row.rate_id,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    providerPayload
  };
}

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 64 * 1024) {
        reject(new Error('Request too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (_) { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + sessionMaxAge * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash(token), userId, expiresAt);
  return token;
}

function eventRows(userId) {
  return db.prepare('SELECT action, detail, created_at FROM wallet_events WHERE user_id=? ORDER BY id DESC LIMIT 12').all(userId);
}

function initializeBalances(userId) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO balances (user_id, asset, network, balance)
    VALUES (?, ?, ?, '0')
  `);
  for (const pair of supportedPairs) insert.run(userId, pair.asset, pair.network);
}

function ensureWallet(userId) {
  const existing = db.prepare('SELECT * FROM wallets WHERE user_id=?').get(userId);
  if (existing) {
    initializeBalances(userId);
    return existing;
  }
  const wallet = createWalletBundle();
  db.prepare(`
    INSERT INTO wallets (
      user_id, btc_address, btc_private_key_enc,
      evm_address, evm_private_key_enc,
      tron_address, tron_private_key_enc
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    wallet.btcAddress,
    encryptSecret(wallet.btcPrivateKey),
    wallet.evmAddress,
    encryptSecret(wallet.evmPrivateKey),
    wallet.tronAddress,
    encryptSecret(wallet.tronPrivateKey)
  );
  initializeBalances(userId);
  db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(userId, 'wallet_created', 'Deposit addresses generated');
  return db.prepare('SELECT * FROM wallets WHERE user_id=?').get(userId);
}

function pairFor(asset, network) {
  const normalizedAsset = String(asset || '').trim().toUpperCase();
  const normalizedNetwork = String(network || '').trim();
  const pair = supportedPairs.find(item => item.asset === normalizedAsset && item.network.toLowerCase() === normalizedNetwork.toLowerCase());
  if (!pair) throw new Error('Unsupported asset or network');
  return pair;
}

function isTrxPair(pair) {
  return pair.asset === 'TRX' && pair.network === 'TRC20';
}

function nexAssetKey(asset, network) {
  const pair = pairFor(asset, network);
  if (pair.asset === 'BTC') return 'BTC';
  if (pair.asset === 'ETH') return 'ETH';
  if (pair.asset === 'BNB') return 'BNB';
  if (pair.asset === 'TRX') return 'TRX';
  if (pair.asset === 'USDT' && pair.network === 'TRC20') return 'USDT_TRON';
  if (pair.asset === 'USDT' && pair.network === 'BEP20') return 'USDT_BNB';
  if (pair.asset === 'USDT' && pair.network === 'ERC20') return 'USDT_ERC';
  if (pair.asset === 'USDC' && pair.network === 'ERC20') return 'USDC_ERC';
  throw new Error('Unsupported asset or network');
}

function assetSymbolFromKey(assetKey) {
  if (String(assetKey).startsWith('USDT')) return 'USDT';
  if (String(assetKey).startsWith('USDC')) return 'USDC';
  return String(assetKey || '').split('_')[0] || 'USDT';
}

function withdrawalLabel(assetKey) {
  return {
    BTC: 'BTC Bitcoin',
    ETH: 'ETH ERC20',
    BNB: 'BNB BEP20',
    USDT_TRON: 'USDT TRC20',
    USDT_BNB: 'USDT BEP20',
    USDT_ERC: 'USDT ERC20',
    USDC_ERC: 'USDC ERC20',
    TRX: 'TRX TRC20'
  }[assetKey] || assetKey;
}

function networkFeeDeductedAsset(assetKey) {
  return ['BTC', 'ETH', 'BNB'].includes(assetKey);
}

function baseWithdrawalFee(assetKey, config = loadNexFeatureConfig()) {
  if (assetKey === 'USDT_TRON') return Number(config.fees.withdrawalUsdtTrc20Usd ?? config.fees.withdrawalUsd ?? 3);
  if (assetKey === 'USDT_BNB') return Number(config.fees.withdrawalUsdtBep20Usd ?? 0.01);
  if (assetKey === 'USDT_ERC') return Number(config.fees.withdrawalUsdtErc20Usd ?? 1);
  if (assetKey === 'USDC_ERC') return Number(config.fees.withdrawalUsdcErc20Usd ?? config.fees.withdrawalUsdtErc20Usd ?? 1);
  return Number(config.fees.withdrawalUsd || 3);
}

function userWithdrawalFeeOverride(userId, assetKey, config = loadNexFeatureConfig()) {
  const byUser = config.fees.userOverrides?.[String(userId)];
  if (!byUser || typeof byUser !== 'object') return null;
  const override = byUser[assetKey];
  if (!override || typeof override !== 'object') return null;
  const value = Number(override.value);
  if (!Number.isFinite(value) || value < 0) return null;
  if (override.type === 'percent') return { type: 'percent', value };
  if (override.type === 'fixed') return { type: 'fixed', value };
  return null;
}

function withdrawalFeeInfo(assetKey, userId, amount, config = loadNexFeatureConfig()) {
  if (networkFeeDeductedAsset(assetKey)) return { type: 'network', fee: 0, label: 'network fee deducted on-chain' };
  const override = userWithdrawalFeeOverride(userId, assetKey, config);
  if (override?.type === 'percent') {
    const value = Number(amount);
    return {
      type: 'percent',
      percent: override.value,
      fee: Number.isFinite(value) ? value * (override.value / 100) : null,
      label: `${override.value}% of withdrawal`
    };
  }
  const fee = override?.type === 'fixed' ? override.value : baseWithdrawalFee(assetKey, config);
  return { type: 'fixed', fee, label: `${fee} ${assetSymbolFromKey(assetKey)}` };
}

function roundToken(value, decimals = 6) {
  const factor = 10 ** decimals;
  return Math.max(0, Math.round(Number(value || 0) * factor) / factor);
}

function feeStructurePayload(userId = null) {
  const config = loadNexFeatureConfig();
  const rows = ['USDT_TRON', 'USDT_BNB', 'USDT_ERC', 'USDC_ERC', 'BTC', 'ETH', 'BNB'].map(assetKey => {
    const info = withdrawalFeeInfo(assetKey, userId, 100, config);
    return {
      assetKey,
      label: withdrawalLabel(assetKey),
      symbol: assetSymbolFromKey(assetKey),
      type: info.type,
      fee: Number.isFinite(info.fee) ? roundToken(info.fee, 6) : null,
      display: info.type === 'network' ? info.label : `${roundToken(info.fee, 6)} ${assetSymbolFromKey(assetKey)}${info.type === 'percent' ? ` (${info.label})` : ''}`
    };
  });
  return {
    source: config.source,
    importedFrom: 'nex-wallet',
    rows,
    energy: config.tronEnergy,
    split: config.depositSplit,
    treasury: config.treasury
  };
}

function operatorSnapshot(userId = null) {
  const pending = db.prepare(`
    SELECT command, status, COUNT(*) AS count
    FROM operator_commands
    WHERE user_id=? AND status IN ('queued', 'processing', 'ready')
    GROUP BY command, status
  `).all(userId || 0);
  let nexPending = null;
  try {
    nexPending = withNexDb(nexDb => ({
      sweeps: nexDb.prepare("SELECT COUNT(*) AS count FROM tron_sweeps WHERE status IN ('pending','retry','confirming')").get()?.count || 0,
      splits: nexDb.prepare("SELECT COUNT(*) AS count FROM tron_deposit_split_transfers WHERE status IN ('pending','retry','confirming')").get()?.count || 0,
      withdrawals: nexDb.prepare("SELECT COUNT(*) AS count FROM withdrawal_intents WHERE status IN ('reserved','broadcast_unknown')").get()?.count || 0
    }));
  } catch (_) {
    nexPending = null;
  }
  return { pending, nexPending, fees: feeStructurePayload(userId) };
}

function addressForPair(wallet, pair) {
  if (pair.addressType === 'btc') return wallet.btc_address;
  if (pair.addressType === 'tron') return wallet.tron_address;
  return wallet.evm_address;
}

function mapNexAsset(asset) {
  return {
    BTC: ['BTC', 'Bitcoin'],
    ETH: ['ETH', 'ERC20'],
    BNB: ['BNB', 'BEP20'],
    TRX: ['TRX', 'TRC20'],
    USDT_TRON: ['USDT', 'TRC20'],
    USDT_BNB: ['USDT', 'BEP20'],
    USDT_ERC: ['USDT', 'ERC20'],
    USDC_ERC: ['USDC', 'ERC20']
  }[String(asset || '').toUpperCase()] || [String(asset || '').toUpperCase(), 'Imported'];
}

function linkedNexTelegramId(userId) {
  return db.prepare('SELECT nex_telegram_id FROM nex_account_links WHERE user_id=?').get(userId)?.nex_telegram_id || null;
}

function withNexDb(read) {
  if (!fs.existsSync(nexDbPath)) return null;
  const nexDb = new Database(nexDbPath, { readonly: true, fileMustExist: true });
  try {
    return read(nexDb);
  } finally {
    nexDb.close();
  }
}

function withNexWriteDb(write) {
  if (!fs.existsSync(nexDbPath)) throw new Error('NEX wallet database not found');
  const nexDb = nexStore.openStore(nexDbPath);
  try {
    return write(nexDb);
  } finally {
    nexDb.close();
  }
}

function linkedNexWallet(userId) {
  const telegramId = linkedNexTelegramId(userId);
  if (!telegramId) return null;
  return withNexDb(nexDb => nexDb.prepare(`
    SELECT telegram_id, btc_address, evm_address, tron_address, created_at
    FROM wallets
    WHERE telegram_id=? AND COALESCE(is_active, 1)=1
  `).get(String(telegramId)));
}

function linkedNexBalances(userId) {
  const telegramId = linkedNexTelegramId(userId);
  if (!telegramId) return null;
  return withNexDb(nexDb => nexDb.prepare('SELECT asset, balance, updated_at FROM internal_balances WHERE telegram_id=?').all(String(telegramId))
    .map(row => {
      const [asset, network] = mapNexAsset(row.asset);
      return { asset, network, balance: row.balance, updated_at: row.updated_at };
    }));
}

function linkedNexActivity(userId, limit = 100) {
  const telegramId = linkedNexTelegramId(userId);
  if (!telegramId) return null;
  return withNexDb(nexDb => nexDb.prepare(`
    SELECT id, asset, amount, type, reference, created_at
    FROM ledger_entries
    WHERE telegram_id=?
    ORDER BY datetime(created_at) DESC, id DESC
    LIMIT ?
  `).all(String(telegramId), limit).map(row => {
    const [asset, network] = mapNexAsset(row.asset);
    return {
      id: `nex-${row.id}`,
      asset,
      network,
      amount: row.amount,
      type: row.type,
      reference: row.reference,
      status: 'confirmed',
      created_at: row.created_at,
      txid: row.reference || null
    };
  }));
}

function enqueueLinkedNexDepositNotifications(userId) {
  const telegramId = linkedNexTelegramId(userId);
  if (!telegramId) return;
  const lookbackMinutes = Math.max(5, Number(process.env.FUTRE_DEPOSIT_POPUP_LOOKBACK_MINUTES || 180));
  const since = new Date(Date.now() - lookbackMinutes * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const deposits = withNexDb(nexDb => nexDb.prepare(`
    SELECT id, asset, amount, type, reference, created_at
    FROM ledger_entries
    WHERE telegram_id=?
      AND type='deposit'
      AND CAST(amount AS REAL) > 0
      AND datetime(created_at) >= datetime(?)
    ORDER BY datetime(created_at) ASC, id ASC
    LIMIT 10
  `).all(String(telegramId), since)) || [];

  for (const row of deposits) {
    const sourceId = String(row.id);
    const inserted = db.prepare(`
      INSERT OR IGNORE INTO popup_notification_sources (user_id, source, source_id)
      VALUES (?, 'nex-ledger-deposit', ?)
    `).run(userId, sourceId);
    if (!inserted.changes) continue;
    const [asset, network] = mapNexAsset(row.asset);
    const amount = roundToken(row.amount, asset === 'BTC' ? 8 : 6);
    createPopupNotification(userId, {
      title: 'Deposit received',
      body: `${amount} ${asset} on ${network} is credited to your wallet.`,
      asset,
      network,
      amount,
      kind: 'deposit'
    });
  }
}

function futreWithdrawalActivity(userId, limit = 100) {
  return db.prepare(`
    SELECT id, asset, network, amount, fee, net_amount, to_address, status, txid, error, created_at
    FROM withdrawal_requests
    WHERE user_id=?
    ORDER BY datetime(created_at) DESC, id DESC
    LIMIT ?
  `).all(userId, limit).map(row => ({
    id: `futre-withdrawal-${row.id}`,
    asset: row.asset,
    network: row.network,
    amount: String(-Math.abs(Number(row.amount || 0))),
    type: row.status === 'failed' || row.status === 'refunded' ? 'withdrawal_failed' : 'withdrawal',
    reference: row.txid || `futre-withdrawal-${row.id}`,
    status: row.status,
    created_at: row.created_at,
    fee: row.fee,
    net_amount: row.net_amount,
    to_address: row.to_address,
    txid: row.txid,
    error: row.error,
    estimateSeconds: 300
  }));
}

function combinedActivity(userId) {
  const localRows = futreWithdrawalActivity(userId);
  const linkedRows = linkedNexActivity(userId) || [];
  if (!linkedRows.length) {
    return db.prepare(`
      SELECT id, asset, network, amount, type, reference, status, created_at
      FROM ledger_entries
      WHERE user_id=?
      ORDER BY datetime(created_at) DESC, id DESC
      LIMIT 100
    `).all(userId).map(row => ({
      ...row,
      id: String(row.id),
      txid: row.reference || null
    }));
  }
  const localIds = new Set(localRows.map(row => row.txid).filter(Boolean));
  return [...localRows, ...linkedRows.filter(row => !localIds.has(row.txid))]
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
    .slice(0, 100);
}

function pendingWithdrawal(userId) {
  return db.prepare(`
    SELECT id, asset, network, amount, status, created_at
    FROM withdrawal_requests
    WHERE user_id=? AND status IN ('processing', 'pending_main_wallet', 'broadcast_unknown')
    ORDER BY datetime(created_at) DESC, id DESC
    LIMIT 1
  `).get(userId) || null;
}

function depositAddressForUser(userId, wallet, pair) {
  const nexWallet = linkedNexWallet(userId);
  if (nexWallet) {
    return { depositAddress: addressForPair(nexWallet, pair), source: 'nex-linked' };
  }
  return { depositAddress: addressForPair(wallet, pair), source: 'futre' };
}

function walletPayload(userId) {
  const wallet = ensureWallet(userId);
  const nexWallet = linkedNexWallet(userId);
  const activeWallet = nexWallet || wallet;
  const balances = linkedNexBalances(userId) || db.prepare('SELECT asset, network, balance FROM balances WHERE user_id=? ORDER BY asset, network').all(userId);
  const activity = combinedActivity(userId);
  return {
    addresses: {
      Bitcoin: activeWallet.btc_address,
      ERC20: activeWallet.evm_address,
      BEP20: activeWallet.evm_address,
      TRC20: activeWallet.tron_address
    },
    supported: supportedPairs.map(pair => ({
      asset: pair.asset,
      network: pair.network,
      depositAddress: addressForPair(activeWallet, pair),
      mainWalletAddress: process.env[pair.mainEnv] || null,
      custodyMode: nexWallet ? 'nex-linked' : 'semi-custodian'
    })),
    balances,
    activity,
    addressSource: nexWallet ? 'nex-linked' : 'futre',
    pendingWithdrawal: pendingWithdrawal(userId)
  };
}

async function liveTrxBalancePayload(userId) {
  const wallet = linkedNexWallet(userId) || ensureWallet(userId);
  const address = wallet?.tron_address;
  if (!address) throw new Error('TRON wallet address not found');
  const runtimeCfg = loadNexRuntimeConfig();
  if (!runtimeCfg.tron.enabled) throw new Error('TRON is not configured');
  const balance = await tronChain.getTrxBalance(runtimeCfg, address);
  return {
    asset: 'TRX',
    network: 'TRC20',
    address,
    balance: String(balance),
    updated_at: new Date().toISOString(),
    source: 'trongrid-live'
  };
}

function txidOf(result) {
  return String(
    result?.txid ||
    result?.hash ||
    result?.transactionHash ||
    result?.transaction?.txID ||
    result?.txID ||
    result ||
    ''
  );
}

function isEvmAddress(address) {
  return /^0x[a-fA-F0-9]{40}$/.test(String(address || '').trim());
}

function assertWithdrawalAddress(pair, toAddress) {
  if (pair.addressType === 'tron' && !tronChain.isTronAddress(toAddress)) throw new Error('Enter a valid TRON withdraw address');
  if (pair.addressType === 'evm' && !isEvmAddress(toAddress)) throw new Error('Enter a valid EVM withdraw address');
  if (pair.addressType === 'btc' && !bitcoinChain.isBitcoinAddress(loadNexRuntimeConfig(), toAddress)) throw new Error('Enter a valid BTC withdraw address');
}

function evmTokenRuntime(assetKey, cfg) {
  if (assetKey === 'USDT_BNB') {
    return { rpcUrl: cfg.bnb.rpcUrl, privateKey: cfg.bnb.mainPrivateKey, mainAddress: cfg.bnb.mainAddress, tokenAddress: cfg.bnb.usdtContract, enabled: cfg.bnb.enabled, label: 'USDT BEP20' };
  }
  if (assetKey === 'USDT_ERC') {
    return { rpcUrl: cfg.eth.rpcUrl, privateKey: cfg.eth.mainPrivateKey, mainAddress: cfg.eth.mainAddress, tokenAddress: cfg.eth.usdtContract, enabled: cfg.eth.enabled, label: 'USDT ERC20' };
  }
  if (assetKey === 'USDC_ERC') {
    return { rpcUrl: cfg.eth.rpcUrl, privateKey: cfg.eth.mainPrivateKey, mainAddress: cfg.eth.mainAddress, tokenAddress: cfg.eth.usdcContract, enabled: cfg.eth.enabled, label: 'USDC ERC20' };
  }
  return null;
}

function markFutreWithdrawalStatus(id, status, fields = {}) {
  db.prepare(`
    UPDATE withdrawal_requests
    SET status=?, txid=COALESCE(?, txid), error=?, fee=COALESCE(?, fee), net_amount=COALESCE(?, net_amount)
    WHERE id=?
  `).run(
    status,
    fields.txid || null,
    fields.error || null,
    fields.fee == null ? null : String(fields.fee),
    fields.netAmount == null ? null : String(fields.netAmount),
    id
  );
}

function markFutreLedgerStatus(id, type, status, reference = null) {
  db.prepare(`
    UPDATE ledger_entries
    SET type=?, status=?, reference=COALESCE(?, reference)
    WHERE source='futre-withdrawal' AND source_id=?
  `).run(type, status, reference || null, String(id));
}

function createPopupNotification(userId, notification) {
  db.prepare(`
    INSERT INTO popup_notifications (user_id, title, body, asset, network, amount, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    String(notification.title || 'Transaction completed').slice(0, 120),
    String(notification.body || 'Your transaction was completed successfully').slice(0, 500),
    notification.asset || null,
    notification.network || null,
    notification.amount == null ? null : String(notification.amount),
    notification.kind || 'success'
  );
}

async function availableTronEnergy(runtimeCfg, address) {
  const tw = tronChain.tronWeb(runtimeCfg);
  const resources = await tw.trx.getAccountResources(address);
  const limit = Number(resources.EnergyLimit || 0);
  const used = Number(resources.EnergyUsed || 0);
  return { limit, used, available: Math.max(0, limit - used) };
}

function tronSweepEnergyPaymentOptions(runtimeCfg, walletAddress = '') {
  const configured = Array.isArray(runtimeCfg.tronEnergy?.sweepPaymentOptions) ? runtimeCfg.tronEnergy.sweepPaymentOptions : [];
  const options = configured.length
    ? configured
    : [{ label: '0.1 TRX energy payment', address: runtimeCfg.tronEnergy?.sweepPaymentAddress, trx: runtimeCfg.tronEnergy?.sweepPaymentTrx || 0.1 }];
  const skipSmallPayment = (runtimeCfg.tronEnergy?.skipSmallPaymentAddresses || []).includes(String(walletAddress || ''));
  return options
    .map((option, index) => ({
      label: String(option.label || `TRON energy payment ${index + 1}`),
      address: String(option.address || '').trim(),
      trx: Number(option.trx || option.amount || 0)
    }))
    .filter(option => option.address && option.trx > 0)
    .filter(option => !skipSmallPayment || option.trx > 0.1);
}

async function ensureTronEnergyByPayment(runtimeCfg, walletAddress, privateKey) {
  const options = tronSweepEnergyPaymentOptions(runtimeCfg, walletAddress);
  if (!options.length) return { skipped: true, reason: 'TRON energy payment address not configured' };
  for (const option of options) {
    if (!tronChain.isTronAddress(option.address)) throw new Error(`Configured energy payment address is invalid: ${option.label}`);
  }

  const minEnergy = Number(runtimeCfg.tronEnergy?.sweepMinAvailableEnergy || 60000);
  const before = await availableTronEnergy(runtimeCfg, walletAddress).catch(() => ({ available: 0, limit: 0, used: 0 }));
  if (before.available >= minEnergy) return { reused: true, before, available: before.available };

  const waitMs = Math.max(1000, Number(runtimeCfg.tronEnergy?.sweepPaymentWaitMs || 20000));
  const attempts = Math.max(1, Math.min(10, Number(runtimeCfg.tronEnergy?.sweepPaymentAttempts || 1)));
  const txids = [];
  const payments = [];

  for (const option of options) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const balance = Number(await tronChain.getTrxBalance(runtimeCfg, walletAddress));
      if (balance < option.trx) throw new Error(`Insufficient TRX for ${option.label}. Need ${option.trx} TRX; wallet has ${roundToken(balance, 6)} TRX.`);
      const tx = await tronChain.sendTrx(runtimeCfg, privateKey, option.address, String(option.trx));
      const txid = txidOf(tx);
      txids.push(txid);
      payments.push({ label: option.label, address: option.address, trx: option.trx, txid, attempt });
      if (txid) await tronChain.waitForTransactionSuccess(runtimeCfg, txid, runtimeCfg.confirmationTimeoutMs).catch(() => null);
      await new Promise(resolve => setTimeout(resolve, waitMs));
      const after = await availableTronEnergy(runtimeCfg, walletAddress).catch(() => ({ available: 0, limit: 0, used: 0 }));
      if (after.available >= minEnergy) return { paid: true, txids, payments, method: option.label, attempt, before, after, available: after.available };
    }
  }

  throw new Error(`TRON energy was not credited after ${options.length} payment method(s). Last payment TX: ${txids[txids.length - 1] || 'unknown'}.`);
}

async function broadcastNexMainWithdrawal(assetKey, toAddress, netAmount, runtimeCfg) {
  if (assetKey === 'USDT_TRON') {
    if (!runtimeCfg.tron.enabled || !runtimeCfg.treasury.tronPrivateKey || !runtimeCfg.treasury.tronAddress) throw new Error('TRON main wallet is not configured');
    await ensureTronEnergyByPayment(runtimeCfg, runtimeCfg.treasury.tronAddress, runtimeCfg.treasury.tronPrivateKey);
    const result = await tronChain.sendTrc20(runtimeCfg, runtimeCfg.treasury.tronPrivateKey, runtimeCfg.tron.usdtContract, toAddress, String(netAmount), 6);
    const txid = txidOf(result);
    await tronChain.waitForTransactionSuccess(runtimeCfg, txid, runtimeCfg.confirmationTimeoutMs);
    return { txid, from: runtimeCfg.treasury.tronAddress, sentAmount: netAmount };
  }

  const evmMeta = evmTokenRuntime(assetKey, runtimeCfg);
  if (evmMeta) {
    if (!evmMeta.enabled || !evmMeta.rpcUrl || !evmMeta.privateKey || !evmMeta.mainAddress || !evmMeta.tokenAddress) throw new Error(`${evmMeta.label} main wallet is not configured`);
    const balance = Number(await evmChain.tokenBalance(evmMeta.rpcUrl, evmMeta.tokenAddress, evmMeta.mainAddress));
    if (balance < Number(netAmount)) throw new Error(`${evmMeta.label} main wallet has insufficient liquidity`);
    const receipt = await evmChain.sendToken(evmMeta.rpcUrl, evmMeta.privateKey, evmMeta.tokenAddress, toAddress, String(netAmount));
    return { txid: txidOf(receipt), from: evmMeta.mainAddress, sentAmount: netAmount };
  }

  throw new Error('Unsupported main-wallet withdrawal asset');
}

function evmNativeRuntime(assetKey, cfg) {
  if (assetKey === 'BNB') return { asset: 'BNB', rpcUrl: cfg.bnb.rpcUrl, enabled: cfg.bnb.enabled, label: 'BNB BEP20' };
  if (assetKey === 'ETH') return { asset: 'ETH', rpcUrl: cfg.eth.rpcUrl, enabled: cfg.eth.enabled, label: 'ETH ERC20' };
  return null;
}

function linkedNexWalletSecrets(telegramId) {
  return withNexDb(nexDb => nexStore.getWallet(nexDb, telegramId));
}

async function broadcastNexUserWalletWithdrawal(assetKey, telegramId, toAddress, amount, runtimeCfg) {
  const wallet = linkedNexWalletSecrets(telegramId);
  if (!wallet) throw new Error('Linked NEX wallet not found');
  if (!runtimeCfg.masterKeyBase64) throw new Error('NEX master key is not configured');

  if (assetKey === 'BTC') {
    if (!runtimeCfg.btc.enabled) throw new Error('BTC withdrawals are not configured');
    if (!wallet.btc_address || !wallet.encrypted_btc_private_key) throw new Error('BTC wallet not found');
    const privateKey = decryptSecret(wallet.encrypted_btc_private_key, runtimeCfg.masterKeyBase64);
    const result = await bitcoinChain.sendBtc(runtimeCfg, privateKey, wallet.btc_address, toAddress, String(amount));
    return { txid: result.txid, from: wallet.btc_address, sentAmount: result.sentAmount, fee: result.feeKept };
  }

  const nativeMeta = evmNativeRuntime(assetKey, runtimeCfg);
  if (nativeMeta) {
    if (!nativeMeta.enabled || !nativeMeta.rpcUrl) throw new Error(`${nativeMeta.label} withdrawals are not configured`);
    if (!wallet.evm_address || !wallet.encrypted_evm_private_key) throw new Error(`${nativeMeta.asset} wallet not found`);
    const privateKey = decryptSecret(wallet.encrypted_evm_private_key, runtimeCfg.masterKeyBase64);
    const result = await evmChain.sendNativeDeductFee(nativeMeta.rpcUrl, privateKey, toAddress, String(amount));
    return { txid: result.txid, from: result.from || wallet.evm_address, sentAmount: Number(result.sentAmount || 0), fee: Number(result.fee || 0) };
  }

  throw new Error('Unsupported live withdrawal asset');
}

async function executeLinkedNexWithdrawal({ requestId, userId, pair, assetKey, amount, fee, netAmount, toAddress }) {
  const telegramId = linkedNexTelegramId(userId);
  if (!telegramId) throw new Error('Live withdrawals require a linked NEX wallet account');
  const runtimeCfg = loadNexRuntimeConfig();
  if (!runtimeCfg.liveWithdrawals) throw new Error('Futre live withdrawals are disabled');

  let reservation = null;
  let txid = null;
  try {
    reservation = withNexWriteDb(nexDb => nexStore.createWithdrawalReservation(nexDb, {
      telegramId,
      asset: assetKey,
      amount: Number(amount),
      fee,
      netAmount,
      toAddress
    }));
    const broadcast = assetKey === 'BTC' || assetKey === 'ETH' || assetKey === 'BNB'
      ? await broadcastNexUserWalletWithdrawal(assetKey, telegramId, toAddress, Number(amount), runtimeCfg)
      : await broadcastNexMainWithdrawal(assetKey, toAddress, netAmount, runtimeCfg);
    txid = broadcast.txid;
    withNexWriteDb(nexDb => nexStore.completeWithdrawalReservation(nexDb, reservation.id, txid));
    markFutreWithdrawalStatus(requestId, 'completed', { txid, fee, netAmount });
    markFutreLedgerStatus(requestId, 'withdrawal', 'confirmed', txid);
    db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(userId, 'withdrawal_completed', `${pair.asset} ${pair.network} ${amount}`);
    createPopupNotification(userId, {
      title: `${pair.asset} withdrawal sent`,
      body: `${roundToken(broadcast.sentAmount || netAmount || amount, 8)} ${pair.asset} on ${pair.network} was sent successfully.`,
      asset: pair.asset,
      network: pair.network,
      amount: roundToken(broadcast.sentAmount || netAmount || amount, 8),
      kind: 'withdrawal'
    });
    return { ...broadcast, reservationId: reservation.id, status: 'completed' };
  } catch (error) {
    const knownTx = txid || error?.txid || error?.hash || error?.transactionHash;
    if (reservation && knownTx) {
      withNexWriteDb(nexDb => nexStore.markWithdrawalBroadcastUnknown(nexDb, reservation.id, knownTx, error.message || error));
      markFutreWithdrawalStatus(requestId, 'broadcast_unknown', { txid: knownTx, error: error.message || String(error), fee, netAmount });
      markFutreLedgerStatus(requestId, 'withdrawal_reserved', 'broadcast_unknown', knownTx);
      throw new Error(`Withdrawal submitted but confirmation is delayed. TX: ${knownTx}`);
    }
    if (reservation) {
      withNexWriteDb(nexDb => nexStore.refundWithdrawalReservation(nexDb, reservation.id, error.message || error));
      markFutreWithdrawalStatus(requestId, 'refunded', { error: error.message || String(error), fee, netAmount });
      markFutreLedgerStatus(requestId, 'withdrawal_failed', 'refunded');
    } else {
      markFutreWithdrawalStatus(requestId, 'failed', { error: error.message || String(error), fee, netAmount });
      markFutreLedgerStatus(requestId, 'withdrawal_failed', 'failed');
    }
    throw error;
  }
}

const createUserWithWallet = db.transaction(({ email, name, passwordHash }) => {
  const result = db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)').run(email, name, passwordHash);
  ensureWallet(result.lastInsertRowid);
  db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(result.lastInsertRowid, 'signup', 'Account created');
  return result.lastInsertRowid;
});

async function handleApi(req, res, url) {
  try {
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true });

    if (url.pathname === '/api/qr.svg' && req.method === 'GET') {
      const data = String(url.searchParams.get('data') || '').trim();
      if (!data) {
        res.writeHead(400, { 'content-type': 'image/svg+xml; charset=utf-8' });
        return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="#fff"/></svg>');
      }
      const svg = await QRCode.toString(data.slice(0, 512), {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 2,
        color: { dark: '#0a0a0a', light: '#ffffff' }
      });
      res.writeHead(200, {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'no-store'
      });
      return res.end(svg);
    }

	    if (url.pathname === '/api/signup' && req.method === 'POST') {
	      const body = await readBody(req);
	      const email = normalizeEmail(body.email);
	      const passwordHash = hashPassword(body.password);
	      const name = String(body.name || '').trim() || null;
	      const userId = createUserWithWallet({ email, name, passwordHash });
	      const token = createSession(userId);
	      const user = db.prepare('SELECT id, email, name, created_at FROM users WHERE id=?').get(userId);
	      return sendJson(res, 201, { user: publicUser(user), wallet: walletPayload(user.id), events: eventRows(user.id) }, {
	        'set-cookie': `futre_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionMaxAge}`
	      });
	    }

    if (url.pathname === '/api/login' && req.method === 'POST') {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
	      if (!user || !verifyPassword(body.password, user.password_hash)) throw new Error('Wrong email or password');
	      ensureWallet(user.id);
	      const token = createSession(user.id);
	      db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(user.id, 'login', 'Signed in');
	      return sendJson(res, 200, { user: publicUser(user), wallet: walletPayload(user.id), events: eventRows(user.id) }, {
	        'set-cookie': `futre_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionMaxAge}`
	      });
	    }

    if (url.pathname === '/api/logout' && req.method === 'POST') {
      const token = parseCookies(req).futre_session;
      if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash(token));
      return sendJson(res, 200, { ok: true }, {
        'set-cookie': 'futre_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
      });
    }

	    const user = sessionUser(req);
	    if (url.pathname === '/api/me' && req.method === 'GET') {
	      return sendJson(res, 200, { user: publicUser(user), wallet: user ? walletPayload(user.id) : null, events: user ? eventRows(user.id) : [] });
	    }

	    if (url.pathname === '/api/wallet' && req.method === 'GET') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      return sendJson(res, 200, { user: publicUser(user), wallet: walletPayload(user.id), events: eventRows(user.id) });
	    }

	    if (url.pathname === '/api/crypto-prices' && req.method === 'GET') {
	      const payload = await latestCryptoPrices();
	      return sendJson(res, 200, payload);
	    }

	    if (url.pathname === '/api/fees' && req.method === 'GET') {
	      return sendJson(res, 200, feeStructurePayload(user?.id || null));
	    }

	    if (url.pathname === '/api/swap-estimate' && req.method === 'POST') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      const body = await readBody(req);
	      const fromPair = assertSimpleSwapAllowed(pairFor(body.fromAsset, body.fromNetwork));
	      const toPair = assertSimpleSwapAllowed(pairFor(body.toAsset, body.toNetwork));
	      const from = simpleSwapCurrency(fromPair.asset, fromPair.network);
	      const to = simpleSwapCurrency(toPair.asset, toPair.network);
	      const amount = String(body.amount || '').trim();
	      if (!amount || Number(amount) <= 0) throw new Error('Enter a valid swap amount');
	      const fixed = Boolean(body.fixed);
	      const reverse = Boolean(body.reverse);
	      const query = {
	        tickerFrom: from.ticker,
	        networkFrom: from.network,
	        tickerTo: to.ticker,
	        networkTo: to.network,
	        fixed,
	        reverse,
	        amount
	      };
	      if (body.customFee !== undefined && body.customFee !== null && body.customFee !== '') query.customFee = body.customFee;
	      const [rangeResult, estimateResult] = await Promise.allSettled([
	        simpleSwapRequest(req, 'GET', '/v3/ranges', { query }),
	        simpleSwapRequest(req, 'GET', '/v3/estimates', { query })
	      ]);
	      if (estimateResult.status === 'rejected') throw estimateResult.reason;
	      return sendJson(res, 200, {
	        provider: 'simpleswap',
	        from,
	        to,
	        amount,
	        fixed,
	        reverse,
	        estimate: simpleSwapResult(estimateResult.value),
	        range: rangeResult.status === 'fulfilled' ? simpleSwapResult(rangeResult.value) : null,
	        rangeError: rangeResult.status === 'rejected' ? rangeResult.reason.message : null
	      });
	    }

	    if (url.pathname === '/api/swap-exchange' && req.method === 'POST') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      const body = await readBody(req);
	      const fromPair = assertSimpleSwapAllowed(pairFor(body.fromAsset, body.fromNetwork));
	      const toPair = assertSimpleSwapAllowed(pairFor(body.toAsset, body.toNetwork));
	      const from = simpleSwapCurrency(fromPair.asset, fromPair.network);
	      const to = simpleSwapCurrency(toPair.asset, toPair.network);
	      const amount = String(body.amount || '').trim();
	      if (!amount || Number(amount) <= 0) throw new Error('Enter a valid swap amount');
	      const wallet = ensureWallet(user.id);
	      const addressResult = depositAddressForUser(user.id, wallet, toPair);
	      const refundResult = depositAddressForUser(user.id, wallet, fromPair);
	      const addressTo = String(body.addressTo || addressResult.depositAddress || '').trim();
	      if (!addressTo) throw new Error('Target receive address missing');
	      const fixed = Boolean(body.fixed);
	      const reverse = Boolean(body.reverse);
	      const requestBody = {
	        tickerFrom: from.ticker,
	        networkFrom: from.network,
	        tickerTo: to.ticker,
	        networkTo: to.network,
	        amount,
	        addressTo,
	        fixed,
	        reverse,
	        customFee: body.customFee === undefined || body.customFee === '' ? null : body.customFee,
	        userRefundAddress: body.userRefundAddress || refundResult.depositAddress || undefined
	      };
	      if (body.extraIdTo) requestBody.extraIdTo = String(body.extraIdTo).trim();
	      if (body.userRefundExtraId) requestBody.userRefundExtraId = String(body.userRefundExtraId).trim();
	      if (body.rateId) requestBody.rateId = String(body.rateId).trim();
	      const providerPayload = simpleSwapResult(await simpleSwapRequest(req, 'POST', '/v3/exchanges', { body: requestBody }));
	      const publicId = providerPayload.publicId || providerPayload.id || providerPayload.exchangeId || null;
	      const addressFrom = providerPayload.addressFrom || providerPayload.address_from || providerPayload.depositAddress || providerPayload.payinAddress || null;
	      const extraIdFrom = providerPayload.extraIdFrom || providerPayload.extra_id_from || providerPayload.extraId || providerPayload.payinExtraId || null;
	      const estimatedAmount = simpleSwapAmount(providerPayload.amountTo ?? providerPayload.estimatedAmount ?? providerPayload.amountExpectedTo, null);
	      const status = providerPayload.status || 'created';
	      const result = db.prepare(`
	        INSERT INTO swap_exchanges (
	          user_id, public_id, ticker_from, network_from, ticker_to, network_to, amount,
	          estimated_amount, address_to, address_from, extra_id_from, user_refund_address,
	          fixed, reverse, rate_id, status, provider_payload
	        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	      `).run(
	        user.id,
	        publicId,
	        from.ticker,
	        from.network,
	        to.ticker,
	        to.network,
	        amount,
	        estimatedAmount,
	        addressTo,
	        addressFrom,
	        extraIdFrom,
	        requestBody.userRefundAddress || null,
	        fixed ? 1 : 0,
	        reverse ? 1 : 0,
	        requestBody.rateId || null,
	        status,
	        JSON.stringify(providerPayload)
	      );
	      db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(user.id, 'swap_exchange_created', `${fromPair.asset} ${fromPair.network} to ${toPair.asset} ${toPair.network}`);
	      const row = db.prepare('SELECT * FROM swap_exchanges WHERE id=?').get(result.lastInsertRowid);
	      return sendJson(res, 201, { exchange: simpleSwapExchangePayload(row) });
	    }

	    if (url.pathname === '/api/swap-exchange' && req.method === 'GET') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      const id = url.searchParams.get('id');
	      const publicId = url.searchParams.get('publicId');
	      const row = id
	        ? db.prepare('SELECT * FROM swap_exchanges WHERE user_id=? AND id=?').get(user.id, id)
	        : publicId
	          ? db.prepare('SELECT * FROM swap_exchanges WHERE user_id=? AND public_id=?').get(user.id, publicId)
	          : null;
	      if (!row) return sendJson(res, 404, { error: 'Swap exchange not found' });
	      let refreshed = row;
	      if (row.public_id) {
	        const providerPayload = simpleSwapResult(await simpleSwapRequest(req, 'GET', `/v3/exchanges/${encodeURIComponent(row.public_id)}`));
	        const status = providerPayload.status || row.status;
	        const estimatedAmount = simpleSwapAmount(providerPayload.amountTo ?? providerPayload.estimatedAmount ?? providerPayload.amountExpectedTo, row.estimated_amount);
	        db.prepare(`
	          UPDATE swap_exchanges
	          SET status=?, estimated_amount=?, provider_payload=?, updated_at=CURRENT_TIMESTAMP
	          WHERE id=?
	        `).run(status, estimatedAmount, JSON.stringify(providerPayload), row.id);
	        refreshed = db.prepare('SELECT * FROM swap_exchanges WHERE id=?').get(row.id);
	      }
	      return sendJson(res, 200, { exchange: simpleSwapExchangePayload(refreshed) });
	    }

	    if (url.pathname === '/api/operator-status' && req.method === 'GET') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      return sendJson(res, 200, operatorSnapshot(user.id));
	    }

	    if (url.pathname === '/api/operator-command' && req.method === 'POST') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      const body = await readBody(req);
	      const command = String(body.command || '').trim().toLowerCase();
	      if (!['sweep', 'energy', 'split'].includes(command)) throw new Error('Unsupported operator command');
	      const asset = body.asset ? String(body.asset).trim().toUpperCase() : null;
	      const network = body.network ? String(body.network).trim() : null;
	      if (asset && network) pairFor(asset, network);
	      const targetUserId = body.targetUserId ? String(body.targetUserId).trim().slice(0, 64) : null;
	      const config = loadNexFeatureConfig();
	      const detail = {
	        source: 'futre',
	        importedFrom: 'nex-wallet',
	        note: command === 'sweep'
	          ? `Sweep command queued; TRON USDT deposit split ${config.depositSplit.tronUsdtEnabled ? 'enabled' : 'disabled'} at ${config.depositSplit.tronUsdtPercent || 0}%`
	          : command === 'energy'
	            ? `Energy provider: ${config.tronEnergy.provider}; payment options ${(config.tronEnergy.sweepPaymentOptions || []).map(option => `${option.trx || option.amount} TRX`).filter(Boolean).join(', ') || `${config.tronEnergy.sweepPaymentTrx || 0.1} TRX`}`
	            : `TRON split ${config.depositSplit.tronUsdtEnabled ? 'enabled' : 'disabled'} at ${config.depositSplit.tronUsdtPercent || 0}%`,
	        energyPaymentOptions: config.tronEnergy.sweepPaymentOptions || [],
	        depositSplit: config.depositSplit,
	        nexPending: operatorSnapshot(user.id).nexPending
	      };
	      const result = db.prepare(`
	        INSERT INTO operator_commands (user_id, command, target_asset, target_network, target_user_id, status, detail)
	        VALUES (?, ?, ?, ?, ?, ?, ?)
	      `).run(user.id, command, asset, network, targetUserId, 'queued', JSON.stringify(detail));
	      db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(user.id, `${command}_command`, asset && network ? `${asset} ${network}` : 'all');
	      return sendJson(res, 201, {
	        id: result.lastInsertRowid,
	        command,
	        status: 'queued',
	        detail,
	        snapshot: operatorSnapshot(user.id)
	      });
	    }

	    if (url.pathname === '/api/deposit-address' && req.method === 'POST') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      const body = await readBody(req);
	      const pair = pairFor(body.asset, body.network);
	      if (isTrxPair(pair)) throw new Error('TRX deposit is disabled');
	      const wallet = ensureWallet(user.id);
	      const addressResult = depositAddressForUser(user.id, wallet, pair);
	      const depositAddress = addressResult.depositAddress;
	      db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(user.id, 'deposit_address', `${pair.asset} ${pair.network}`);
	      db.prepare(`
	        INSERT INTO sweep_events (user_id, asset, network, deposit_address, main_address)
	        VALUES (?, ?, ?, ?, ?)
	      `).run(user.id, pair.asset, pair.network, depositAddress, process.env[pair.mainEnv] || null);
	      return sendJson(res, 200, {
	        asset: pair.asset,
	        network: pair.network,
	        depositAddress,
	        mainWalletAddress: process.env[pair.mainEnv] || null,
	        addressSource: addressResult.source,
	        custodyMode: addressResult.source === 'nex-linked' ? 'nex-linked' : 'semi-custodian'
	      });
	    }

	    if (url.pathname === '/api/balances' && req.method === 'GET') {
		      if (!user) return sendJson(res, 401, { error: 'Login required' });
		      ensureWallet(user.id);
		      const balances = linkedNexBalances(user.id) || db.prepare('SELECT asset, network, balance, updated_at FROM balances WHERE user_id=? ORDER BY asset, network').all(user.id);
		      return sendJson(res, 200, { balances });
		    }

		    if (url.pathname === '/api/live-trx-balance' && req.method === 'GET') {
		      if (!user) return sendJson(res, 401, { error: 'Login required' });
		      const balance = await liveTrxBalancePayload(user.id);
		      return sendJson(res, 200, { balance });
		    }

		    if (url.pathname === '/api/popup-notifications' && req.method === 'GET') {
		      if (!user) return sendJson(res, 401, { error: 'Login required' });
		      enqueueLinkedNexDepositNotifications(user.id);
		      const rows = db.prepare(`
		        SELECT id, title, body, asset, network, amount, kind, created_at
		        FROM popup_notifications
		        WHERE user_id=? AND delivered_at IS NULL
		        ORDER BY id ASC
		        LIMIT 3
		      `).all(user.id);
		      if (rows.length && url.searchParams.get('consume') === '1') {
		        const ids = rows.map(row => row.id);
		        db.prepare(`UPDATE popup_notifications SET delivered_at=CURRENT_TIMESTAMP WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
		      }
		      return sendJson(res, 200, { notifications: rows });
		    }

	    if (url.pathname === '/api/withdrawal-request' && req.method === 'POST') {
	      if (!user) return sendJson(res, 401, { error: 'Login required' });
	      const activeWithdrawal = pendingWithdrawal(user.id);
	      if (activeWithdrawal) {
	        throw new Error(`Withdrawal #${activeWithdrawal.id} is still ${activeWithdrawal.status}. Please wait until it completes before creating another withdrawal.`);
	      }
	      const body = await readBody(req);
	      const pair = pairFor(body.asset, body.network);
	      if (isTrxPair(pair)) throw new Error('TRX withdrawal is disabled');
	      const amount = String(body.amount || '').trim();
	      const toAddress = String(body.toAddress || body.addr || '').trim();
	      if (!amount || Number(amount) <= 0) throw new Error('Enter a valid amount');
	      if (!toAddress || toAddress.length < 12) throw new Error('Enter a valid withdraw address');
	      assertWithdrawalAddress(pair, toAddress);
	      const assetKey = nexAssetKey(pair.asset, pair.network);
	      const feeInfo = withdrawalFeeInfo(assetKey, user.id, Number(amount));
	      const fee = Number.isFinite(feeInfo.fee) ? roundToken(feeInfo.fee, 6) : 0;
	      const netAmount = networkFeeDeductedAsset(assetKey) ? Number(amount) : roundToken(Number(amount) - fee, 6);
	      if (!networkFeeDeductedAsset(assetKey) && netAmount <= 0) throw new Error('Withdrawal amount must be greater than fee');
	      const result = db.prepare(`
	        INSERT INTO withdrawal_requests (user_id, asset, network, amount, fee, net_amount, to_address, status)
	        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	      `).run(user.id, pair.asset, pair.network, amount, String(fee), String(netAmount), toAddress, 'processing');
	      db.prepare(`
	        INSERT OR IGNORE INTO ledger_entries (user_id, source, source_id, asset, network, amount, type, reference, status)
	        VALUES (?, 'futre-withdrawal', ?, ?, ?, ?, 'withdrawal_reserved', ?, 'pending')
	      `).run(user.id, String(result.lastInsertRowid), pair.asset, pair.network, String(-Number(amount)), `withdrawal-request:${result.lastInsertRowid}`);
	      db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(user.id, 'withdrawal_request', `${pair.asset} ${pair.network} ${amount}`);
	      const runtimeCfg = loadNexRuntimeConfig();
	      if (!runtimeCfg.liveWithdrawals) {
	        markFutreWithdrawalStatus(result.lastInsertRowid, 'pending_main_wallet', { fee, netAmount });
	        return sendJson(res, 201, {
	          id: result.lastInsertRowid,
	          status: 'pending_main_wallet',
	          asset: pair.asset,
	          network: pair.network,
	          amount,
	          fee,
	          netAmount,
	          feeType: feeInfo.type,
	          feeLabel: feeInfo.label
	        });
	      }
	      const liveResult = await executeLinkedNexWithdrawal({
	        requestId: result.lastInsertRowid,
	        userId: user.id,
	        pair,
	        assetKey,
	        amount: Number(amount),
	        fee,
	        netAmount,
	        toAddress
	      });
	      return sendJson(res, 201, {
	        id: result.lastInsertRowid,
	        status: liveResult.status,
	        asset: pair.asset,
	        network: pair.network,
	        amount,
	        fee,
	        netAmount,
	        feeType: feeInfo.type,
	        feeLabel: feeInfo.label,
	        txid: liveResult.txid,
	        from: liveResult.from,
	        sentAmount: liveResult.sentAmount
	      });
	    }

    if (url.pathname === '/api/action' && req.method === 'POST') {
      if (!user) return sendJson(res, 401, { error: 'Login required' });
      const body = await readBody(req);
      const action = String(body.action || '').trim().slice(0, 40);
      const detail = String(body.detail || '').trim().slice(0, 160);
      if (!action) throw new Error('Missing action');
      db.prepare('INSERT INTO wallet_events (user_id, action, detail) VALUES (?, ?, ?)').run(user.id, action, detail || null);
      return sendJson(res, 200, { ok: true, events: eventRows(user.id) });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    const message = /UNIQUE/.test(String(error.message)) ? 'Email already exists, please login' : error.message;
    return sendJson(res, 400, { error: message || 'Request failed' });
  }
}

function serveFile(req, res, url) {
  const requested = url.pathname === '/' ? '/index.html' : url.pathname;
  const filePath = path.normalize(path.join(publicDir, requested));
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(404);
    return res.end('Not found');
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, {
      'content-type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-store'
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) return void handleApi(req, res, url);
  serveFile(req, res, url);
});

server.listen(port, host, () => {
  console.log(`futre listening on http://${host}:${port}`);
});
