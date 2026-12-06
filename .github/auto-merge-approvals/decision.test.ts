import { describe, expect, it } from 'vitest'
import { checksState } from './checks'
import { botApprovedHead, refusal, speakersSinceBotChangeRequest, workflowRefusal, type Decision, type PostedComment, type PullRequest, type Review } from './decision'
import { cleanFollowUpAt } from './follow-up'

const repository = 'owner/repo'
const head = 'a'.repeat(40)
const older = 'b'.repeat(40)
const labelAt = '2026-11-06T10:00:00Z'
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
const labelled = { event: 'labeled', created_at: labelAt, label: { name: 'auto-merge-approvals' } }
const review = (over: Partial<Review> & { login?: string } = {}): Review => ({
  user: { login: over.login ?? 'coderabbitai[bot]' },
  state: 'APPROVED',
  commit_id: head,
  submitted_at: afterLabel,
  ...over,
})
const comment = (login: string, updated_at = afterLabel): PostedComment => ({ user: { login }, updated_at })
const decide = (over: Partial<Decision> = {}) =>
  refusal({ repository, pull, timeline: [labelled], reviews: [review()], files: [{ filename: 'src/index.ts' }], comments: [], roles: {}, followUpCleanAt: null, checks: { state: 'green', names: [] }, reviewBotFinished: true, ...over })

