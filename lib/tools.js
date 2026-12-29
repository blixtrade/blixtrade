// Zero-dependency multi-chain live data tools (all keyless public APIs & RPCs).
// Every function accepts an optional { fetchImpl } for deterministic offline testing.

export const EVM_CHAINS = {
  ethereum: { key: 'ethereum', aliases: ['eth', 'mainnet', '1'], id: 1, name: 'Ethereum', symbol: 'ETH', rpc: 'https://ethereum-rpc.publicnode.com', dexId: 'ethereum' },
  base: { key: 'base', aliases: ['8453'], id: 8453, name: 'Base', symbol: 'ETH', rpc: 'https://base-rpc.publicnode.com', dexId: 'base' },
  bnb: { key: 'bnb', aliases: ['bsc', 'binance', '56'], id: 56, name: 'BNB Chain', symbol: 'BNB', rpc: 'https://bsc-rpc.publicnode.com', dexId: 'bsc' },
  arbitrum: { key: 'arbitrum', aliases: ['arb', '42161'], id: 42161, name: 'Arbitrum', symbol: 'ETH', rpc: 'https://arbitrum-one-rpc.publicnode.com', dexId: 'arbitrum' },
  optimism: { key: 'optimism', aliases: ['op', '10'], id: 10, name: 'Optimism', symbol: 'ETH', rpc: 'https://optimism-rpc.publicnode.com', dexId: 'optimism' },
  polygon: { key: 'polygon', aliases: ['matic', 'pol', '137'], id: 137, name: 'Polygon', symbol: 'POL', rpc: 'https://polygon-bor-rpc.publicnode.com', dexId: 'polygon' },
  avalanche: { key: 'avalanche', aliases: ['avax', '43114'], id: 43114, name: 'Avalanche', symbol: 'AVAX', rpc: 'https://avalanche-c-chain-rpc.publicnode.com', dexId: 'avalanche' },
  linea: { key: 'linea', aliases: ['59144'], id: 59144, name: 'Linea', symbol: 'ETH', rpc: 'https://rpc.linea.build', dexId: 'linea' },
  blast: { key: 'blast', aliases: ['81457'], id: 81457, name: 'Blast', symbol: 'ETH', rpc: 'https://rpc.blast.io', dexId: 'blast' },
  sonic: { key: 'sonic', aliases: ['146'], id: 146, name: 'Sonic', symbol: 'S', rpc: 'https://sonic-rpc.publicnode.com', dexId: 'sonic' },
  monad: { key: 'monad', aliases: ['143'], id: 143, name: 'Monad', symbol: 'MON', rpc: 'https://rpc.monad.xyz', dexId: 'monad' },
};

export const SOLANA_RPC = 'https://api.mainnet-beta.solana.com';

export function resolveEvmChain(input) {
  if (!input) return null;
  const norm = String(input).trim().toLowerCase();
  for (const ch of Object.values(EVM_CHAINS)) {
    if (ch.key === norm || ch.aliases.includes(norm)) return ch;
  }
  return null;
}

export function detectAddressType(address) {
  const s = String(address || '').trim();
  if (/^0x[a-fA-F0-9]{40}$/.test(s)) return 'evm';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return 'solana';
  return 'unknown';
}

async function fetchJson(url, { fetchImpl = globalThis.fetch, method = 'GET', body, timeoutMs = 12000 } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: {
      accept: 'application/json',
      'user-agent': 'blixtrade-cli/1.0',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.json();
}

async function rpcCall(rpcUrl, method, params = [], opts = {}) {
  const data = await fetchJson(rpcUrl, {
    ...opts,
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method, params },
  });
  if (data?.error) throw new Error(data.error.message || JSON.stringify(data.error));
  return data?.result;
}

export function usd(n) {
  if (n == null || !Number.isFinite(Number(n))) return '-';
  const v = Number(n);
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  if (v > 0) return `$${v.toPrecision(3)}`;
  return '$0.00';
}

