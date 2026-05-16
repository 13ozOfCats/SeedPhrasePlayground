<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import {
  WORDLIST,
  checkPhrase,
  validLastWords,
  randomMnemonic,
  VALID_LENGTHS,
  type PhraseLength,
} from './lib/mnemonic'
import {
  deriveAccount,
  makeRows,
  fetchChain,
  BTC_TYPES,
  type BalanceResult,
  type DerivedAccount,
  type BtcAddressType,
  type ChainAddresses,
} from './lib/wallet'

const selected = ref<string[]>([])
const search = ref('')
const targetLength = ref<PhraseLength>(12)

const wordSet = new Set(WORDLIST)

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return WORDLIST
  return WORDLIST.filter((w) => w.startsWith(q))
})

function setLength(l: PhraseLength) {
  if (l === targetLength.value) return
  targetLength.value = l
  if (selected.value.length > l) selected.value = selected.value.slice(0, l)
}

const status = computed(() => checkPhrase(selected.value, targetLength.value))

const statusText = computed(() => {
  const s = status.value
  switch (s.kind) {
    case 'incomplete':
      return `Режим: ${targetLength.value} слов. Добавьте ещё ${s.need} ${plural(s.need)}.`
    case 'bad-checksum':
      return `${targetLength.value} слов набрано, но контрольная сумма не сходится — это невалидная сид-фраза. Поменяйте последнее слово.`
    case 'too-long':
      return `Слишком много слов для режима ${targetLength.value}.`
    case 'valid':
      return `Валидная сид-фраза из ${selected.value.length} слов ✓`
  }
})

function plural(n: number): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return 'слово'
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return 'слова'
  return 'слов'
}

const isValid = computed(() => status.value.kind === 'valid')

// last-word phase: exactly one word short of the target length
const inLastWordPhase = computed(() => selected.value.length + 1 === targetLength.value)
// when in that phase, only these words keep the checksum valid — everything else is disabled
const validLastSet = computed<Set<string> | null>(() =>
  inLastWordPhase.value ? new Set(validLastWords(selected.value)) : null,
)
const lastWordSuggestions = shallowRef<string[] | null>(null)

function wordDisabled(w: string): boolean {
  if (selected.value.length >= targetLength.value) return true
  const set = validLastSet.value
  return set !== null && !set.has(w)
}

function addWord(w: string) {
  if (selected.value.length >= targetLength.value) return
  selected.value = [...selected.value, w]
}

function removeAt(i: number) {
  selected.value = selected.value.filter((_, idx) => idx !== i)
}

function clearAll() {
  selected.value = []
}

function suggestLastWords() {
  lastWordSuggestions.value = validLastWords(selected.value)
}

function fillRandomValid() {
  clearAll()
  selected.value = randomMnemonic(targetLength.value)
}

// --- derivation params ----------------------------------------------------

const btcType = ref<BtcAddressType>('segwit')
const accountIndex = ref(0)
const addressIndex = ref(0)

const sanitizeIndex = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0)
watch(accountIndex, (v) => { const s = sanitizeIndex(v); if (s !== v) accountIndex.value = s })
watch(addressIndex, (v) => { const s = sanitizeIndex(v); if (s !== v) addressIndex.value = s })

// --- balances -------------------------------------------------------------

const showSecrets = ref(false)
const autoFetch = ref(false)

const WARN_KEY = 'spp:hide-warning'
const showWarn = ref(typeof localStorage !== 'undefined' ? localStorage.getItem(WARN_KEY) !== '1' : true)
function dismissWarn() {
  showWarn.value = false
  try { localStorage.setItem(WARN_KEY, '1') } catch {}
}

