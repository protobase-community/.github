import { describe, expect, it } from 'vitest'
import { asksRereview, changeRequestsToDismiss, dismissalMessage, trusted, type Comment, type ReviewWithId } from './rereview'

const comment: Comment = {
  body: '@coderabbitai review',
  created_at: '2026-12-11T10:00:00Z',
  html_url: 'https://github.com/owner/repo/pull/1#issuecomment-9',
  user: { login: 'maintainer' },
}
const before = '2026-12-11T09:00:00Z'
const after = '2026-12-11T11:00:00Z'
const review = (id: number, over: Partial<ReviewWithId> & { login?: string } = {}): ReviewWithId => ({
  id,
  user: { login: over.login ?? 'coderabbitai[bot]' },
  state: 'CHANGES_REQUESTED',
  commit_id: 'a'.repeat(40),
  submitted_at: before,
  ...over,
})

describe('asksRereview', () => {
  it('takes exactly either review command, with whitespace around it', () => {
    for (const body of ['@coderabbitai review', '@coderabbitai full review', '  @coderabbitai review\n', '\n@coderabbitai full review  '])
      expect(asksRereview({ ...comment, body })).toBe(true)
  })

  it('refuses any other text', () => {
    const bodies = [
      '@coderabbitai approve',
      '@coderabbitai resolve',
      '@coderabbitai review please',
      'please @coderabbitai review',
      '@coderabbitai  review',
      '@CodeRabbitAI review',
      '@coderabbitai review\n@coderabbitai approve',
      '',
    ]
    for (const body of bodies) expect(asksRereview({ ...comment, body })).toBe(false)
  })

  it('refuses a comment from a deleted account', () => {
    expect(asksRereview({ ...comment, user: null })).toBe(false)
  })
})

describe('trusted', () => {
  it('trusts write and admin access', () => {
    expect(trusted('write')).toBe(true)
    expect(trusted('admin')).toBe(true)
  })

  it('distrusts read access and none, such as an outside contributor', () => {
    expect(trusted('read')).toBe(false)
    expect(trusted('none')).toBe(false)
  })
})

describe('changeRequestsToDismiss', () => {
  it('dismisses nothing without a change request from CodeRabbit', () => {
    expect(changeRequestsToDismiss(comment, [])).toEqual([])
    expect(changeRequestsToDismiss(comment, [review(1, { state: 'APPROVED' }), review(2, { state: 'COMMENTED' })])).toEqual([])
  })

  it("dismisses every one of CodeRabbit's change requests, on any commit", () => {
    const reviews = [review(1, { commit_id: 'b'.repeat(40) }), review(2, { state: 'APPROVED' }), review(3)]
    expect(changeRequestsToDismiss(comment, reviews)).toEqual([1, 3])
  })

  it("never dismisses another reviewer's change request", () => {
    expect(changeRequestsToDismiss(comment, [review(1, { login: 'person' }), review(2, { user: null })])).toEqual([])
  })

  it('leaves a change request CodeRabbit submitted after the comment, as it answers the comment', () => {
    expect(changeRequestsToDismiss(comment, [review(1), review(2, { submitted_at: after })])).toEqual([1])
  })

  it('skips one that is dismissed already', () => {
    expect(changeRequestsToDismiss(comment, [review(1, { state: 'DISMISSED' })])).toEqual([])
  })
})

describe('dismissalMessage', () => {
  it('names who asked and links the comment', () => {
    expect(dismissalMessage(comment)).toContain('maintainer')
    expect(dismissalMessage(comment)).toContain(comment.html_url)
  })
})