/** Quick multi-chain rug & honeypot check (Solana via RugCheck+DexScreener, EVM via GoPlus+DexScreener). */
export async function checkRug(address, { chain, fetchImpl = globalThis.fetch } = {}) {
  const clean = String(address || '').trim();
  const type = chain === 'solana' || chain === 'sol' ? 'solana' : detectAddressType(clean);
  if (type === 'unknown') throw new Error(`Unrecognized address "${clean}". Expected 0x... (EVM) or base58 (Solana).`);

  if (type === 'solana') {
    const [rc, ds] = await Promise.allSettled([
      fetchJson(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(clean)}/report`, { fetchImpl }),
      fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(clean)}`, { fetchImpl }),
    ]);
    const report = rc.status === 'fulfilled' ? rc.value : null;
    const pairs = ds.status === 'fulfilled' && Array.isArray(ds.value) ? ds.value : [];
    const topPair = [...pairs].sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0] || null;

    const flags = [];
    let score = 0;
    if (report?.rugged) { score += 100; flags.push('DANGER: Marked rugged by RugCheck'); }
    if (report?.token?.mintAuthority) { score += 35; flags.push('DANGER: Mint authority active'); }
    if (report?.token?.freezeAuthority) { score += 35; flags.push('DANGER: Freeze authority active'); }
    if (report?.tokenMeta?.mutable) { score += 10; flags.push('WARN: Mutable metadata'); }
    const liq = Number(topPair?.liquidity?.usd) || 0;
    if (!topPair) { score += 10; flags.push('WARN: No liquid DEX pool indexed'); }
    else if (liq < 5000) { score += 20; flags.push(`DANGER: Very thin liquidity (${usd(liq)})`); }
    else if (liq < 25000) { score += 10; flags.push(`WARN: Low liquidity (${usd(liq)})`); }
    score = Math.min(100, score);
    return {
      chain: 'solana',
      address: clean,
      name: report?.tokenMeta?.name || topPair?.baseToken?.name || 'Unknown',
      symbol: report?.tokenMeta?.symbol || topPair?.baseToken?.symbol || '?',
      score,
      verdict: score >= 60 ? 'HIGH RISK' : score >= 25 ? 'CAUTION' : 'LOW RISK',
      liquidityUsd: topPair ? liq : null,
      marketCapUsd: topPair?.marketCap ?? topPair?.fdv ?? null,
      priceUsd: topPair?.priceUsd ? Number(topPair.priceUsd) : null,
      flags,
      deepTool: 'https://github.com/blixtrade/multichain-rug-checker',
    };
  }

  // EVM
  let evm = resolveEvmChain(chain);
  const dsRes = await fetchJson(`https://api.dexscreener.com/latest/dex/tokens/${clean.toLowerCase()}`, { fetchImpl }).catch(() => null);
  const allPairs = Array.isArray(dsRes?.pairs) ? dsRes.pairs : [];
  if (!evm) {
    const top = [...allPairs].sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0];
    evm = resolveEvmChain(top?.chainId) || EVM_CHAINS.ethereum;
  }
  const gpRes = await fetchJson(`https://api.gopluslabs.io/api/v1/token_security/${evm.id}?contract_addresses=${clean.toLowerCase()}`, { fetchImpl }).catch(() => null);
  const gp = gpRes?.result ? Object.values(gpRes.result)[0] || null : null;
  const pair = allPairs.filter((p) => (p.chainId || '').toLowerCase() === evm.dexId).sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0] || allPairs[0] || null;

  const flags = [];
  let score = 0;
  if (gp?.is_honeypot === '1') { score += 100; flags.push('DANGER: Honeypot detected'); }
  if (gp?.is_open_source === '0') { score += 30; flags.push('DANGER: Unverified contract'); }
  if (gp?.is_proxy === '1') { score += 25; flags.push('DANGER: Upgradeable proxy'); }
  if (gp?.is_mintable === '1') { score += 25; flags.push('DANGER: Mintable supply'); }
  if (gp?.owner_change_balance === '1') { score += 40; flags.push('DANGER: Owner can modify balances'); }
  if (gp?.is_blacklisted === '1') { score += 15; flags.push('WARN: Blacklist present'); }
  const sellTax = gp?.sell_tax != null && gp.sell_tax !== '' ? Number(gp.sell_tax) * 100 : null;
  if (sellTax != null && Number.isFinite(sellTax) && sellTax >= 10) { score += 25; flags.push(`DANGER: High sell tax (${sellTax.toFixed(1)}%)`); }
  const liq = Number(pair?.liquidity?.usd) || 0;
  if (!pair) { score += 10; flags.push('WARN: No DEX liquidity indexed'); }
  else if (liq < 5000) { score += 20; flags.push(`DANGER: Very thin liquidity (${usd(liq)})`); }
  score = Math.min(100, score);

  return {
    chain: evm.key,
    chainId: evm.id,
    address: clean.toLowerCase(),
    name: gp?.token_name || pair?.baseToken?.name || 'Unknown',
    symbol: gp?.token_symbol || pair?.baseToken?.symbol || '?',
    score,
    verdict: score >= 60 ? 'HIGH RISK' : score >= 25 ? 'CAUTION' : 'LOW RISK',
    sellTaxPct: sellTax != null && Number.isFinite(sellTax) ? Number(sellTax.toFixed(2)) : null,
    liquidityUsd: pair ? liq : null,
    marketCapUsd: pair?.marketCap ?? pair?.fdv ?? null,
    priceUsd: pair?.priceUsd ? Number(pair.priceUsd) : null,
    flags,
    deepTool: 'https://github.com/blixtrade/multichain-rug-checker',
  };
}