// chains the user has switched OFF (persisted across reloads)
const DISABLED_KEY = 'spp:disabled-chains'
function loadDisabled(): Set<string> {
  try {
    const raw = localStorage.getItem(DISABLED_KEY)
    if (!raw) return new Set()
    const arr = JSON.parse(raw)
    return new Set(Array.isArray(arr) ? arr : [])
  } catch { return new Set() }
}
const disabledChains = ref<Set<string>>(loadDisabled())
watch(disabledChains, (s) => {
  try { localStorage.setItem(DISABLED_KEY, JSON.stringify([...s])) } catch {}
})

// derived account & addresses — computed automatically from the phrase + params
const account = computed<DerivedAccount | null>(() => {
  if (!isValid.value) return null
  try {
    return deriveAccount(selected.value, {
      btcType: btcType.value,
      account: accountIndex.value,
      index: addressIndex.value,
    })
  } catch { return null }
})
const chainAddr = computed<ChainAddresses | null>(() =>
  account.value ? { bitcoin: account.value.btc.address, ethereum: account.value.evm.address } : null,
)

const balances = ref<BalanceResult[] | null>(null)

const pendingCount = computed(() =>
  (balances.value ?? []).filter((b) => b.status === 'loading').length,
)
const loadingBalances = computed(() => pendingCount.value > 0)

// rebuild the row list whenever the addresses change; preserves the disabled flag
watch(chainAddr, (addr) => {
  lastWordSuggestions.value = null
  showSecrets.value = false
  if (!addr) { balances.value = null; return }
  balances.value = makeRows(addr).map((r) =>
    disabledChains.value.has(r.chain) ? { ...r, status: 'disabled' } : r,
  )
  if (autoFetch.value) void viewBalances()
}, { immediate: true })

// turning auto-fetch on with a valid phrase already entered should kick off a request
watch(autoFetch, (on) => { if (on) void viewBalances() })

async function viewBalances() {
  const list = balances.value
  const addr = chainAddr.value
  if (!list || !addr) return
  await Promise.all(list.map((row) => (row.status === 'idle' ? fetchOne(row, addr) : null)))
}

async function fetchOne(row: BalanceResult, addr: ChainAddresses) {
  // captured row identity is our race guard: if the array gets rebuilt or the
  // row gets toggled off, our `includes` check fails and we drop the result.
  row.status = 'loading'
  row.amount = null
  row.tokens = []
  row.active = null
  row.txCount = null
  row.error = undefined
  try {
    const d = await fetchChain(addr, row.chain)
    if (balances.value?.includes(row) && row.status === 'loading') {
      row.status = 'ok'
      row.amount = d.amount
      row.tokens = d.tokens
      row.active = d.active
      row.txCount = d.txCount
    }
  } catch (e) {
    if (balances.value?.includes(row) && row.status === 'loading') {
      row.status = 'error'
      row.error = e instanceof Error ? e.message : String(e)
    }
  }
}

function toggleChain(chain: string) {
  const next = new Set(disabledChains.value)
  if (next.has(chain)) next.delete(chain)
  else next.add(chain)
  disabledChains.value = next

  const list = balances.value
  if (!list) return
  const row = list.find((r) => r.chain === chain)
  if (!row) return
  if (next.has(chain)) {
    row.status = 'disabled'
    row.amount = null
    row.tokens = []
    row.active = null
    row.txCount = null
    row.error = undefined
  } else {
    // user just enabled it — fetch right away regardless of autoFetch
    row.status = 'idle'
    if (chainAddr.value) void fetchOne(row, chainAddr.value)
  }
}

function isInWordlist(w: string) {
  return wordSet.has(w)
}
</script>

