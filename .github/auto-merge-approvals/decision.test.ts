import { describe, expect, it } from 'vitest'
import { checksState } from './checks'
import { botApprovedHead, refusal, workflowRefusal, type Decision, type PullRequest, type Review } from './decision'

const repository = 'owner/repo'
const head = 'a'.repeat(40)
const older = 'b'.repeat(40)
const afterLabel = '2026-11-06T11:00:00Z'
const beforeLabel = '2026-11-06T09:00:00Z'

const pull: PullRequest = {
  number: 1,
  state: 'open',
  draft: false,
  user: { login: 'author' },
  labels: [{ name: 'auto-merge-approvals' }],
  head: { sha: head, ref: 'topic', repo: { full_name: repository } },
  base: { ref: 'main' },
  changed_files: 1,
}
const review = (over: Partial<Review> & { login?: string } = {}): Review => ({
  user: { login: over.login ?? 'coderabbitai[bot]' },
  state: 'APPROVED',
  commit_id: head,
  submitted_at: afterLabel,
  ...over,
})
const decide = (over: Partial<Decision> = {}) =>
  refusal({ repository, pull, reviews: [review()], files: [{ filename: 'src/index.ts' }], checks: { state: 'green', names: [] }, reviewBotFinished: true, ...over })

describe('refusal', () => {
  it('merges on an approval from the review bot', () => {
    expect(decide()).toBeNull()
  })

  it('merges on an approval of the head from the review bot that came before the label', () => {
    expect(decide({ reviews: [review({ submitted_at: beforeLabel })] })).toBeNull()
  })

  it('refuses the review bot approving before the label while its check on the head has not finished', () => {
    expect(decide({ reviews: [review({ submitted_at: beforeLabel })], reviewBotFinished: false })).toContain('no approval of')
  })

  it('merges on the review bot approving before the label after its own change request on the head', () => {
    const reviews = [review({ state: 'CHANGES_REQUESTED', submitted_at: beforeLabel }), review({ submitted_at: beforeLabel })]
    expect(decide({ reviews })).toBeNull()
  })

  it('merges on an approval of the head from any account, before or after the label', () => {
    for (const submitted_at of [beforeLabel, afterLabel]) expect(decide({ reviews: [review({ login: 'person', submitted_at })] })).toBeNull()
  })

  it('merges on an approval of the head from the review app, which holds no role', () => {
    const app = review({ login: 'protobase-pr-review[bot]', submitted_at: beforeLabel })
    expect(decide({ reviews: [app], reviewBotFinished: false })).toBeNull()
    expect(decide({ reviews: [{ ...app, submitted_at: afterLabel }], reviewBotFinished: false })).toBeNull()
  })

  it('refuses an approval of an older head', () => {
    expect(decide({ reviews: [review({ commit_id: older })] })).toContain('no approval of')
    expect(decide({ reviews: [review({ login: 'person', commit_id: older })] })).toContain('no approval of')
  })

  it('refuses an approval that was dismissed', () => {
    expect(decide({ reviews: [review({ state: 'DISMISSED' })] })).toContain('no approval of')
    expect(decide({ reviews: [review({ login: 'person', state: 'DISMISSED' })] })).toContain('no approval of')
  })

  it('refuses an approval its reviewer later took back on the head with a dismissal', () => {
    const reviews = [review({ login: 'person', submitted_at: beforeLabel }), review({ login: 'person', state: 'DISMISSED' })]
    expect(decide({ reviews })).toContain('no approval of')
  })

  it('refuses an approval its reviewer later followed with a change request on the head', () => {
    const reviews = [review({ login: 'person', submitted_at: beforeLabel }), review({ login: 'person', state: 'CHANGES_REQUESTED' })]
    expect(decide({ reviews })).toContain('changes are requested by person')
  })

  it('keeps an approval that only a comment followed', () => {
    expect(decide({ reviews: [review({ login: 'person' }), review({ login: 'person', state: 'COMMENTED' })] })).toBeNull()
  })

  it('refuses an approval from a deleted account', () => {
    expect(decide({ reviews: [{ ...review(), user: null }] })).toContain('no approval of')
  })

  it('refuses a red check', () => {
    expect(decide({ checks: { state: 'red', names: ['ci'] } })).toContain('did not pass: ci')
  })

  it('refuses a running check', () => {
    expect(decide({ checks: { state: 'pending', names: ['ci'] } })).toContain('still run: ci')
  })

  it('refuses a fork, and a fork that was deleted', () => {
    const fork = { ...pull, head: { ...pull.head, repo: { full_name: 'someone/repo' } } }
    const deleted = { ...pull, head: { ...pull.head, repo: null } }
    expect(decide({ pull: fork })).toContain('not in owner/repo')
    expect(decide({ pull: deleted })).toContain('not in owner/repo')
  })

  it('refuses the do-not-merge label', () => {
    expect(decide({ pull: { ...pull, labels: [...pull.labels, { name: 'do-not-merge' }] } })).toContain('do-not-merge')
  })

  it('refuses without the label', () => {
    expect(decide({ pull: { ...pull, labels: [] } })).toContain('no auto-merge-approvals label')
  })

  it('refuses a change to a workflow file', () => {
    expect(decide({ files: [{ filename: 'src/index.ts' }, { filename: '.github/workflows/ci.yml' }], pull: { ...pull, changed_files: 2 } })).toBe(workflowRefusal)
  })

  it('merges a change to a file outside the workflow folder', () => {
    expect(decide({ files: [{ filename: '.github/dependabot.yml' }, { filename: 'docs/.github/workflows/ci.yml' }], pull: { ...pull, changed_files: 2 } })).toBeNull()
  })

  it('refuses a workflow file that is only renamed or deleted', () => {
    expect(decide({ files: [{ filename: 'old/ci.yml', previous_filename: '.github/workflows/ci.yml' }] })).toBe(workflowRefusal)
    expect(decide({ files: [{ filename: '.github/workflows/ci.yml' }] })).toBe(workflowRefusal)
  })

  it('refuses when GitHub lists fewer files than the pull request changes', () => {
    expect(decide({ pull: { ...pull, changed_files: 3001 } })).toContain('only 1 of its 3001')
  })

  it('refuses a draft and a closed pull request', () => {
    expect(decide({ pull: { ...pull, draft: true } })).toContain('open, ready')
    expect(decide({ pull: { ...pull, state: 'closed' } })).toContain('open, ready')
  })

  it('refuses a later change request from any account', () => {
    const reviews = [review(), review({ login: 'passer-by', state: 'CHANGES_REQUESTED' })]
    expect(decide({ reviews })).toContain('passer-by')
  })

  it('refuses a change request that only a comment followed', () => {
    const reviews = [review(), review({ login: 'passer-by', state: 'CHANGES_REQUESTED' }), review({ login: 'passer-by', state: 'COMMENTED' })]
    expect(decide({ reviews })).toContain('passer-by')
  })

  it('merges once that account approves or the change request is dismissed', () => {
    const asked = review({ login: 'person', state: 'CHANGES_REQUESTED' })
    expect(decide({ reviews: [review(), asked, review({ login: 'person' })] })).toBeNull()
    expect(decide({ reviews: [review(), review({ login: 'person', state: 'DISMISSED' })] })).toBeNull()
  })

  it('leaves a change request on an older head to the review of the current one', () => {
    expect(decide({ reviews: [review({ commit_id: older, state: 'CHANGES_REQUESTED' }), review()] })).toBeNull()
  })

  it('refuses the bot approving a head its check has not finished, as its approve command can', () => {
    expect(decide({ reviewBotFinished: false })).toContain('no approval of')
  })

  it('merges on the bot approving after its own change request on the head', () => {
    expect(decide({ reviews: [review({ state: 'CHANGES_REQUESTED' }), review()] })).toBeNull()
  })

  it('refuses the bot approving after its own change request while its check on the head has not finished', () => {
    expect(decide({ reviews: [review({ state: 'CHANGES_REQUESTED' }), review()], reviewBotFinished: false })).toContain('no approval of')
  })

  it('merges on the bot approving after its own change request, on the real reviews of a pull request', () => {
    // PrototeamHQ/protobase#411's reviews, cut to the fields the decision reads.
    const sha = '40103bee'.padEnd(40, '0')
    const at = (login: string, state: string, submitted_at: string) => ({ user: { login }, state, commit_id: sha, submitted_at })
    const reviews = [
      at('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-11-16T17:56:26Z'),
      at('mitchellderijcke', 'COMMENTED', '2026-11-16T18:16:21Z'),
      at('mitchellderijcke', 'COMMENTED', '2026-11-16T18:50:25Z'),
      at('coderabbitai[bot]', 'COMMENTED', '2026-11-16T18:51:20Z'),
      at('coderabbitai[bot]', 'APPROVED', '2026-11-16T18:51:26Z'),
    ]
    expect(decide({ pull: { ...pull, user: { login: 'mitchellderijcke' }, head: { ...pull.head, sha } }, reviews })).toBeNull()
  })

  it('merges on the bot approving after its own change request and a reply, on the real reviews of a pull request', () => {
    // protobase-community/erp#64's reviews, cut to the fields the decision reads.
    const sha = 'c8bd54a'.padEnd(40, '0')
    const at = (login: string, state: string, submitted_at: string) => ({ user: { login }, state, commit_id: sha, submitted_at })
    const reviews = [
      at('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-12-06T05:03:53Z'),
      at('mitchellderijcke', 'COMMENTED', '2026-12-06T05:04:50Z'),
      at('coderabbitai[bot]', 'COMMENTED', '2026-12-06T05:05:47Z'),
      at('coderabbitai[bot]', 'APPROVED', '2026-12-06T05:05:53Z'),
    ]
    expect(decide({ pull: { ...pull, user: { login: 'mitchellderijcke' }, head: { ...pull.head, sha } }, reviews })).toBeNull()
  })

  it('merges on the review bot approving the head before the label, on the real reviews of a pull request', () => {
    // PrototeamHQ/protobase#522's reviews, labelled at 2026-11-22T10:11:03Z, cut to the fields the decision reads.
    const sha = '4725eb1a'.padEnd(40, '0')
    const at = (state: string, submitted_at: string) => ({ user: { login: 'coderabbitai[bot]' }, state, commit_id: sha, submitted_at })
    const reviews = [at('COMMENTED', '2026-11-22T10:10:26Z'), at('APPROVED', '2026-11-22T10:10:32Z')]
    expect(decide({ pull: { ...pull, head: { ...pull.head, sha } }, reviews })).toBeNull()
  })

  it('takes another approval in those two cases', () => {
    const reviews = [review({ state: 'CHANGES_REQUESTED' }), review(), review({ login: 'person' })]
    expect(decide({ reviews, reviewBotFinished: false })).toBeNull()
  })

  it('merges an approval that came first once CI is green', () => {
    const running = checksState([], [], [{ context: 'ci', state: 'pending' }], 9)
    const passed = checksState([], [], [{ context: 'ci', state: 'success' }], 9)
    expect(decide({ checks: running })).toContain('still run: ci')
    expect(decide({ checks: passed })).toBeNull()
  })
})

describe('botApprovedHead', () => {
  it('takes an approval of the head by the review bot, before or after the label', () => {
    expect(botApprovedHead([review()], head)).toBe(true)
    expect(botApprovedHead([review({ submitted_at: beforeLabel })], head)).toBe(true)
  })

  it('refuses an approval of an earlier head, by someone else, or none', () => {
    expect(botApprovedHead([review({ commit_id: older })], head)).toBe(false)
    expect(botApprovedHead([review({ login: 'person' })], head)).toBe(false)
    expect(botApprovedHead([review({ state: 'COMMENTED' })], head)).toBe(false)
    expect(botApprovedHead([], head)).toBe(false)
  })
})