/** Live EVM gas prices (Gwei) across 1 or all supported EVM chains. */
export async function getGas({ chain, fetchImpl = globalThis.fetch } = {}) {
  const targets = chain ? [resolveEvmChain(chain)] : Object.values(EVM_CHAINS);
  if (targets.some((c) => !c)) throw new Error(`Unknown EVM chain "${chain}". Supported: ${Object.keys(EVM_CHAINS).join(', ')}`);

  const rows = await Promise.all(
    targets.map(async (ch) => {
      try {
        const hex = await rpcCall(ch.rpc, 'eth_gasPrice', [], { fetchImpl });
        const wei = BigInt(hex);
        const gwei = Number(wei) / 1e9;
        return { chain: ch.key, name: ch.name, symbol: ch.symbol, gwei: Number(gwei.toFixed(4)), transferGas: 21000, swapGas: 150000, ok: true };
      } catch (e) {
        return { chain: ch.key, name: ch.name, symbol: ch.symbol, gwei: null, ok: false, error: e.message };
      }
    })
  );
  return rows;
}

/** Multi-chain DEX screener powered by DexScreener public API (search or boosted trending). */
export async function screenTokens({ query, chain, minLiquidity = 0, limit = 15, fetchImpl = globalThis.fetch } = {}) {
  const lim = Number(limit);
  if (!Number.isInteger(lim) || lim < 1 || lim > 50) throw new Error('limit must be an integer between 1 and 50');
  const minLiq = Number(minLiquidity);
  if (!Number.isFinite(minLiq) || minLiq < 0) throw new Error('minLiquidity must be a non-negative number');

  let pairs = [];
  if (query && String(query).trim()) {
    const res = await fetchJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(String(query).trim())}`, { fetchImpl });
    pairs = Array.isArray(res?.pairs) ? res.pairs : [];
  } else {
    const boosts = await fetchJson('https://api.dexscreener.com/token-boosts/top/v1', { fetchImpl });
    const list = Array.isArray(boosts) ? boosts : [];
    const filtered = chain ? list.filter((b) => (b.chainId || '').toLowerCase() === String(chain).toLowerCase()) : list;
    const addresses = [...new Set(filtered.slice(0, 20).map((b) => b.tokenAddress).filter(Boolean))];
    if (addresses.length) {
      const res = await fetchJson(`https://api.dexscreener.com/latest/dex/tokens/${addresses.slice(0, 15).join(',')}`, { fetchImpl });
      pairs = Array.isArray(res?.pairs) ? res.pairs : [];
    }
  }

  const normChain = chain ? (resolveEvmChain(chain)?.dexId || String(chain).toLowerCase()) : null;
  const dedup = new Map();
  for (const p of pairs) {
    if (normChain && (p.chainId || '').toLowerCase() !== normChain) continue;
    const liq = Number(p.liquidity?.usd) || 0;
    if (liq < minLiq) continue;
    const key = `${p.chainId}:${p.baseToken?.address}`;
    const prev = dedup.get(key);
    if (!prev || liq > prev.liquidityUsd) {
      dedup.set(key, {
        chain: p.chainId,
        dex: p.dexId,
        symbol: p.baseToken?.symbol || '?',
        name: p.baseToken?.name || 'Unknown',
        address: p.baseToken?.address || '',
        priceUsd: p.priceUsd ? Number(p.priceUsd) : null,
        change24h: p.priceChange?.h24 ?? null,
        volume24hUsd: Number(p.volume?.h24) || 0,
        liquidityUsd: liq,
        marketCapUsd: p.marketCap ?? p.fdv ?? null,
        url: p.url || null,
      });
    }
  }
  return [...dedup.values()].sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, lim);
}

