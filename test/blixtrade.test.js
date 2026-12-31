import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { TOOLS, filterTools, checkRug, getGas, screenTokens, checkWallet, getPerps, buildMcpTools, handleJsonRpc, startMcpServer } from '../index.js';
import { run, toCsv } from '../bin/blixtrade.js';
import { EVM_CHAINS, resolveEvmChain } from '../lib/tools.js';

const mockRes = (body, ok = true, status = 200) => ({
  ok,
  status,
  async json() { return body; },
});

test('catalog filters by query, category, mcpOnly, and keylessOnly', () => {
  assert.ok(TOOLS.length >= 45);
  const mcps = filterTools({ mcpOnly: true });
  assert.ok(mcps.length >= 10);
  assert.ok(mcps.every((t) => t.mcp && t.repoUrl.startsWith('https://github.com/blixtrade/')));
  const rug = filterTools({ query: 'hyperliquid', keylessOnly: true });
  assert.ok(rug.some((t) => t.name === 'hyperliquid-mcp'));
});

test('checkRug scores risky Solana token offline', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('rugcheck.xyz')) {
      return mockRes({
        tokenMeta: { name: 'BadCoin', symbol: 'BAD', mutable: true },
        token: { mintAuthority: 'mintAuth', freezeAuthority: null },
      });
    }
    return mockRes([{ liquidity: { usd: 2000 }, marketCap: 50000, priceUsd: '0.001', baseToken: { name: 'BadCoin', symbol: 'BAD' } }]);
  };
  const res = await checkRug('So11111111111111111111111111111111111111112', { fetchImpl });
  assert.equal(res.chain, 'solana');
  assert.equal(res.verdict, 'HIGH RISK');
  assert.ok(res.score >= 60);
  assert.ok(res.flags.some((f) => f.includes('Mint authority')));
});

test('checkRug scores EVM honeypot offline', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('dexscreener.com')) {
      return mockRes({ pairs: [{ chainId: 'base', liquidity: { usd: 15000 }, fdv: 100000, priceUsd: '0.02', baseToken: { name: 'Trap', symbol: 'TRP' } }] });
    }
    return mockRes({ result: { '0x1111111111111111111111111111111111111111': { is_honeypot: '1', sell_tax: '0.5', token_name: 'Trap', token_symbol: 'TRP' } } });
  };
  const res = await checkRug('0x1111111111111111111111111111111111111111', { fetchImpl });
  assert.equal(res.chain, 'base');
  assert.equal(res.score, 100);
  assert.equal(res.verdict, 'HIGH RISK');
});

test('getGas parses hex wei into Gwei', async () => {
  const fetchImpl = async () => mockRes({ jsonrpc: '2.0', id: 1, result: '0x3b9aca00' }); // 1 Gwei
  const rows = await getGas({ chain: 'base', fetchImpl });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chain, 'base');
  assert.equal(rows[0].gwei, 1);
});

test('screenTokens filters by chain and minLiquidity', async () => {
  const fetchImpl = async () => mockRes({
    pairs: [
      { chainId: 'solana', dexId: 'raydium', baseToken: { symbol: 'A', name: 'A', address: 'm1' }, priceUsd: '1', volume: { h24: 500000 }, liquidity: { usd: 90000 } },
      { chainId: 'solana', dexId: 'raydium', baseToken: { symbol: 'B', name: 'B', address: 'm2' }, priceUsd: '1', volume: { h24: 999999 }, liquidity: { usd: 500 } },
    ],
  });
  const rows = await screenTokens({ query: 'A', chain: 'solana', minLiquidity: 10000, fetchImpl });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].symbol, 'A');
});

test('screenTokens resolves chain aliases before filtering trending boosts', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/token-boosts/')) return mockRes([
      { chainId: 'ethereum', tokenAddress: 'other' },
      { chainId: 'bsc', tokenAddress: 'target' },
    ]);
    assert.ok(url.endsWith('/tokens/target'));
    return mockRes({ pairs: [{ chainId: 'bsc', baseToken: { address: 'target' } }] });
  };
  for (const chain of ['bnb', 'bsc', '56']) {
    const rows = await screenTokens({ chain, fetchImpl });
    assert.deepEqual(rows.map((row) => row.address), ['target'], chain);
  }
});

test('checkWallet reads Solana balance offline', async () => {
  const fetchImpl = async () => mockRes({ jsonrpc: '2.0', id: 1, result: { value: 2500000000 } });
  const res = await checkWallet('So11111111111111111111111111111111111111112', { fetchImpl });
  assert.equal(res.type, 'solana');
  assert.equal(res.balances[0].balance, 2.5);
});