<template>
  <div class="page">
    <header>
      <h1>🌱 Seed Phrase Playground</h1>
      <p class="lead">
        Соберите сид-фразу из стандартного списка BIP-39 (2048 слов). Кликайте любые
        слова — фраза проверяется на валидность (длина + контрольная сумма). Когда фраза
        валидна, можно посмотреть балансы соответствующего кошелька.
      </p>
      <p v-if="showWarn" class="warn">
        ⚠️ Не вводите сюда реальную сид-фразу от кошелька с деньгами. Инструмент
        образовательный: запросы балансов идут в публичные API.
        <button class="warn-x" title="скрыть" @click="dismissWarn">×</button>
      </p>
    </header>

    <section class="phrase">
      <div class="phrase-head">
        <h2>Ваша фраза ({{ selected.length }} / {{ targetLength }})</h2>
        <div class="phrase-actions">
          <div class="seg" role="group" aria-label="Длина фразы">
            <button
              v-for="l in VALID_LENGTHS"
              :key="l"
              class="seg-btn"
              :class="{ active: l === targetLength }"
              @click="setLength(l)"
            >{{ l }}</button>
          </div>
          <button @click="fillRandomValid">🎲 Сгенерировать ({{ targetLength }})</button>
          <button @click="clearAll" :disabled="!selected.length">Очистить</button>
        </div>
      </div>

      <div class="chips" :class="{ empty: !selected.length }">
        <template v-if="selected.length">
          <span v-for="(w, i) in selected" :key="i" class="chip">
            <span class="chip-idx">{{ i + 1 }}</span>
            <span class="chip-word" :class="{ unknown: !isInWordlist(w) }">{{ w }}</span>
            <button class="chip-x" title="убрать" @click="removeAt(i)">×</button>
          </span>
        </template>
        <span v-else class="placeholder">Пока пусто — выберите слова ниже</span>
      </div>

      <p class="status" :class="status.kind">{{ statusText }}</p>

      <p v-if="validLastSet" class="status incomplete">
        Последнее слово (#{{ selected.length + 1 }}): из 2048 слов валидную контрольную сумму
        дают только <b>{{ validLastSet.size }}</b> — остальные в списке ниже отключены.
      </p>

      <div class="phrase-actions">
        <button v-if="inLastWordPhase" @click="suggestLastWords">
          Показать варианты последнего слова
        </button>
        <button class="primary" :disabled="!isValid || loadingBalances" @click="viewBalances">
          {{ loadingBalances ? 'Загружаю балансы…' : 'Посмотреть балансы →' }}
        </button>
        <label class="auto-fetch" title="Автоматически обновлять балансы при любой смене фразы или параметров деривации">
          <input type="checkbox" v-model="autoFetch" />
          Автозапрос
        </label>
      </div>

      <div v-if="lastWordSuggestions" class="suggestions">
        <p>
          Подходящих последних слов: <b>{{ lastWordSuggestions.length }}</b>. Нажмите, чтобы
          добавить:
        </p>
        <div class="suggestion-list">
          <button v-for="w in lastWordSuggestions" :key="w" @click="addWord(w)">{{ w }}</button>
        </div>
      </div>
    </section>

    <section class="deriv">
      <details class="deriv-details">
        <summary>
          <span class="sum-title">Параметры деривации</span>
          <span class="muted small">{{ btcType }} · account {{ accountIndex }} · index {{ addressIndex }}</span>
        </summary>
        <p class="muted small">
          Из одной фразы получаются разные адреса в зависимости от пути BIP-32/44 и типа адреса.
        </p>
        <div class="deriv-row">
          <span class="deriv-label">Тип BTC-адреса:</span>
          <div class="seg" role="group">
            <button
              v-for="t in BTC_TYPES"
              :key="t.id"
              class="seg-btn"
              :class="{ active: t.id === btcType }"
              :title="`m/${t.purpose}'/0'/${accountIndex}'/0/${addressIndex} → ${t.example}`"
              @click="btcType = t.id"
            >{{ t.label }}</button>
          </div>
        </div>
        <div class="deriv-row">
          <label>Account: <input type="number" min="0" v-model.number="accountIndex" /></label>
          <label>Address index: <input type="number" min="0" v-model.number="addressIndex" /></label>
        </div>
      </details>
    </section>

    <section v-if="account" class="balances">
      <h2>Кошелёк и балансы</h2>

      <div class="addr-block">
        <div>
          <span class="addr-label">Bitcoin · {{ account.btc.type }}</span>
          <code class="small">{{ account.btc.path }}</code> →
          <code>{{ account.btc.address }}</code>
        </div>
        <div>
          <span class="addr-label">EVM</span>
          <code class="small">{{ account.evm.path }}</code> →
          <code>{{ account.evm.address }}</code>
        </div>
      </div>

      <details class="secrets" @toggle="showSecrets = ($event.target as HTMLDetailsElement).open">
        <summary>🔒 Показать приватные ключи и xpub</summary>
        <p class="warn">
          ⚠️ Приватный ключ = полный доступ к средствам. Никому его не показывайте и не
          вводите сюда реальную сид-фразу.
        </p>
        <template v-if="showSecrets">
          <div class="kv"><span>BTC private key (WIF)</span><code>{{ account.btc.privateKey }}</code></div>
          <div class="kv"><span>BTC account xpub <small>({{ account.btc.accountPath }})</small></span><code>{{ account.btc.xpub }}</code></div>
          <div class="kv"><span>EVM private key</span><code>{{ account.evm.privateKey }}</code></div>
          <div class="kv"><span>EVM account xpub <small>({{ account.evm.accountPath }})</small></span><code>{{ account.evm.xpub }}</code></div>
        </template>
      </details>

      <div v-if="balances && pendingCount" class="muted">Опрашиваю сети… осталось {{ pendingCount }}</div>

      <table v-if="balances" class="bal-table">
        <thead>
          <tr><th></th><th>Сеть</th><th>Адрес</th><th>Баланс</th><th>Активность</th></tr>
        </thead>
        <tbody>
          <tr v-for="b in balances" :key="b.chain" :class="{ 'has-balance': b.status === 'ok' && (Number(b.amount) > 0 || b.tokens.length), disabled: b.status === 'disabled' }">
            <td class="cb-cell">
              <input
                type="checkbox"
                :checked="b.status !== 'disabled'"
                :title="b.status === 'disabled' ? 'включить запрос' : 'не запрашивать'"
                @change="toggleChain(b.chain)"
              />
            </td>
            <td>{{ b.chain }}</td>
            <td><code class="small">{{ b.address }}</code></td>
            <td>
              <template v-if="b.status === 'ok'">
                <span :class="{ nonzero: Number(b.amount) > 0 }">{{ b.amount }} {{ b.symbol }}</span>
                <div v-for="t in b.tokens" :key="t.symbol" class="token nonzero">{{ t.amount }} {{ t.symbol }}</div>
              </template>
              <span v-else-if="b.status === 'loading'" class="muted">загрузка…</span>
              <span v-else-if="b.status === 'idle'" class="muted">не запрашивали</span>
              <span v-else-if="b.status === 'disabled'" class="muted">выключено</span>
              <span v-else class="muted" :title="b.error">— нет данных</span>
            </td>
            <td>
              <span v-if="b.status === 'loading'" class="muted">…</span>
              <span v-else-if="b.active === true" class="badge active" :title="b.txCount != null ? `транзакций: ${b.txCount}` : ''">
                ● активен{{ b.txCount ? ` (${b.txCount} tx)` : '' }}
              </span>
              <span v-else-if="b.active === false" class="badge empty">○ не использовался</span>
              <span v-else class="muted">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="picker">
      <div class="picker-head">
        <h2>Список слов BIP-39</h2>
        <input v-model="search" type="search" placeholder="фильтр по началу слова…" />
        <span class="muted">{{ filtered.length }} / {{ WORDLIST.length }}</span>
      </div>
      <div class="grid">
        <button
          v-for="w in filtered"
          :key="w"
          class="wbtn"
          :class="{ 'last-ok': validLastSet && validLastSet.has(w) }"
          :disabled="wordDisabled(w)"
          @click="addWord(w)"
        >
          {{ w }}
        </button>
      </div>
    </section>
  </div>
</template>