/** Multi-chain native balance check (EVM across 7 chains in parallel, or Solana SOL balance). */
export async function checkWallet(address, { chain, fetchImpl = globalThis.fetch } = {}) {
  const clean = String(address || '').trim();
  const type = detectAddressType(clean);
  if (type === 'unknown') throw new Error(`Unrecognized wallet address "${clean}". Expected 0x... (EVM) or base58 (Solana).`);

  if (type === 'solana') {
    const res = await rpcCall(SOLANA_RPC, 'getBalance', [clean], { fetchImpl });
    const lamports = Number(res?.value ?? 0);
    return {
      address: clean,
      type: 'solana',
      balances: [{ chain: 'solana', symbol: 'SOL', balance: Number((lamports / 1e9).toFixed(6)), ok: true }],
    };
  }

  const targets = chain ? [resolveEvmChain(chain)] : Object.values(EVM_CHAINS);
  if (targets.some((c) => !c)) throw new Error(`Unknown EVM chain "${chain}".`);

  const balances = await Promise.all(
    targets.map(async (ch) => {
      try {
        const hex = await rpcCall(ch.rpc, 'eth_getBalance', [clean, 'latest'], { fetchImpl });
        const eth = Number(BigInt(hex)) / 1e18;
        return { chain: ch.key, name: ch.name, symbol: ch.symbol, balance: Number(eth.toFixed(6)), ok: true };
      } catch (e) {
        return { chain: ch.key, name: ch.name, symbol: ch.symbol, balance: null, ok: false, error: e.message };
      }
    })
  );
  return { address: clean.toLowerCase(), type: 'evm', balances };
}

/** Live Hyperliquid perp markets & annualized funding rates (zero-key public info API). */
export async function getPerps({ symbol, sortBy = 'volume', limit = 15, fetchImpl = globalThis.fetch } = {}) {
  const lim = Number(limit);
  if (!Number.isInteger(lim) || lim < 1 || lim > 100) throw new Error('limit must be an integer between 1 and 100');
  if (!['volume', 'funding', 'oi'].includes(sortBy)) throw new Error(`sortBy must be one of "volume", "funding", or "oi"; got "${sortBy}"`);
  const data = await fetchJson('https://api.hyperliquid.xyz/info', {
    fetchImpl,
    method: 'POST',
    body: { type: 'metaAndAssetCtxs' },
  });
  const universe = Array.isArray(data?.[0]?.universe) ? data[0].universe : [];
  const ctxs = Array.isArray(data?.[1]) ? data[1] : [];

  let rows = universe.map((u, i) => {
    const c = ctxs[i] || {};
    const markPx = Number(c.markPx) || 0;
    const prevDayPx = Number(c.prevDayPx) || 0;
    const fundingHr = Number(c.funding) || 0;
    const oiUsd = (Number(c.openInterest) || 0) * markPx;
    return {
      symbol: u.name,
      markPx,
      change24hPct: prevDayPx > 0 ? Number((((markPx - prevDayPx) / prevDayPx) * 100).toFixed(2)) : null,
      volume24hUsd: Number(c.dayNtlVlm) || 0,
      openInterestUsd: Number(oiUsd.toFixed(2)),
      fundingHourlyPct: Number((fundingHr * 100).toFixed(5)),
      fundingAprPct: Number((fundingHr * 24 * 365 * 100).toFixed(2)),
      maxLeverage: u.maxLeverage ?? null,
    };
  });

  if (symbol) {
    const target = String(symbol).trim().toUpperCase();
    rows = rows.filter((r) => r.symbol.toUpperCase() === target || r.symbol.toUpperCase().includes(target));
  }
  if (sortBy === 'funding') rows.sort((a, b) => Math.abs(b.fundingAprPct) - Math.abs(a.fundingAprPct));
  else if (sortBy === 'oi') rows.sort((a, b) => b.openInterestUsd - a.openInterestUsd);
  else rows.sort((a, b) => b.volume24hUsd - a.volume24hUsd);

  return rows.slice(0, lim);
}
