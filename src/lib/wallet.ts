import { HDKey } from '@scure/bip32'
import { bytesToHex } from '@noble/hashes/utils'
import * as btc from '@scure/btc-signer'
import { computeAddress, formatEther, formatUnits } from 'ethers'
import { seedFromWords } from './mnemonic'

// --- derivation -----------------------------------------------------------

export type BtcAddressType = 'legacy' | 'p2sh-segwit' | 'segwit' | 'taproot'

export const BTC_TYPES: { id: BtcAddressType; label: string; purpose: number; example: string }[] = [
  { id: 'legacy', label: 'Legacy · P2PKH', purpose: 44, example: '1…' },
  { id: 'p2sh-segwit', label: 'SegWit · P2SH-P2WPKH', purpose: 49, example: '3…' },
  { id: 'segwit', label: 'Native SegWit · P2WPKH', purpose: 84, example: 'bc1q…' },
  { id: 'taproot', label: 'Taproot · P2TR', purpose: 86, example: 'bc1p…' },
]

export interface DerivationOpts {
  btcType: BtcAddressType
  account: number
  index: number
}

export interface DerivedLeg {
  path: string
  accountPath: string
  address: string
  privateKey: string // hex (EVM) or WIF (BTC)
  xpub: string
}

export interface DerivedAccount {
  btc: DerivedLeg & { type: BtcAddressType }
  evm: DerivedLeg
}

function btcPaymentAddress(type: BtcAddressType, pubkey: Uint8Array): string {
  switch (type) {
    case 'legacy':
      return btc.p2pkh(pubkey).address!
    case 'p2sh-segwit':
      return btc.p2sh(btc.p2wpkh(pubkey)).address!
    case 'segwit':
      return btc.p2wpkh(pubkey).address!
    case 'taproot':
      return btc.p2tr(pubkey.slice(1)).address! // internal key must be x-only (32 bytes)
  }
}

export function deriveAccount(words: string[], opts: DerivationOpts): DerivedAccount {
  const seed = seedFromWords(words)
  const root = HDKey.fromMasterSeed(seed)

  // --- BTC ---
  const purpose = BTC_TYPES.find((t) => t.id === opts.btcType)!.purpose
  const btcAccPath = `m/${purpose}'/0'/${opts.account}'`
  const btcPath = `${btcAccPath}/0/${opts.index}`
  const btcAcc = root.derive(btcAccPath)
  const btcNode = root.derive(btcPath)
  if (!btcNode.publicKey || !btcNode.privateKey) throw new Error('no btc key')
  const btc_ = {
    type: opts.btcType,
    path: btcPath,
    accountPath: btcAccPath,
    address: btcPaymentAddress(opts.btcType, btcNode.publicKey),
    privateKey: btc.WIF().encode(btcNode.privateKey),
    xpub: btcAcc.publicExtendedKey,
  }

  // --- EVM ---
  const evmAccPath = `m/44'/60'/${opts.account}'`
  const evmPath = `${evmAccPath}/0/${opts.index}`
  const evmAcc = root.derive(evmAccPath)
  const evmNode = root.derive(evmPath)
  if (!evmNode.publicKey || !evmNode.privateKey) throw new Error('no evm key')
  const evm = {
    path: evmPath,
    accountPath: evmAccPath,
    address: computeAddress('0x' + bytesToHex(evmNode.publicKey)),
    privateKey: '0x' + bytesToHex(evmNode.privateKey),
    xpub: evmAcc.publicExtendedKey,
  }

  return { btc: btc_, evm }
}

// --- balances -------------------------------------------------------------

export type BalanceStatus = 'idle' | 'loading' | 'ok' | 'error' | 'disabled'

export interface TokenBalance {
  symbol: string
  amount: string
}

export interface BalanceResult {
  chain: string
  symbol: string
  address: string
  status: BalanceStatus
  amount: string | null // native coin, human readable
  tokens: TokenBalance[] // non-zero ERC-20 balances (EVM only)
  active: boolean | null
  txCount: number | null
  error?: string
}

interface Erc20 {
  symbol: string
  address: string
  decimals: number
}

interface EvmChain {
  chain: string
  symbol: string
  rpc: string
  tokens: Erc20[]
}

