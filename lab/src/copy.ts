// All words the lab page shows, in one place so they can be reviewed and replaced. DRAFT: the wording is a
// placeholder until the final copy and legal review. It names no wallet, venue, token name or ticker, makes no audit
// or partnership claim and gives no buying instructions.
import type { HolderState } from './wallet.ts'

export const DRAFT = '[Draft wording, pending the final copy and legal review]'
export const TOKEN = 'the holder token [name pending]'
// The public website's origin, for the links to its token and privacy pages. Empty until the site's address is
// decided: the links then show as pending markers, never as a guessed URL.
export const SITE_ORIGIN = ''

// The homepage line, word for word (a test compares it with the homepage's description).
export const HOMEPAGE_LINE = 'A wallet knows what your agent holds. It doesn\'t know what your agent owes. TENORLOCK is building the commitment layer for the agent economy.'

export const INTRO = {
  title: 'Scenario lab',
  link: HOMEPAGE_LINE,
  labLine: 'This lab lets you test that idea on numbers you type: does a payment fit, and when would a plan stop fitting?',
  lede: 'Try what-if questions on numbers you type. The simulator runs in this browser: the numbers you type are not sent anywhere.',
  free: 'The simulator is free and needs no wallet, account or sign-in.'
}

export const SIMULATOR = {
  heading: 'Free simulator',
  notice: 'Hypothetical example. Computed in this browser from the numbers you type. It is not a record, an assessment or advice.',
  balance: 'Balance', reserve: 'Reserve you want to keep', rows: 'Upcoming payments',
  amount: 'Amount', due: 'Due date', kind: 'Type', promise: 'Promise', debt: 'Debt',
  add: 'Add a payment', remove: 'Remove', planned: 'Planned payment (what if)', fall: 'Balance fall (what if), in percent',
  result: 'Result', figure: 'Figure', without: 'Without the what-if', withWhatIf: 'With the what-if', difference: 'Difference',
  available: 'Available', remaining: 'Left after payments (and the planned payment, if any)', obligations: 'Payments counted',
  noPlannedIncluded: 'no planned payment included',
  explain: {
    reserve: 'Money you want to keep untouched. It is set aside before anything counts as available.',
    kind: 'Promise: something you have committed to pay. Debt: money owed under a loan or credit. Both count the same in this arithmetic; the type is a label for you.',
    planned: 'A new payment you are thinking of making now.',
    fall: 'A what-if drop in your balance, in percent.'
  },
  example: 'Try an example',
  exampleConfirm: 'Replace what you typed with the example numbers?',
  exampleDone: 'Example numbers filled in, with due dates counted from today.',
  fits: 'The planned payment fits.', short: 'The planned payment does not fit.', none: 'No planned payment entered.',
  invalid: 'Check the highlighted field.',
  noReserve: 'Enter 0 if you keep no reserve.'
}

// Amount problems, in the lab's own words (the engine's codes, never an asset name).
export const AMOUNT_TEXT: Record<string, string> = {
  excess_precision: 'Use at most 6 decimal places.',
  signed_amount: 'Enter the amount without a sign.',
  exponent_not_allowed: 'Write the amount in full, without an exponent.',
  ambiguous_separator: 'Use digits and one dot only, without thousands separators.',
  invalid_amount: 'Enter an amount such as 1250 or 1250.50.',
  amount_out_of_range: 'Enter a smaller amount.',
  zero: 'Enter an amount above zero.'
}

// The first line of a CSV export and the notice of a JSON export.
export const EXPORT_NOTICE = 'Hypothetical. Computed in this browser from numbers you typed. It is not a record, an assessment or advice.'