test('getPerps parses Hyperliquid metaAndAssetCtxs and sorts by funding', async () => {
  const fetchImpl = async () => mockRes([
    { universe: [{ name: 'BTC', maxLeverage: 50 }, { name: 'SOL', maxLeverage: 20 }] },
    [
      { markPx: '95000', prevDayPx: '90000', funding: '0.00001', dayNtlVlm: '900000000', openInterest: '1000' },
      { markPx: '200', prevDayPx: '190', funding: '0.0002', dayNtlVlm: '200000000', openInterest: '50000' },
    ],
  ]);
  const rows = await getPerps({ sortBy: 'funding', fetchImpl });
  assert.equal(rows[0].symbol, 'SOL');
  assert.ok(rows[0].fundingAprPct > rows[1].fundingAprPct);
});

test('getPerps rejects an invalid sortBy without calling fetch', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error('fetch should not be called'); };
  await assert.rejects(() => getPerps({ sortBy: 'invalid', fetchImpl }), /sortBy must be one of "volume", "funding", or "oi"/);
  assert.equal(called, false);
});

test('MCP server handles initialize, tools/list, tools/call over stdio', async () => {
  const tools = buildMcpTools();
  const init = await handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { tools });
  assert.equal(init.result.capabilities.tools !== undefined, true);
  const listed = await handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { tools });
  assert.equal(listed.result.tools.length, 6);

  const lines = [];
  const input = Readable.from([
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_blixtrade_tools', arguments: { mcpOnly: true } } }) + '\n',
    'not-json\n',
  ]);
  const output = new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
  await startMcpServer({ input, output });
  assert.equal(lines.length, 2);
  const r1 = JSON.parse(lines[0]);
  assert.equal(r1.id, 3);
  assert.ok(JSON.parse(r1.result.content[0].text).length >= 10);
  const r2 = JSON.parse(lines[1]);
  assert.equal(r2.error.code, -32700);
});

test('CLI tools --json and --version work offline', async () => {
  const out = [];
  await run(['--version'], { log: (s) => out.push(s) });
  assert.match(out[0], /^\d+\.\d+\.\d+$/);

  const out2 = [];
  await run(['tools', '--mcp', '--json'], { log: (s) => out2.push(s) });
  const parsed = JSON.parse(out2.join(''));
  assert.ok(parsed.length >= 10);
});

test('toCsv escapes commas, quotes and newlines (RFC 4180)', () => {
  assert.equal(
    toCsv(['A', 'B'], [['x,y', 'say "hi"'], ['line1\nline2', null]]),
    'A,B\r\n"x,y","say ""hi"""\r\n"line1\nline2",'
  );
});

test('CLI tools --csv and gas --csv work offline', async () => {
  const out = [];
  await run(['tools', '--mcp', '--csv'], { log: (s) => out.push(s) });
  const lines = out.join('\n').split('\r\n');
  assert.equal(lines[0], 'TOOL,CATEGORY,MCP,KEY,DESCRIPTION');
  assert.ok(lines.length > 10);

  const fetchImpl = async () => mockRes({ jsonrpc: '2.0', id: 1, result: '0x3b9aca00' });
  const gasOut = [];
  await run(['gas', 'base', '--csv'], { fetchImpl, log: (s) => gasOut.push(s) });
  assert.equal(gasOut[0], 'CHAIN,SYMBOL,GWEI,STATUS\r\nBase,ETH,1,ok');
});

test('CLI rejects --json together with --csv', async () => {
  await assert.rejects(run(['tools', '--json', '--csv'], { log: () => {} }), /either --json or --csv/);
});

test('checkRug ignores DEX pairs from other chains when the requested chain has no pair', async () => {
  const fetchImpl = async (url) => url.includes('dexscreener')
    ? mockRes({ pairs: [{ chainId: 'ethereum', liquidity: { usd: 50000 }, priceUsd: '2', marketCap: 100000 }] })
    : mockRes({ result: {} });

  const res = await checkRug('0x1111111111111111111111111111111111111111', { chain: 'base', fetchImpl });
  assert.equal(res.chain, 'base');
  assert.equal(res.liquidityUsd, null);
  assert.equal(res.priceUsd, null);
  assert.equal(res.marketCapUsd, null);
  assert.ok(res.flags.includes('WARN: No DEX liquidity indexed'));
});

test('resolveEvmChain resolves Linea, Blast, Sonic, and Monad by key and chain id', () => {
  for (const [key, id] of [['linea', 59144], ['blast', 81457], ['sonic', 146], ['monad', 143]]) {
    assert.equal(resolveEvmChain(key)?.id, id);
    assert.equal(resolveEvmChain(String(id))?.key, key);
    assert.ok(EVM_CHAINS[key].rpc.startsWith('https://'));
    assert.equal(EVM_CHAINS[key].dexId, key);
  }
});