const ETH_TOKENS: Erc20[] = [
  { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
  { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
  { symbol: 'DAI', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', decimals: 18 },
  { symbol: 'WBTC', address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', decimals: 8 },
  { symbol: 'LINK', address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', decimals: 18 },
]

const EVM_CHAINS: EvmChain[] = [
  { chain: 'Ethereum', symbol: 'ETH', rpc: 'https://ethereum-rpc.publicnode.com', tokens: ETH_TOKENS },
  {
    chain: 'Polygon',
    symbol: 'POL',
    rpc: 'https://polygon-bor-rpc.publicnode.com',
    tokens: [
      { symbol: 'USDT', address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', decimals: 6 },
      { symbol: 'USDC', address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', decimals: 6 },
    ],
  },
  {
    chain: 'BNB Smart Chain',
    symbol: 'BNB',
    rpc: 'https://bsc-rpc.publicnode.com',
    tokens: [
      { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 },
      { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 },
    ],
  },
  {
    chain: 'Arbitrum One',
    symbol: 'ETH',
    rpc: 'https://arbitrum-one-rpc.publicnode.com',
    tokens: [
      { symbol: 'USDT', address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
      { symbol: 'USDC', address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
    ],
  },
  { chain: 'Optimism', symbol: 'ETH', rpc: 'https://optimism-rpc.publicnode.com', tokens: [
    { symbol: 'USDC', address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', decimals: 6 },
  ] },
  { chain: 'Base', symbol: 'ETH', rpc: 'https://base-rpc.publicnode.com', tokens: [
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
  ] },
]

export interface ChainData {
  amount: string
  tokens: TokenBalance[]
  txCount: number
  active: boolean
}

function balanceOfCall(token: string, address: string) {
  return { to: token, data: '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0') }
}

async function evmBalance(c: EvmChain, address: string): Promise<ChainData> {
  const batch = [
    { jsonrpc: '2.0', id: 'bal', method: 'eth_getBalance', params: [address, 'latest'] },
    { jsonrpc: '2.0', id: 'cnt', method: 'eth_getTransactionCount', params: [address, 'latest'] },
    ...c.tokens.map((t, i) => ({
      jsonrpc: '2.0',
      id: `t${i}`,
      method: 'eth_call',
      params: [balanceOfCall(t.address, address), 'latest'],
    })),
  ]
  const res = await fetch(c.rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(batch),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const arr = await res.json()
  const byId: Record<string, any> = {}
  for (const r of Array.isArray(arr) ? arr : [arr]) byId[r.id] = r
  const balRes = byId['bal']
  if (balRes?.error) throw new Error(balRes.error.message ?? 'rpc error')
  const wei = BigInt(balRes.result)
  const txCount = byId['cnt']?.error ? 0 : Number(BigInt(byId['cnt']?.result ?? '0x0'))
  const tokens: TokenBalance[] = []
  c.tokens.forEach((t, i) => {
    const r = byId[`t${i}`]
    if (!r || r.error || !r.result || r.result === '0x') return
    let v: bigint
    try {
      v = BigInt(r.result)
    } catch {
      return
    }
    if (v > 0n) tokens.push({ symbol: t.symbol, amount: formatUnits(v, t.decimals) })
  })
  return { amount: formatEther(wei), tokens, txCount, active: wei > 0n || txCount > 0 || tokens.length > 0 }
}

async function btcBalance(address: string): Promise<ChainData> {
  const res = await fetch(`https://blockstream.info/api/address/${address}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = await res.json()
  const funded = BigInt(json.chain_stats?.funded_txo_sum ?? 0) + BigInt(json.mempool_stats?.funded_txo_sum ?? 0)
  const spent = BigInt(json.chain_stats?.spent_txo_sum ?? 0) + BigInt(json.mempool_stats?.spent_txo_sum ?? 0)
  const txCount = Number(json.chain_stats?.tx_count ?? 0) + Number(json.mempool_stats?.tx_count ?? 0)
  return { amount: formatUnits(funded - spent, 8), tokens: [], txCount, active: txCount > 0 || funded - spent > 0n }
}

export interface ChainAddresses {
  bitcoin: string
  ethereum: string
}

export interface ChainInfo {
  chain: string
  symbol: string
  kind: 'btc' | 'evm'
}

interface ChainHandler extends ChainInfo {
  addressOf: (a: ChainAddresses) => string
  run: (a: ChainAddresses) => Promise<ChainData>
}

const CHAINS: ChainHandler[] = [
  { chain: 'Bitcoin', symbol: 'BTC', kind: 'btc', addressOf: (a) => a.bitcoin, run: (a) => btcBalance(a.bitcoin) },
  ...EVM_CHAINS.map(
    (c): ChainHandler => ({
      chain: c.chain,
      symbol: c.symbol,
      kind: 'evm',
      addressOf: (a) => a.ethereum,
      run: (a) => evmBalance(c, a.ethereum),
    }),
  ),
]

/** A fresh row list for an account, every chain starts in `idle` state. */
export function makeRows(addr: ChainAddresses): BalanceResult[] {
  return CHAINS.map((c) => ({
    chain: c.chain,
    symbol: c.symbol,
    address: c.addressOf(addr),
    status: 'idle',
    amount: null,
    tokens: [],
    active: null,
    txCount: null,
  }))
}

/** Fetch one chain's data; throws on failure. */
export async function fetchChain(addr: ChainAddresses, chain: string): Promise<ChainData> {
  const c = CHAINS.find((x) => x.chain === chain)
  if (!c) throw new Error(`unknown chain ${chain}`)
  return c.run(addr)
}