export const HOLDER = {
  heading: 'Holder features',
  lede: 'Holders can see when a plan stops fitting, how large a fall it survives, a chart of the balance over time, a scenario comparison and a due-date timeline, plus an export.',
  token: `The holder features are for holders of ${TOKEN}.`,
  summary: ['Checking asks for one signature of a plain-text message. It moves nothing.',
    'Your wallet address is sent to TENORLOCK\'s lab server and to a blockchain data provider.'],
  detailsLabel: 'How checking works, privacy and what holding means',
  detailsHint: 'The full privacy note and what holding means are under "How checking works, privacy and what holding means" below.',
  how: 'Checking takes one signature of a plain-text message in your browser wallet. It is not a transaction, moves nothing and needs no network fee.',
  safety: 'Signing grants no permission to spend or move anything. TENORLOCK never asks for your recovery phrase or private key.',
  links: [{label: 'Risks and terms', path: '/token', pending: '[Token and risk disclosure pending legal review]'},
    {label: 'Token identification', path: '/token', pending: '[Contract identification pending]'},
    {label: 'Privacy', path: '/privacy', pending: '[Privacy page link pending]'}],
  placeholders: ['[How holders get the token: wording pending]'],
  notBenefit: 'Holding gives no share, profit, vote or special treatment, and changes no figure.',
  identity: 'Token: network [fact pending: network and chain ID], contract [fact pending: address]. [legal review pending]',
  finality: 'Holdings are read at the chain’s latest finalized block. A recent transfer counts only once it is finalized, which can take a while.',
  privacy: `To check a holding, your wallet address is sent to TENORLOCK's lab server, which prepares the message you sign, and after you sign, to [fact pending: provider name], the blockchain data provider that reads the balance. TENORLOCK keeps a keyed code made from the address, not the address itself, and an hourly cleanup deletes it from the third day after the check. Details: [privacy page link].`,
  cookie: 'A successful check sets one strictly necessary cookie for at most a day. It carries the keyed code, never your address, and unlocks these features in this browser and nothing else.',
  start: 'Check my holding',
  checking: 'Checking whether the holder check is available…',
  human: 'Running a quick human check…',
  looking: 'Looking for a browser wallet…',
  noWallet: 'No browser wallet was found in this browser. The free simulator above works without one.',
  pick: 'Several wallets are installed. Choose the one to use:',
  connecting: 'Waiting for your wallet to share an account…',
  signing: 'Your wallet shows a plain-text message to sign. Read it: it names this site and is not a transaction.',
  account: 'Account',
  signOut: 'Sign out',
  signedOut: 'Signed out. The holder features are locked again in this browser.',
  signOutFailed: 'Could not sign out, try again.',
  unlocked: 'Holder features are unlocked in this browser for up to a day. An open page can keep the holder views it has loaded until it is reloaded.',
  tryAgain: 'Try again',
  notReady: 'The human check could not run here, so no wallet was asked anything. Please try again later.'
}

export const STATE_TEXT: Record<HolderState, string> = {
  holder: HOLDER.unlocked,
  below_threshold: `This account holds less than the required amount of ${TOKEN} at the latest finalized block. A recent transfer counts only once it is finalized.`,
  could_not_check: 'We could not check the holding right now. This says nothing about your balance. Please try again later.',
  limit: 'Too many passes for this account today (UTC). Please try again tomorrow.',
  rate_limited: 'Too many checks from this connection in the last minute. Nothing was unlocked. Please wait a minute and try again.',
  unlock_off: 'Holder features are switched off at the moment. The free simulator still works.',
  expired: 'The sign-in message expired before it was used. Nothing was unlocked. Please start again.',
  replayed: 'That sign-in message was already used. Nothing was unlocked. Please start again.',
  invalid_signature: 'The signature did not come from the account named in the message. Nothing was unlocked. Check which account your wallet uses and try again.',
  invalid_message: 'The lab did not accept the sign-in message. Nothing was unlocked. Please start again.',
  turnstile_failed: 'The human check did not pass. Please try again.',
  unavailable: 'The holder check is not available right now. The free simulator still works.',
  not_ready: HOLDER.notReady,
  no_wallet: HOLDER.noWallet,
  rejected: 'You declined in your wallet. Nothing was signed or shared.',
  rejected_signature: 'You declined to sign. Nothing was signed; your account address was already sent to prepare the message.',
  account_changed: 'Your wallet switched accounts during the check. Nothing was unlocked. Please start again with the account you want to use.',
  no_account: 'Your wallet did not share an account.',
  wallet_error: 'Your wallet reported an error or gave an unexpected answer. Nothing was unlocked.',
  network_error: 'The check could not reach the lab. Nothing was unlocked. Please check your connection and try again.',
  bad_reply: 'The lab gave an unexpected answer before anything was signed. Please try again later.',
  not_accepted: 'The lab could not accept the signature. Nothing was unlocked. Please start again.',
  switched_signed_out: 'Your wallet switched accounts, so the lab signed you out in this browser. Check again with the account you want to use.'
}

export const PREMIUM = {
  heading: 'Unlocked: your plan over time',
  compare: 'Comparison of scenarios',
  timeline: 'When your plan stops fitting',
  loading: 'Loading the holder features…',
  failed: 'The holder features could not be loaded. Your pass may have expired: check your holding again.',
  needInput: 'Fill in the simulator above to see the comparison and timeline.'
}

// The locked-state sample (a static image made at build time from the holder view on sample numbers).
export const SAMPLE = {
  label: 'Sample: what holders see, on sample numbers. Not your numbers. Example dates.',
  title: 'Sample of the holder view: balance over time',
  rowsHeading: 'Last payments'
}

export const FOOTER = 'TENORLOCK scenario lab. Draft for internal review. Figures are hypothetical arithmetic, not advice.'