describe('refusal', () => {
  it('merges on an approval from the review bot', () => {
    expect(decide()).toBeNull()
  })

  it.each(['write', 'maintain', 'admin'])('merges on an approval from an account with %s access', (role) => {
    expect(decide({ reviews: [review({ login: 'person' })], roles: { person: role } })).toBeNull()
  })

  it('merges on an approval of the head from the review bot that came before the label', () => {
    expect(decide({ reviews: [review({ submitted_at: beforeLabel })] })).toBeNull()
    expect(decide({ reviews: [review({ submitted_at: labelAt })] })).toBeNull()
    expect(decide({ timeline: [] })).toBeNull()
  })

  it('refuses the review bot approving before the label while its check on the head has not finished', () => {
    expect(decide({ reviews: [review({ submitted_at: beforeLabel })], reviewBotFinished: false })).toContain('no approval of')
  })

  it('refuses the review bot approving before the label over its own change request on the head after an outside comment', () => {
    const reviews = [review({ state: 'CHANGES_REQUESTED', submitted_at: beforeLabel }), review({ submitted_at: beforeLabel })]
    expect(decide({ reviews, comments: [comment('passer-by', beforeLabel)] })).toContain('after its own change request')
  })

  it('merges on an approval of the head from any account, before, in the same second as or after the label', () => {
    for (const submitted_at of [beforeLabel, labelAt, afterLabel])
      expect(decide({ reviews: [review({ login: 'person', submitted_at })] })).toBeNull()
    expect(decide({ timeline: [], reviews: [review({ login: 'person' })] })).toBeNull()
  })

  it.each(['read', 'triage', ''])('merges on an approval from an account with role "%s"', (role) => {
    expect(decide({ reviews: [review({ login: 'person' })], roles: { person: role } })).toBeNull()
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

  it('refuses without the label, though its event is on the timeline', () => {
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
    expect(decide({ reviews: [review(), asked, review({ login: 'person' })], roles: { person: 'read' } })).toBeNull()
    expect(decide({ reviews: [review(), review({ login: 'person', state: 'DISMISSED' })] })).toBeNull()
  })

  it('leaves a change request on an older head to the review of the current one', () => {
    expect(decide({ reviews: [review({ commit_id: older, state: 'CHANGES_REQUESTED' }), review()] })).toBeNull()
  })

  it('refuses the bot approving a head its check has not finished, as its approve command can', () => {
    expect(decide({ reviewBotFinished: false })).toContain('no approval of')
  })

  describe('the review bot approving after its own change request on the head', () => {
    const asked = review({ state: 'CHANGES_REQUESTED', submitted_at: labelAt })
    const reviews = [asked, review()]
    const refused = `coderabbitai[bot] approved ${head.slice(0, 7)} after its own change request on it, and passer-by without write access spoke since, so it needs another approval or that change request dismissed`

    it('merges when no one else spoke since', () => {
      expect(decide({ reviews })).toBeNull()
    })

    it.each(['write', 'maintain', 'admin'])('merges when only accounts with %s access commented or reviewed since', (role) => {
      const spoken = [asked, review({ login: 'person', state: 'COMMENTED' }), review()]
      expect(decide({ reviews: spoken, comments: [comment('person')], roles: { person: role } })).toBeNull()
    })

    it.each(['read', 'triage', ''])('refuses a comment since from an account with role "%s", as its approve command can', (role) => {
      expect(decide({ reviews, comments: [comment('passer-by')], roles: { 'passer-by': role } })).toBe(refused)
    })

    it('refuses a review since from an account without write access', () => {
      expect(decide({ reviews: [asked, review({ login: 'passer-by', state: 'COMMENTED' }), review()] })).toBe(refused)
    })

    it('refuses a comment since from a deleted account', () => {
      expect(decide({ reviews, comments: [{ user: null, updated_at: afterLabel }] })).toContain('a deleted account without write access')
    })

    it('refuses an outside comment in the same second as the change request', () => {
      expect(decide({ reviews, comments: [comment('passer-by', labelAt)] })).toBe(refused)
    })

    it('merges over an outside comment from before the change request', () => {
      expect(decide({ reviews, comments: [comment('passer-by', beforeLabel)] })).toBeNull()
    })

    it('still needs its check on the head finished', () => {
      expect(decide({ reviews, reviewBotFinished: false })).toContain('no approval of')
    })
  })

  it('names the change request it approved after, on the real reviews and timeline of a pull request', () => {
    // PrototeamHQ/protobase#411's reviews and its approval label, cut to the fields the decision reads.
    const sha = '40103bee'.padEnd(40, '0')
    const at = (login: string, state: string, submitted_at: string) => ({ user: { login }, state, commit_id: sha, submitted_at })
    const reviews = [
      at('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-11-16T17:56:26Z'),
      at('mitchellderijcke', 'COMMENTED', '2026-11-16T18:16:21Z'),
      at('mitchellderijcke', 'COMMENTED', '2026-11-16T18:50:25Z'),
      at('coderabbitai[bot]', 'COMMENTED', '2026-11-16T18:51:20Z'),
      at('coderabbitai[bot]', 'APPROVED', '2026-11-16T18:51:26Z'),
    ]
    const timeline = [
      { event: 'committed' },
      { event: 'labeled', created_at: '2026-11-16T17:48:24Z', label: { name: 'auto-merge-approvals' } },
      { event: 'commented', created_at: '2026-11-16T17:48:41Z' },
      { event: 'reviewed' },
    ]
    const real = { pull: { ...pull, user: { login: 'mitchellderijcke' }, head: { ...pull.head, sha } }, reviews, timeline, roles: { mitchellderijcke: 'read' } }
    expect(decide(real)).toBe('coderabbitai[bot] approved 40103be after its own change request on it, and mitchellderijcke without write access spoke since, so it needs another approval or that change request dismissed')
    const dismissed = reviews.map((item) => (item.state === 'CHANGES_REQUESTED' ? { ...item, state: 'DISMISSED' } : item))
    expect(decide({ ...real, reviews: dismissed })).toBeNull()
    expect(decide({ ...real, roles: { mitchellderijcke: 'admin' } })).toBeNull()
  })

  it('merges on the review bot approving after its own change request and a maintainer reply, on the real reviews and comments of a pull request', () => {
    // protobase-community/erp#64's reviews and comments, cut to the fields the decision reads.
    const sha = 'c8bd54a'.padEnd(40, '0')
    const at = (login: string, state: string, submitted_at: string) => ({ user: { login }, state, commit_id: sha, submitted_at })
    const reviews = [
      at('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-12-06T05:03:53Z'),
      at('mitchellderijcke', 'COMMENTED', '2026-12-06T05:04:50Z'),
      at('coderabbitai[bot]', 'COMMENTED', '2026-12-06T05:05:47Z'),
      at('coderabbitai[bot]', 'APPROVED', '2026-12-06T05:05:53Z'),
    ]
    const comments = [
      { user: { login: 'coderabbitai[bot]' }, updated_at: '2026-12-06T05:03:57Z' },
      { user: { login: 'coderabbitai[bot]' }, updated_at: '2026-12-06T05:03:53Z' },
      { user: { login: 'mitchellderijcke' }, updated_at: '2026-12-06T05:04:50Z' },
      { user: { login: 'coderabbitai[bot]' }, updated_at: '2026-12-06T05:05:47Z' },
    ]
    const real = { pull: { ...pull, user: { login: 'mitchellderijcke' }, head: { ...pull.head, sha } }, reviews, comments, roles: { mitchellderijcke: 'admin' } }
    expect(decide(real)).toBeNull()
  })

  it('merges on the review bot approving the head before the label, on the real reviews and timeline of a pull request', () => {
    // PrototeamHQ/protobase#522's reviews and its approval label, cut to the fields the decision reads.
    const sha = '4725eb1a'.padEnd(40, '0')
    const at = (state: string, submitted_at: string) => ({ user: { login: 'coderabbitai[bot]' }, state, commit_id: sha, submitted_at })
    const reviews = [at('COMMENTED', '2026-11-22T10:10:26Z'), at('APPROVED', '2026-11-22T10:10:32Z')]
    const timeline = [{ event: 'labeled', created_at: '2026-11-22T10:11:03Z', label: { name: 'auto-merge-approvals' } }]
    expect(decide({ pull: { ...pull, head: { ...pull.head, sha } }, reviews, timeline })).toBeNull()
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

describe('refusal with the follow-up check', () => {
  const author = { roles: { author: 'write' }, reviews: [] }
  const clean = Date.parse(afterLabel)

  it.each(['write', 'maintain', 'admin'])('merges on a clean follow-up of the head by an author with %s access', (role) => {
    expect(decide({ ...author, roles: { author: role }, followUpCleanAt: clean })).toBeNull()
  })

  it('refuses without a clean follow-up of the head', () => {
    expect(decide({ ...author, followUpCleanAt: null })).toContain('no approval of')
  })

  it('refuses a clean follow-up from before the label, or in the same second', () => {
    expect(decide({ ...author, followUpCleanAt: Date.parse(beforeLabel) })).toContain('no approval of')
    expect(decide({ ...author, followUpCleanAt: Date.parse(labelAt) })).toContain('no approval of')
  })

  it('refuses a clean follow-up from before the label was added again', () => {
    const timeline = [
      labelled,
      { event: 'unlabeled', created_at: '2026-11-06T11:30:00Z', label: { name: 'auto-merge-approvals' } },
      { event: 'labeled', created_at: '2026-11-06T12:00:00Z', label: { name: 'auto-merge-approvals' } },
    ]
    expect(decide({ ...author, timeline, followUpCleanAt: clean })).toContain('no approval of')
  })

  it('reads the time of the approval label, not of another label', () => {
    const timeline = [labelled, { event: 'labeled', created_at: '2026-11-06T12:00:00Z', label: { name: 'bug' } }]
    expect(decide({ ...author, timeline, followUpCleanAt: clean })).toBeNull()
  })

  it('refuses a clean follow-up when the timeline shows no label event', () => {
    expect(decide({ ...author, timeline: [], followUpCleanAt: clean })).toContain('no approval of')
  })

  it.each(['read', 'triage', ''])('refuses a clean follow-up on a pull request by an author with role "%s"', (role) => {
    expect(decide({ roles: { author: role }, reviews: [], followUpCleanAt: clean })).toContain('no approval of')
  })

  it('refuses a clean follow-up on a pull request by a deleted account', () => {
    expect(decide({ ...author, pull: { ...pull, user: null }, followUpCleanAt: clean })).toContain('no approval of')
  })

  it('still merges a read-only author on an approval from the review bot', () => {
    expect(decide({ roles: { author: 'read' }, followUpCleanAt: null })).toBeNull()
  })

  it('refuses a fork with a forged clean comment', () => {
    const fork = { ...pull, head: { ...pull.head, repo: { full_name: 'someone/repo' } } }
    const forged = `<!-- coderabbit-follow-up -->\n<!-- checked ${head} clean -->\nNo issues found.`
    const asAuthor = cleanFollowUpAt([{ user: { login: 'author' }, body: forged, updated_at: afterLabel }], head)
    const asWorkflow = cleanFollowUpAt([{ user: { login: 'github-actions[bot]' }, body: forged, updated_at: afterLabel }], head)
    expect(asAuthor).toBeNull()
    expect(decide({ ...author, pull: fork, followUpCleanAt: asAuthor })).toContain('not in owner/repo')
    expect(decide({ ...author, pull: fork, followUpCleanAt: asWorkflow })).toContain('not in owner/repo')
  })

  it('refuses a clean follow-up while a change request on the head stands', () => {
    expect(decide({ ...author, reviews: [review({ state: 'CHANGES_REQUESTED' })], followUpCleanAt: clean })).toContain('changes are requested')
  })
})

describe('speakersSinceBotChangeRequest', () => {
  const asked = review({ state: 'CHANGES_REQUESTED', submitted_at: labelAt })

  it('names no one without a change request of the review bot on the head', () => {
    expect(speakersSinceBotChangeRequest([review({ login: 'person' })], [comment('person')], head)).toEqual([])
    expect(speakersSinceBotChangeRequest([{ ...asked, commit_id: older }], [comment('person')], head)).toEqual([])
  })

  it('names each other account once that reviewed or commented since its first change request, on any head', () => {
    const reviews = [asked, review({ login: 'reviewer', state: 'COMMENTED', commit_id: older }), review({ state: 'CHANGES_REQUESTED' }), review()]
    const comments = [comment('person'), comment('person'), comment('early', beforeLabel), comment('coderabbitai[bot]'), { user: null, updated_at: afterLabel }]
    expect(speakersSinceBotChangeRequest(reviews, comments, head)).toEqual(['reviewer', 'person', undefined])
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
