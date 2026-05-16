import { wordlist } from '@scure/bip39/wordlists/english'
import { validateMnemonic, mnemonicToSeedSync, entropyToMnemonic } from '@scure/bip39'

export const WORDLIST: readonly string[] = wordlist
export const VALID_LENGTHS = [12, 15, 18, 21, 24] as const
export type PhraseLength = (typeof VALID_LENGTHS)[number]

export type LengthCheck =
  | { kind: 'incomplete'; need: number }   // not yet at the target length
  | { kind: 'valid' }                       // target length AND checksum ok
  | { kind: 'bad-checksum' }                // target length but checksum fails
  | { kind: 'too-long' }

/** Validate a list of words (already known to be in the wordlist) against a chosen length. */
export function checkPhrase(words: string[], target: PhraseLength): LengthCheck {
  const n = words.length
  if (n > target) return { kind: 'too-long' }
  if (n < target) return { kind: 'incomplete', need: target - n }
  return isValidMnemonic(words) ? { kind: 'valid' } : { kind: 'bad-checksum' }
}

/** Generate a fresh, checksum-valid mnemonic of the requested word count. */
export function randomMnemonic(length: PhraseLength): string[] {
  const entBytes = (length * 4) / 3 // 12→16, 15→20, 18→24, 21→28, 24→32
  const entropy = crypto.getRandomValues(new Uint8Array(entBytes))
  return entropyToMnemonic(entropy, wordlist).split(' ')
}

export function isValidMnemonic(words: string[]): boolean {
  try {
    return validateMnemonic(words.join(' '), wordlist)
  } catch {
    return false
  }
}

export function seedFromWords(words: string[]): Uint8Array {
  return mnemonicToSeedSync(words.join(' '))
}

/**
 * Given the first (N-1) words of a would-be valid phrase, return every word
 * from the wordlist that produces a valid checksum as the last word.
 */
export function validLastWords(prefix: string[]): string[] {
  const targetLen = VALID_LENGTHS.find((l) => l === prefix.length + 1)
  if (!targetLen) return []
  const out: string[] = []
  for (const w of wordlist) {
    if (isValidMnemonic([...prefix, w])) out.push(w)
  }
  return out
}
